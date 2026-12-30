"""Structured spatial intents for the Specter world — append protocol actions to tool_state."""

from __future__ import annotations

import asyncio
import json
import math
import re
import time
import uuid
from typing import Any
from urllib.parse import parse_qs, urlparse

from specter.cognition import pictures
from specter.presence.tools.registry import ToolRegistry
from specter.presence.tools.runtime import get_tool_runtime

_MOVE_TARGETS = frozenset({"user", "left", "right", "forward", "away", "random"})
_SPEEDS = frozenset({"walk", "fast"})
_GESTURES = frozenset(
    {
        "wave",
        "greet",
        "nod",
        "point",
        "shrug",
        "celebrate",
        "explain",
        "dance",
        "texting",
        "coding",
        "enteringCode",
        "thinking",
        "no",
        "handRaising",
        "terrified",
        "drunkWalk",
        "breakdancing",
        "twerking",
        "macarena",
        "hipHop",
        "twistDance",
        "cheering",
        "clapping",
    }
)
_EMOTIONS = frozenset(
    {
        "happy",
        "excited",
        "curious",
        "thoughtful",
        "concerned",
        "attentive",
        "calm",
    }
)
_LOOK = frozenset({"user", "away"})
_PANEL_TYPES = frozenset({"card", "markdown", "code", "image", "chart", "html"})
_ENVIRONMENTS = frozenset({"default", "workshop", "cozy", "nature", "space", "party", "focus", "night"})
_TEXT_POSITIONS = frozenset({"here", "left", "right", "above", "front"})
_SCENE_OBJECT_SHAPES = frozenset({"cube", "sphere", "cylinder", "cone", "torus", "plane"})
_TOY_TYPES = frozenset({"ball", "bouncy_ball", "beach_ball", "dice", "marble"})
_MOTION_ROOT_TARGETS = frozenset({"stationary", "user", "forward", "backward", "left", "right"})
_SPATIAL_CAPABILITIES = (
    "world_inspect_surface",
    "world_look_around",
    "world_go_to",
    "world_sit",
    "world_stand_up",
    "world_interact",
    "world_move_to",
    "world_gesture",
    "world_emote",
    "world_look_at",
    "world_go_idle",
    "world_speak",
    "world_show_panel",
    "world_hide_panel",
    "world_terminal",
    "world_play_youtube",
    "world_spawn_object",
    "world_spawn_toy",
    "world_spawn_text",
    "world_remove_object",
    "world_clear_objects",
    "world_draw_annotation",
    "world_set_environment",
    "world_request_capture",
    "world_generate_motion",
    "open_screen",
    "use_screen",
    "move_screen",
    "close_screen",
)


def _world_only() -> bool:
    ctx = get_tool_runtime()
    inp = ctx.inp
    return inp is not None and inp.platform == "world"


async def _dispatch(action: dict[str, Any]) -> None:
    ctx = get_tool_runtime()
    ts = int(time.time() * 1000)
    sid = str(ctx.inp.channel or "") if ctx.inp else ""
    action.setdefault("timestamp", ts)
    action.setdefault("sessionId", sid)
    sender = getattr(ctx.platform, "send_spatial_action", None)
    if callable(sender):
        try:
            if await sender(dict(action)):
                return
        except Exception:
            # Preserve the action for the end-of-turn bridge response when a
            # live surface disconnects or rejects the immediate delivery.
            pass
    ctx.state.setdefault("_world_spatial_actions", []).append(action)


# Errands take time and can fail (a blocked path, a taken name), so these tools wait to hear back.
_WAITING: dict[str, asyncio.Future[dict[str, Any]]] = {}


def resolve_action_result(event: dict[str, Any]) -> bool:
    """Hand a surface's answer to the tool that is waiting for it."""
    waiting = _WAITING.get(str(event.get("requestId") or ""))
    if waiting is None or waiting.done():
        return False
    waiting.set_result(event)
    return True


async def _errand(action: dict[str, Any], *, timeout: float) -> str:
    """Do something in the scene and report how it went, with what is in view afterwards."""
    request_id = uuid.uuid4().hex
    waiting: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
    _WAITING[request_id] = waiting
    try:
        await _dispatch({**action, "requestId": request_id})
        result = await asyncio.wait_for(waiting, timeout)
    except TimeoutError:
        return "[no answer from the scene yet: it may still be under way, or the surface is not connected]"
    finally:
        _WAITING.pop(request_id, None)
    seen = pictures.show(str(result.get("image") or ""), "What you see now, through your own eyes:")
    report = {
        "ok": bool(result.get("ok")),
        "result": str(result.get("detail") or "")[:500],
        **{k: result[k] for k in ("sight", "directions") if isinstance(result.get(k), dict)},
    }
    if seen:
        report["picture"] = "attached after the tool results"
    return json.dumps(report, ensure_ascii=False, separators=(",", ":"))[:9000]


def _target(value: str) -> str:
    return (value or "").strip()[:120]


async def look_in_scene(target: str = "", turn: float = 0, tilt: float = 0, zoom: float = 0) -> str:
    """Look somewhere with the agent's own eyes and report what is there. The view stays like that."""
    order: dict[str, Any] = {"type": "action:look_around", "target": _target(target)}
    for name, value, most in (("turn", turn, 360.0), ("tilt", tilt, 170.0), ("zoom", zoom, 8.0)):
        try:
            number = float(value or 0)
        except (TypeError, ValueError):
            return f"[{name} has to be a number]"
        if number and math.isfinite(number):
            order[name] = max(-most, min(most, number))
    if not order["target"] and len(order) == 2:
        order["target"] = "ahead"
    return await _errand(order, timeout=12)


async def _world_look_around(direction: str = "", turn: float = 0, tilt: float = 0, zoom: float = 0) -> str:
    if not _world_only():
        return "[world_look_around only applies in the Specter world]"
    return await look_in_scene(direction, turn, tilt, zoom)


async def _world_go_to(target: str, speed: str = "walk") -> str:
    if not _world_only():
        return "[world_go_to only applies in the Specter world]"
    if not _target(target):
        return "[say where: a thing in view by id or name, or 'user']"
    pace = "fast" if (speed or "").strip().lower() in {"fast", "run"} else "walk"
    return await _errand({"type": "action:walk_to", "target": _target(target), "speed": pace}, timeout=45)


async def _world_sit(target: str = "") -> str:
    if not _world_only():
        return "[world_sit only applies in the Specter world]"
    return await _errand({"type": "action:sit_on", "target": _target(target)}, timeout=45)


async def _world_stand_up() -> str:
    if not _world_only():
        return "[world_stand_up only applies in the Specter world]"
    return await _errand({"type": "action:stand"}, timeout=12)


async def _world_interact(target: str, motion: str, seconds: float = 3) -> str:
    if not _world_only():
        return "[world_interact only applies in the Specter world]"
    words = (motion or "").strip()[:300]
    if not _target(target) or not words:
        return "[give a target and a motion, for example 'A person reaches forward with their right hand.']"
    try:
        length = max(1.0, min(8.0, float(seconds)))
    except (TypeError, ValueError):
        length = 3.0
    return await _errand(
        {"type": "action:interact", "target": _target(target), "motion": words, "seconds": length}, timeout=60
    )


async def _world_inspect_surface() -> str:
    """Return the live world contract without confusing it with workspace files."""
    if not _world_only():
        return "[world_inspect_surface only applies in the Specter world]"
    ctx = get_tool_runtime()
    metadata = ctx.inp.metadata if ctx.inp and isinstance(ctx.inp.metadata, dict) else {}
    live_context = metadata.get("world_context")
    return json.dumps(
        {
            "surface": "world",
            "spatialTools": list(_SPATIAL_CAPABILITIES),
            "contract": (
                "These are live API capabilities supplied by the embodied surface. "
                "They are not files in the entity data workspace."
            ),
            "liveContext": str(live_context or "")[:8000],
        },
        ensure_ascii=False,
    )


async def _world_move_to(target: str, speed: str = "walk") -> str:
    if not _world_only():
        return "[world_move_to only applies in the Specter world]"
    t = (target or "").strip().lower()
    if t not in _MOVE_TARGETS:
        return f"[invalid target: use one of {sorted(_MOVE_TARGETS)}]"
    sp = (speed or "walk").strip().lower()
    if sp not in _SPEEDS:
        sp = "walk"
    await _dispatch({"type": "action:move_to", "target": t, "speed": sp})
    return "[spatial: moving now]"


async def _world_gesture(gesture: str) -> str:
    if not _world_only():
        return "[world_gesture only applies in the Specter world]"
    g = (gesture or "").strip()
    if g not in _GESTURES:
        return f"[invalid gesture: use one of {sorted(_GESTURES)}]"
    await _dispatch({"type": "action:gesture", "gesture": g})
    return "[spatial: doing it now]"


async def _world_emote(emotion: str, intensity: float = 0.6) -> str:
    if not _world_only():
        return "[world_emote only applies in the Specter world]"
    e = (emotion or "").strip().lower()
    if e not in _EMOTIONS:
        return f"[invalid emotion: use one of {sorted(_EMOTIONS)}]"
    try:
        x = float(intensity)
    except (TypeError, ValueError):
        x = 0.6
    x = max(0.0, min(1.0, x))
    await _dispatch({"type": "action:emote", "emotion": e, "intensity": x})
    return "[spatial: emote done]"


async def _world_look_at(target: str) -> str:
    if not _world_only():
        return "[world_look_at only applies in the Specter world]"
    t = (target or "").strip().lower()
    if t not in _LOOK:
        return f"[invalid look_at target: use one of {sorted(_LOOK)}]"
    await _dispatch({"type": "action:look_at", "target": t})
    return "[spatial: looking now]"


async def _world_go_idle() -> str:
    if not _world_only():
        return "[world_go_idle only applies in the Specter world]"
    await _dispatch({"type": "action:go_idle"})
    return "[spatial: go_idle done]"


async def _world_speak(text: str) -> str:
    """Mid-turn speech in the world (TTS + lip sync), before final reply."""
    if not _world_only():
        return "[world_speak only applies in the Specter world]"
    t = (text or "").strip()
    if not t:
        return "[empty world_speak]"
    await _dispatch({"type": "action:speak", "text": t})
    return "[spatial: speak queued]"


async def _world_show_panel(
    panel_id: str,
    content: str,
    title: str = "",
    panel_type: str = "markdown",
) -> str:
    if not _world_only():
        return "[world_show_panel only applies in the Specter world]"
    pid = (panel_id or "panel").strip()[:80]
    body = (content or "").strip()[:20_000]
    kind = (panel_type or "markdown").strip().lower()
    if kind not in _PANEL_TYPES:
        kind = "markdown"
    if not body:
        return "[empty panel content]"
    await _dispatch(
        {
            "type": "action:show_panel",
            "panel": {
                "id": pid,
                "type": kind,
                "title": (title or "").strip()[:160],
                "content": body,
            },
        }
    )
    return f"[spatial: panel {pid} done]"


async def _world_hide_panel(panel_id: str) -> str:
    if not _world_only():
        return "[world_hide_panel only applies in the Specter world]"
    pid = (panel_id or "").strip()[:80]
    if not pid:
        return "[missing panel id]"
    await _dispatch({"type": "action:hide_panel", "panelId": pid})
    return f"[spatial: hide panel {pid} done]"


async def _world_terminal(
    output: str,
    tool: str = "",
    error: bool = False,
    clear: bool = False,
) -> str:
    if not _world_only():
        return "[world_terminal only applies in the Specter world]"
    await _dispatch(
        {
            "type": "action:terminal_output",
            "output": (output or "")[:4000],
            "tool": (tool or "").strip()[:120],
            "error": bool(error),
            "clear": bool(clear),
        }
    )
    return "[spatial: terminal update done]"


def _youtube_video_id(value: str) -> str:
    """Accept a YouTube video ID or URL and return a safe video ID."""
    candidate = (value or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{6,32}", candidate):
        return candidate
    try:
        parsed = urlparse(candidate)
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower().removeprefix("www.")
    video_id = ""
    if host == "youtu.be":
        video_id = parsed.path.strip("/").split("/")[0]
    elif host in {
        "youtube.com",
        "music.youtube.com",
        "m.youtube.com",
        "youtube-nocookie.com",
    }:
        video_id = (parse_qs(parsed.query).get("v") or [""])[0]
        if not video_id:
            parts = [part for part in parsed.path.split("/") if part]
            if len(parts) >= 2 and parts[0] in {"embed", "shorts", "live"}:
                video_id = parts[1]
    return video_id if re.fullmatch(r"[A-Za-z0-9_-]{6,32}", video_id) else ""


async def _world_play_youtube(
    video: str,
    title: str = "",
    volume: float = 50,
    start_at: float = 0,
) -> str:
    """Open a specific video in the surface's dedicated media player."""
    if not _world_only():
        return "[world_play_youtube only applies in the Specter world]"
    video_id = _youtube_video_id(video)
    if not video_id:
        return "[provide a specific YouTube video ID or watch URL]"
    try:
        normalized_volume = max(0, min(100, round(float(volume))))
    except (TypeError, ValueError):
        normalized_volume = 50
    try:
        normalized_start = max(0, float(start_at))
    except (TypeError, ValueError):
        normalized_start = 0
    await _dispatch(
        {
            "type": "action:play_youtube",
            "videoId": video_id,
            "title": (title or "").strip()[:160],
            "volume": normalized_volume,
            "startAt": normalized_start,
        }
    )
    return f"[media: YouTube video {video_id} queued]"


async def _world_spawn_text(
    object_id: str,
    text: str,
    position: str = "front",
    color: str = "#ffffff",
    size: float = 1.0,
) -> str:
    if not _world_only():
        return "[world_spawn_text only applies in the Specter world]"
    oid = (object_id or "text").strip()[:80]
    body = (text or "").strip()[:2000]
    pos = (position or "front").strip().lower()
    if pos not in _TEXT_POSITIONS:
        pos = "front"
    try:
        scale = max(0.2, min(4.0, float(size)))
    except (TypeError, ValueError):
        scale = 1.0
    if not body:
        return "[empty spatial text]"
    await _dispatch(
        {
            "type": "action:spawn_text",
            "objectId": oid,
            "text": body,
            "position": pos,
            "color": (color or "#ffffff")[:32],
            "size": scale,
        }
    )
    return f"[spatial: text {oid} done]"


async def _world_spawn_object(
    object_id: str,
    shape: str,
    position: str = "front",
    color: str = "#ffffff",
    size: float = 0.15,
    label: str = "",
    physics: bool = True,
) -> str:
    """Place a geometric primitive in the scene, with physics by default."""
    if not _world_only():
        return "[world_spawn_object only applies in the Specter world]"
    oid = (object_id or "object").strip()[:80]
    shape_name = (shape or "cube").strip().lower()
    if shape_name not in _SCENE_OBJECT_SHAPES:
        return f"[invalid shape: use one of {sorted(_SCENE_OBJECT_SHAPES)}]"
    pos = (position or "front").strip().lower()
    if pos not in _TEXT_POSITIONS:
        pos = "front"
    try:
        normalized_size = max(0.03, min(2.0, float(size)))
    except (TypeError, ValueError):
        normalized_size = 0.15
    action: dict[str, Any] = {
        "type": "action:spawn_object",
        "objectId": oid,
        "shape": shape_name,
        "position": pos,
        "color": (color or "#ffffff")[:32],
        "size": normalized_size,
        "physics": bool(physics),
    }
    clean_label = (label or "").strip()
    if clean_label:
        action["label"] = clean_label[:160]
    await _dispatch(action)
    return f"[spatial: {shape_name} {oid} added with physics={bool(physics)}]"


async def _world_spawn_toy(
    object_id: str,
    toy_type: str = "ball",
    position: str = "front",
    color: str = "",
    impulse: dict[str, Any] | None = None,
) -> str:
    """Place a ready-to-play physics toy such as a ball or die."""
    if not _world_only():
        return "[world_spawn_toy only applies in the Specter world]"
    oid = (object_id or "toy").strip()[:80]
    kind = (toy_type or "ball").strip().lower()
    if kind not in _TOY_TYPES:
        return f"[invalid toy_type: use one of {sorted(_TOY_TYPES)}]"
    pos = (position or "front").strip().lower()
    if pos not in _TEXT_POSITIONS:
        pos = "front"
    action: dict[str, Any] = {
        "type": "action:spawn_toy",
        "objectId": oid,
        "toyType": kind,
        "position": pos,
    }
    if color:
        action["color"] = str(color)[:32]
    if isinstance(impulse, dict):
        try:
            vector = {
                axis: max(-20.0, min(20.0, float(impulse.get(axis, 0.0))))
                for axis in ("x", "y", "z")
            }
        except (TypeError, ValueError):
            return "[impulse must contain numeric x, y, and z values]"
        if any(vector.values()):
            action["impulse"] = vector
    await _dispatch(action)
    return f"[spatial: physics toy {kind} {oid} done]"


async def _world_remove_object(object_id: str) -> str:
    if not _world_only():
        return "[world_remove_object only applies in the Specter world]"
    oid = (object_id or "").strip()[:80]
    if not oid:
        return "[object_id is required]"
    await _dispatch({"type": "action:remove_object", "objectId": oid})
    return f"[spatial: object {oid} removed]"


async def _world_clear_objects() -> str:
    if not _world_only():
        return "[world_clear_objects only applies in the Specter world]"
    await _dispatch({"type": "action:clear_objects"})
    return "[spatial: scene objects cleared]"


async def _world_draw_annotation(
    drawing_id: str,
    text: str,
    x: float,
    y: float,
    z: float,
    color: str = "#ffffff",
) -> str:
    if not _world_only():
        return "[world_draw_annotation only applies in the Specter world]"
    try:
        position = {"x": float(x), "y": float(y), "z": float(z)}
    except (TypeError, ValueError):
        return "[annotation coordinates must be numbers]"
    await _dispatch(
        {
            "type": "action:draw_annotation",
            "drawingId": (drawing_id or "annotation").strip()[:80],
            "position": position,
            "text": (text or "").strip()[:1000],
            "color": (color or "#ffffff")[:32],
            "style": "callout",
        }
    )
    return "[spatial: annotation done]"


async def _world_set_environment(preset: str) -> str:
    if not _world_only():
        return "[world_set_environment only applies in the Specter world]"
    name = (preset or "default").strip().lower()
    if name not in _ENVIRONMENTS:
        return f"[invalid environment: use one of {sorted(_ENVIRONMENTS)}]"
    await _dispatch({"type": "action:set_environment", "preset": name})
    return f"[spatial: environment {name} done]"


async def _world_request_capture(prompt: str = "") -> str:
    if not _world_only():
        return "[world_request_capture only applies in the Specter world]"
    await _dispatch({"type": "action:request_capture", "prompt": (prompt or "").strip()[:500]})
    return "[spatial: view capture requested]"


async def _world_generate_motion(
    prompt: str,
    duration_seconds: float = 2.5,
    root_target: str = "stationary",
    loop: bool = False,
) -> str:
    """Perform a described motion with the body, generated live by the motion model."""
    if not _world_only():
        return "[world_generate_motion only applies in the Specter world]"
    text = (prompt or "").strip()[:1000]
    if not text:
        return "[empty motion prompt]"
    try:
        duration = max(0.5, min(30.0, float(duration_seconds)))
    except (TypeError, ValueError):
        duration = 2.5
    target = (root_target or "stationary").strip().lower()
    if target not in _MOTION_ROOT_TARGETS:
        target = "stationary"
    await _dispatch(
        {
            "type": "action:generate_motion",
            "requestId": uuid.uuid4().hex,
            "prompt": text,
            "durationSeconds": duration,
            "constraints": {"rootTarget": target},
            "loop": bool(loop),
        }
    )
    return "[spatial: the body is performing it now]"


_SCHEMA_MOVE_TO: dict[str, Any] = {
    "type": "object",
    "properties": {
        "target": {
            "type": "string",
            "enum": sorted(_MOVE_TARGETS),
            "description": "Where to move in the scene.",
        },
        "speed": {
            "type": "string",
            "enum": sorted(_SPEEDS),
            "description": "Movement speed.",
        },
    },
    "required": ["target"],
}

_SCHEMA_GESTURE: dict[str, Any] = {
    "type": "object",
    "properties": {
        "gesture": {
            "type": "string",
            "enum": sorted(_GESTURES),
            "description": "Physical gesture to perform.",
        },
    },
    "required": ["gesture"],
}

_SCHEMA_EMOTE: dict[str, Any] = {
    "type": "object",
    "properties": {
        "emotion": {
            "type": "string",
            "enum": sorted(_EMOTIONS),
            "description": "Emotion to express bodily.",
        },
        "intensity": {
            "type": "number",
            "description": "0–1 intensity.",
        },
    },
    "required": ["emotion"],
}

_SCHEMA_LOOK: dict[str, Any] = {
    "type": "object",
    "properties": {
        "target": {
            "type": "string",
            "enum": sorted(_LOOK),
            "description": "Gaze target.",
        },
    },
    "required": ["target"],
}

_SCHEMA_SPEAK: dict[str, Any] = {
    "type": "object",
    "properties": {
        "text": {
            "type": "string",
            "description": "Words to speak in the world (mid-turn).",
        },
    },
    "required": ["text"],
}

_GO_IDLE_SCHEMA: dict[str, Any] = {"type": "object", "properties": {}, "required": []}

_SCHEMA_SHOW_PANEL: dict[str, Any] = {
    "type": "object",
    "properties": {
        "panel_id": {"type": "string", "description": "Stable panel identifier."},
        "content": {"type": "string", "description": "Panel body."},
        "title": {"type": "string", "description": "Optional title."},
        "panel_type": {"type": "string", "enum": sorted(_PANEL_TYPES)},
    },
    "required": ["panel_id", "content"],
}
_SCHEMA_HIDE_PANEL: dict[str, Any] = {
    "type": "object",
    "properties": {"panel_id": {"type": "string"}},
    "required": ["panel_id"],
}
_SCHEMA_TERMINAL: dict[str, Any] = {
    "type": "object",
    "properties": {
        "output": {"type": "string", "description": "Short visible terminal text."},
        "tool": {"type": "string"},
        "error": {"type": "boolean"},
        "clear": {"type": "boolean"},
    },
    "required": ["output"],
}
_SCHEMA_YOUTUBE: dict[str, Any] = {
    "type": "object",
    "properties": {
        "video": {
            "type": "string",
            "description": "A specific YouTube video ID or watch URL.",
        },
        "title": {"type": "string", "description": "Song or video title."},
        "volume": {"type": "number", "minimum": 0, "maximum": 100},
        "start_at": {"type": "number", "minimum": 0},
    },
    "required": ["video"],
}
_SCHEMA_SPAWN_TEXT: dict[str, Any] = {
    "type": "object",
    "properties": {
        "object_id": {"type": "string"},
        "text": {"type": "string"},
        "position": {"type": "string", "enum": sorted(_TEXT_POSITIONS)},
        "color": {"type": "string"},
        "size": {"type": "number", "minimum": 0.2, "maximum": 4.0},
    },
    "required": ["object_id", "text"],
}
_SCHEMA_SPAWN_OBJECT: dict[str, Any] = {
    "type": "object",
    "properties": {
        "object_id": {"type": "string", "description": "Stable unique id for later removal."},
        "shape": {
            "type": "string",
            "enum": sorted(_SCENE_OBJECT_SHAPES),
            "description": "The actual 3D primitive to create. Use sphere for a geometric ball.",
        },
        "position": {"type": "string", "enum": sorted(_TEXT_POSITIONS)},
        "color": {"type": "string"},
        "size": {"type": "number", "minimum": 0.03, "maximum": 2.0},
        "label": {"type": "string", "description": "Optional caption; not a substitute for the shape."},
        "physics": {"type": "boolean", "description": "Enable gravity and collision. Defaults to true."},
    },
    "required": ["object_id", "shape"],
}
_SCHEMA_SPAWN_TOY: dict[str, Any] = {
    "type": "object",
    "properties": {
        "object_id": {"type": "string", "description": "Stable unique id for later removal."},
        "toy_type": {
            "type": "string",
            "enum": sorted(_TOY_TYPES),
            "description": "Ready-made physics toy. For requests to spawn a ball, use ball or bouncy_ball.",
        },
        "position": {"type": "string", "enum": sorted(_TEXT_POSITIONS)},
        "color": {"type": "string"},
        "impulse": {
            "type": "object",
            "description": "Optional initial velocity for tossing the toy.",
            "properties": {
                "x": {"type": "number"},
                "y": {"type": "number"},
                "z": {"type": "number"},
            },
            "required": ["x", "y", "z"],
            "additionalProperties": False,
        },
    },
    "required": ["object_id", "toy_type"],
}
_SCHEMA_REMOVE_OBJECT: dict[str, Any] = {
    "type": "object",
    "properties": {"object_id": {"type": "string"}},
    "required": ["object_id"],
}
_SCHEMA_ANNOTATION: dict[str, Any] = {
    "type": "object",
    "properties": {
        "drawing_id": {"type": "string"},
        "text": {"type": "string"},
        "x": {"type": "number"},
        "y": {"type": "number"},
        "z": {"type": "number"},
        "color": {"type": "string"},
    },
    "required": ["drawing_id", "text", "x", "y", "z"],
}
_SCHEMA_ENVIRONMENT: dict[str, Any] = {
    "type": "object",
    "properties": {"preset": {"type": "string", "enum": sorted(_ENVIRONMENTS)}},
    "required": ["preset"],
}
_SCHEMA_CAPTURE: dict[str, Any] = {
    "type": "object",
    "properties": {"prompt": {"type": "string"}},
    "required": [],
}
_SCHEMA_MOTION: dict[str, Any] = {
    "type": "object",
    "properties": {
        "prompt": {
            "type": "string",
            "description": (
                "One simple physical action in the third person, starting with 'A person', for "
                "example 'A person walks backward.' or 'A person crosses their arms.' Describe "
                "only the body; no feelings, props or sequences of actions."
            ),
        },
        "duration_seconds": {
            "type": "number",
            "description": "How long to do it. One jump, nod or step takes about 1.5 seconds; longer repeats it.",
            "minimum": 0.5,
            "maximum": 30.0,
        },
        "root_target": {
            "type": "string",
            "enum": sorted(_MOTION_ROOT_TARGETS),
            "description": "Set a direction when the motion travels; 'stationary' keeps your spot.",
        },
        "loop": {"type": "boolean"},
    },
    "required": ["prompt"],
}


def register_world_spatial_tools(registry: ToolRegistry) -> None:
    registry.register_fn(
        "world_inspect_surface",
        "Specter world only — inspect the current embodied surface contract, live context, "
        "and available spatial API tools. Use this instead of scanning workspace files "
        "when asked what the spatial body can do.",
        _world_inspect_surface,
        parameters_schema={"type": "object", "properties": {}, "required": []},
    )
    target = {"type": "string", "description": "id or name of something in `sight`, 'user', or 'pointed-spot' for where the user pointed"}
    registry.register_fn(
        "world_look_around",
        "Specter world only — point your own eyes, as precisely as you like, at any time. Returns what is in view, with how many "
        "degrees each thing is to the right and up from the middle, and a picture when the surface can send one. Your view stays "
        "there, also for the pictures you get with messages, until you look elsewhere or walk. Look before you describe or act on "
        "something. To adjust, leave direction out and use turn, tilt and zoom from where you look now.",
        _world_look_around,
        parameters_schema={
            "type": "object",
            "properties": {
                "direction": {"type": "string", "description": "The name or id of a thing or screen, user, ahead (lets go of the view), left, right, behind, up, down, or around (all directions). Empty: from where you look now"},
                "turn": {"type": "number", "description": "Degrees to the right. Negative is left"},
                "tilt": {"type": "number", "description": "Degrees up. Negative is down"},
                "zoom": {"type": "number", "description": "1 is normal, up to 8 to read something small or far away"},
            },
            "required": [],
        },
    )
    registry.register_fn(
        "world_go_to",
        "Specter world only — walk to a thing, a spot or the user, going around whatever is in the way. "
        "Returns when you get there, with what you see from there.",
        _world_go_to,
        parameters_schema={
            "type": "object",
            "properties": {"target": target, "speed": {"type": "string", "enum": ["walk", "fast"]}},
            "required": ["target"],
        },
    )
    registry.register_fn(
        "world_sit",
        "Specter world only — walk to a seat and sit down. Name a chair or stool, or a table to sit at; "
        "leave it out for the nearest seat.",
        _world_sit,
        parameters_schema={"type": "object", "properties": {"target": target}, "required": []},
    )
    registry.register_fn(
        "world_stand_up",
        "Specter world only — get up from a seat.",
        _world_stand_up,
        parameters_schema={"type": "object", "properties": {}, "required": []},
    )
    registry.register_fn(
        "world_interact",
        "Specter world only — walk up to a thing and do something with your body there. Describe one simple "
        "movement in the third person, such as 'A person leans forward with both hands on a table.' Your hands "
        "do not grip, so nothing gets picked up or moved.",
        _world_interact,
        parameters_schema={
            "type": "object",
            "properties": {"target": target, "motion": {"type": "string"}, "seconds": {"type": "number"}},
            "required": ["target", "motion"],
        },
    )
    registry.register_fn(
        "world_move_to",
        "Specter world only — a few steps in a direction (left, right, forward, away), or toward the user. "
        "To reach a particular thing or place, use world_go_to.",
        _world_move_to,
        parameters_schema=_SCHEMA_MOVE_TO,
    )
    registry.register_fn(
        "world_gesture",
        "Specter world only — make a physical gesture (wave, nod, point, dance, …).",
        _world_gesture,
        parameters_schema=_SCHEMA_GESTURE,
    )
    registry.register_fn(
        "world_emote",
        "Specter world only — show an emotion with the body.",
        _world_emote,
        parameters_schema=_SCHEMA_EMOTE,
    )
    registry.register_fn(
        "world_look_at",
        "Specter world only — look toward the user or away.",
        _world_look_at,
        parameters_schema=_SCHEMA_LOOK,
    )
    registry.register_fn(
        "world_go_idle",
        "Specter world only — return to a relaxed idle stance.",
        _world_go_idle,
        parameters_schema=_GO_IDLE_SCHEMA,
    )
    registry.register_fn(
        "world_speak",
        "Specter world only — speak mid-turn (visible + TTS) before your final reply. "
        "Use for reactions while reasoning; final answer can still go in normal reply text.",
        _world_speak,
        parameters_schema=_SCHEMA_SPEAK,
    )
    registry.register_fn(
        "world_show_panel",
        "Specter world only — show a readable spatial panel for substantial information.",
        _world_show_panel,
        parameters_schema=_SCHEMA_SHOW_PANEL,
    )
    registry.register_fn(
        "world_hide_panel",
        "Specter world only — close a spatial panel by id.",
        _world_hide_panel,
        parameters_schema=_SCHEMA_HIDE_PANEL,
    )
    registry.register_fn(
        "world_terminal",
        "Specter world only — write a concise status or result to the spatial terminal.",
        _world_terminal,
        parameters_schema=_SCHEMA_TERMINAL,
    )
    registry.register_fn(
        "world_play_youtube",
        "Specter world only - play a specific YouTube video in the dedicated media "
        "player. On desktop this opens the desktop player; in immersive VR the surface "
        "uses its headset-safe playback flow. Search for a specific video first when needed.",
        _world_play_youtube,
        parameters_schema=_SCHEMA_YOUTUBE,
    )
    registry.register_fn(
        "world_spawn_object",
        "Specter world only — spawn a real 3D geometric primitive. Use for requests naming a "
        "shape such as cube, sphere, cylinder, cone, torus, or plane. Physics defaults on. "
        "Do not use world_spawn_text as a substitute for geometry.",
        _world_spawn_object,
        parameters_schema=_SCHEMA_SPAWN_OBJECT,
    )
    registry.register_fn(
        "world_spawn_toy",
        "Specter world only — spawn an interactive physics toy. Use this for balls, bouncy balls, "
        "beach balls, dice, and marbles; use world_spawn_object for generic geometry.",
        _world_spawn_toy,
        parameters_schema=_SCHEMA_SPAWN_TOY,
    )
    registry.register_fn(
        "world_spawn_text",
        "Specter world only — place visible lettering in the scene. Use only when the user asks "
        "for text or a label; never use it to represent a requested physical object or shape.",
        _world_spawn_text,
        parameters_schema=_SCHEMA_SPAWN_TEXT,
    )
    registry.register_fn(
        "world_remove_object",
        "Specter world only — remove one previously spawned object, toy, text, image, or model by id.",
        _world_remove_object,
        parameters_schema=_SCHEMA_REMOVE_OBJECT,
    )
    registry.register_fn(
        "world_clear_objects",
        "Specter world only — clear all spawned scene objects when the user asks to reset or clean the space.",
        _world_clear_objects,
        parameters_schema={"type": "object", "properties": {}, "required": []},
    )
    registry.register_fn(
        "world_draw_annotation",
        "Specter world only — place a labeled callout at scene coordinates.",
        _world_draw_annotation,
        parameters_schema=_SCHEMA_ANNOTATION,
    )
    registry.register_fn(
        "world_set_environment",
        "Specter world only — change the world environment preset.",
        _world_set_environment,
        parameters_schema=_SCHEMA_ENVIRONMENT,
    )
    registry.register_fn(
        "world_request_capture",
        "Specter world only — ask the user-controlled surface for a current view image.",
        _world_request_capture,
        parameters_schema=_SCHEMA_CAPTURE,
    )
    registry.register_fn(
        "world_generate_motion",
        "Specter world only — move your body in a way you describe in words. It starts at once. "
        "Use it for anything the preset gestures lack, and to step backward or sideways while "
        "still facing the user (world_move_to turns and walks there instead).",
        _world_generate_motion,
        parameters_schema=_SCHEMA_MOTION,
    )
