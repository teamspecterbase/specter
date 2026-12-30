"""The agent's side of the screens: put one up, use what is on it, take it down."""

from __future__ import annotations

import json
import math
from typing import Any

from specter.cognition import pictures
from specter.presence.tools.registry import ToolRegistry
from specter.presence.tools.runtime import get_tool_runtime
from specter.screens.browser import BrowserProblem
from specter.screens.hub import Screen, ScreenHub, ScreenProblem


def _hub() -> ScreenHub:
    return get_tool_runtime().entity.screens


def _body() -> str:
    """Whose side the screen belongs at: the body this conversation is with."""
    inp = get_tool_runtime().inp
    meta = inp.metadata if inp is not None and isinstance(inp.metadata, dict) else {}
    return str(meta.get("shell_slug") or "agent")


def _say(data: dict[str, Any]) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))[:9000]


async def _report(screen_id: str, action: str, more: dict[str, Any] | None = None, **how: Any) -> str:
    screen, found, picture = await _hub().use(screen_id, action, **how)
    out: dict[str, Any] = {"ok": True, "screen": screen.id, **(more or {}), **found}
    if picture and pictures.show(picture, f"What {screen.id} shows now ({1280}x{720}):"):
        out["picture"] = "attached after the tool results"
    return _say(out)


async def _put(screen: Screen, how: dict[str, Any]) -> dict[str, Any]:
    """Put it there, and say in the agent's own result whether that is true."""
    landed = await _hub().put(screen, how)
    if landed["done"]:
        return {"placed": True, **({"on": landed["on"]} if landed["on"] else {}), **landed["where"]}
    problem = f"It was not moved: {landed['why']}. Tell the user that."
    have = landed.get("have")
    return {"placed": False, "problem": problem + (f" Displays here: {', '.join(have)}." if have else "")}


async def move_screen(screen: str = "", on: str = "", beside: str = "", face: str = "", right: float = 0, up: float = 0,
                      away: float = 0, width: float = 0, turn: float = 0, tilt: float = 0) -> str:
    try:
        found = _hub().get(screen)
        names = {"on": on, "beside": beside, "face": face}
        amounts = {"right": right, "up": up, "away": away, "width": width, "turn": turn, "tilt": tilt}
        how: dict[str, Any] = {k: str(v).strip()[:120] for k, v in names.items() if str(v or "").strip()}
        for name, value in amounts.items():
            number = float(value or 0)
            if not math.isfinite(number) or abs(number) > (360 if name in ("turn", "tilt") else 30):
                return _say({"error": f"{name} is out of range."})
            if number:
                how[name] = number
        if not how:
            return _say({"error": "Say where it goes, how big it is, or how far to move it."})
        result = await _put(found, how)
        # Look at it from here, to see whether it is right.
        seen = json.loads(await _look_at(found.id)) if result["placed"] else {}
        return _say({"ok": result["placed"], "screen": found.id, **result, **({"picture": seen["picture"]} if seen.get("picture") else {})})
    except (ScreenProblem, TypeError, ValueError) as exc:
        return _say({"error": str(exc)})


async def _look_at(target: str) -> str:
    from specter.bridge.spatial_tools import look_in_scene

    try:
        seen = await look_in_scene(target)
        return seen if seen.startswith("{") else "{}"
    except Exception:  # the picture is a courtesy: the screen has moved either way
        return "{}"


async def open_screen(source: str = "work", title: str = "", on: str = "") -> str:
    try:
        hub = _hub()
        screen = await hub.open(source, title=title, beside=_body())
        if screen.kind == "page" and screen.page is not None:
            await screen.page.settled()
        where = await _put(screen, {"on": on.strip()}) if on.strip() else {}
        return await _report(screen.id, "look", more=where)
    except (ScreenProblem, BrowserProblem) as exc:
        return _say({"error": str(exc)})


async def use_screen(action: str, screen: str = "", ref: int = 0, value: str = "", x: float | None = None,
                     y: float | None = None, seconds: float = 0) -> str:
    try:
        return await _report(screen, (action or "look").strip().lower(), ref=int(ref or 0), value=str(value or ""), x=x, y=y,
                             seconds=float(seconds or 0))
    except (ScreenProblem, BrowserProblem, TypeError, ValueError) as exc:
        return _say({"error": str(exc)})


async def close_screen(screen: str = "") -> str:
    try:
        hub = _hub()
        found = hub.get(screen)
        await hub.close(found.id)
        return _say({"ok": True, "closed": found.id})
    except (ScreenProblem, BrowserProblem) as exc:
        return _say({"error": str(exc)})


def register_screen_tools(registry: ToolRegistry) -> None:
    registry.register_fn(
        "open_screen",
        "Show something live on a screen in the scene, and see what is on it. It gets its own screen beside you, or goes "
        "on a monitor, laptop or tablet that is already there when you name it in 'on'. Use it for any page the user wants "
        "to see, and when you build something, so you can check it and the user can watch and try it.",
        open_screen,
        parameters_schema={
            "type": "object",
            "properties": {
                "source": {
                    "type": "string",
                    "description": "An HTML file in your workspace (game/index.html), any other text file there, a web address, "
                    "an app on this computer (http://localhost:5173), the process id from run_background for its output, "
                    "or 'work' to show whatever you are working on",
                },
                "title": {"type": "string", "description": "A short name for it"},
                "on": {
                    "type": "string",
                    "description": "The display to show it on: the name or id of something in view with canShow, such as 'laptop'. "
                    "Also moves a screen that is already up, when the source is the same.",
                },
            },
            "required": ["source"],
        },
    )
    registry.register_fn(
        "use_screen",
        "Look at one of your screens or use the page on it. Every action answers with the text, the numbered things "
        "you can click, any errors the page had, and a picture. The user may be using the same screen.",
        use_screen,
        parameters_schema={
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["look", "go", "click", "type", "press", "scroll", "back", "reload"]},
                "screen": {"type": "string", "description": "Its id, such as screen-1"},
                "ref": {"type": "integer", "description": "click, type: the number from the last look"},
                "x": {"type": "number", "description": "click without a number: pixels from the left"},
                "y": {"type": "number", "description": "click: pixels from the top. scroll: how far, down is positive"},
                "value": {"type": "string", "description": "go: the address or file. type: the text. press: a key such as Enter, ArrowLeft, Space, w"},
                "seconds": {"type": "number", "description": "press: how long to hold the key"},
            },
            "required": ["action"],
        },
    )
    registry.register_fn(
        "move_screen",
        "Put one of the screens exactly where it should be, and size it. Answers with where it is now and what that looks like "
        "from where you are, so you can adjust it again. right, up, away and turn are as you see it.",
        move_screen,
        parameters_schema={
            "type": "object",
            "properties": {
                "screen": {"type": "string", "description": "Its id, such as screen-1"},
                "on": {"type": "string", "description": "A display it should fill exactly, such as 'laptop', or a table to stand on"},
                "beside": {"type": "string", "description": "A thing, 'user' or 'me': stands on the floor next to it"},
                "face": {"type": "string", "description": "Turn its front to a thing, 'user' or 'me'"},
                "right": {"type": "number", "description": "Meters to the right. Negative is left"},
                "up": {"type": "number", "description": "Meters up. Takes it off its stand, so it floats"},
                "away": {"type": "number", "description": "Meters away from you. Negative is closer"},
                "width": {"type": "number", "description": "How wide the picture is, in meters, 0.15 to 4"},
                "turn": {"type": "number", "description": "Degrees to turn its front toward your right. Negative is left"},
                "tilt": {"type": "number", "description": "Degrees to lean it back"},
            },
            "required": ["screen"],
        },
    )
    registry.register_fn(
        "close_screen",
        "Take down one of your screens.",
        close_screen,
        parameters_schema={"type": "object", "properties": {"screen": {"type": "string"}}, "required": ["screen"]},
    )
