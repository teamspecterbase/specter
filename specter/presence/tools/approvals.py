"""Asking the user before the agent does something on their computer or in their name.

Every tool call passes through ``ApprovalBroker.review``. Looking things up, remembering, and
working on files in the agent's own folder go straight through. Commands, code, messages to
other people and connected services wait for a person, who answers in the workstation (or in
the terminal, for ``specter talk``). Nobody there to answer means no.
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import structlog

from specter.agent_settings import AgentSettings
from specter.base.services import wants_yes

log = structlog.get_logger("specter.presence.tools.approvals")

ANSWER_SECONDS = 120.0
MAX_SHOWN = 6000

#: Turns nobody is watching. They may use what was allowed before, and never ask.
UNATTENDED_PLATFORMS = {"autonomous", "automation"}

#: tool -> (what the card says, the one argument that says it all, or None to show every argument)
_ASK: dict[str, tuple[str, str | None]] = {
    "run_command": ("run a command", "command"),
    "run_background": ("start a command and leave it running", "command"),
    "execute_python": ("run a Python program", "code"),
    "execute_javascript": ("run a JavaScript program", "code"),
    "send_message_to": ("send a message", None),
    "send_dm": ("send a message", None),
    "post_mastodon_status": ("post on Mastodon", None),
    "post_zweet_status": ("post publicly", None),
    "set_ha_state": ("control a device in your home", None),
    "update_specter_from_upstream": ("update Specter itself", None),
    "browser_click": ("click on a web page", None),
    "browser_type": ("type on a web page", None),
    "desktop_session_type": ("type on the remote desktop", None),
    "desktop_session_keypress": ("press keys on the remote desktop", None),
    "desktop_session_click": ("click on the remote desktop", None),
    "desktop_session_open_url": ("open a page on the remote desktop", None),
}
#: Only these make sense to allow for good: the same words do the same thing again.
#: For ``open_screen`` that is one app's address on this computer.
_CAN_REMEMBER = {"run_command", "run_background", "open_screen"}
#: Money: asked about every time, also by who lets commands run without asking.
_ALWAYS_ASK = {"use_base"}
_READS_ANY_PATH = {"read_pdf", "tail_file", "check_file_modified"}

#: The running turn's ``asyncio.timeout``; waiting for a person must not use it up.
turn_deadline: ContextVar[asyncio.Timeout | None] = ContextVar("specter_turn_deadline", default=None)

Sink = Callable[[dict[str, Any]], Awaitable[None]]


@dataclass
class _Pending:
    action: dict[str, Any]
    answer: asyncio.Future[str] = field(repr=False)


def describe(name: str, args: dict[str, Any], workspace: Path) -> tuple[str, str] | None:
    """(what it wants to do, the exact thing) when a call needs the user, else None."""
    if name in _READS_ANY_PATH:
        raw = str(args.get("path") or "")
        try:
            path = Path(raw).expanduser()
            path = (path if path.is_absolute() else workspace / path).resolve()
            inside = path == workspace or workspace in path.parents
        except (OSError, RuntimeError, ValueError):
            inside = False
        return None if inside else ("read a file outside its own folder", raw)
    if name == "send_dm" and args.get("list_targets"):
        return None
    if name == "send_message_to" and args.get("target_person") and not args.get("confirm"):
        return None  # only looks up who that is
    if name == "use_base":
        return wants_yes(args)
    if name.startswith("mcp_"):
        parts = name.split("_", 2)
        what = f"use {parts[1]}: {parts[2].replace('_', ' ')}" if len(parts) == 3 else f"use {name}"
        return what, _dump(args)
    known = _ASK.get(name)
    if known is None:
        return None
    what, key = known
    return what, str(args.get(key) or "") if key else _dump(args)


def _dump(args: dict[str, Any]) -> str:
    return "\n".join(
        f"{k}: {v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)}"
        for k, v in args.items() if v not in (None, "")
    )


class ApprovalBroker:
    def __init__(self, settings: AgentSettings, agent_name: str) -> None:
        self.settings = settings
        self.agent_name = agent_name
        self._sinks: dict[object, Sink] = {}
        self._pending: dict[str, _Pending] = {}

    # -- surfaces ------------------------------------------------------------------------

    async def attach(self, sink: Sink) -> Callable[[], None]:
        """A window opened. It is shown whatever is still waiting for an answer."""
        key = object()
        self._sinks[key] = sink
        for pending in list(self._pending.values()):
            await self._show(sink, pending.action)

        def detach() -> None:
            self._sinks.pop(key, None)

        return detach

    @staticmethod
    async def _show(sink: Sink, action: dict[str, Any]) -> bool:
        try:
            await sink(dict(action))
            return True
        except Exception as exc:
            log.debug("approval_not_shown", error=str(exc))
            return False

    async def tell(self, action: dict[str, Any]) -> bool:
        """Show something in every open window. False when there is none."""
        return any([await self._show(sink, action) for sink in list(self._sinks.values())])

    def resolve(self, request_id: str, decision: str) -> bool:
        pending = self._pending.get(str(request_id or ""))
        if pending is None or pending.answer.done() or decision not in {"once", "always", "no"}:
            return False
        pending.answer.set_result(decision)
        return True

    # -- the decision --------------------------------------------------------------------

    async def review(
        self,
        name: str,
        args: dict[str, Any],
        *,
        workspace: Path,
        platform: Any = None,
        source: str = "",
        already_refused: bool = False,
        wanted: tuple[str, str] | None = None,
    ) -> str | None:
        """None to go ahead, or the reason (for the agent) why not.

        ``wanted`` is given for tools where only what is open right now tells whether to ask."""
        wanted = wanted or describe(name, args, workspace)
        if wanted is None:
            return None
        mode = self.settings.approval
        if mode == "allow" and name not in _ALWAYS_ASK:
            return None
        what, detail = wanted
        if mode == "never":
            return (
                f"The user has switched this off: you may not {what}. Do not look for another way "
                "to do it. Say so if it matters."
            )
        if self.settings.is_remembered(name, detail):
            return None
        if source in UNATTENDED_PLATFORMS:
            return (
                f"You are on your own right now, and to {what} you need the user to agree. "
                "Leave it, and bring it up when you next talk."
            )
        if already_refused:
            return "You were already told no in this turn. Do not ask again; answer the user instead."
        decision = await self._ask(name, what, detail, platform)
        log.info("approval", tool=name, decision=decision)
        if decision == "always" and name in _CAN_REMEMBER:
            self.settings.remember(name, detail)
        if decision in ("once", "always"):
            return None
        if decision == "nobody":
            return (
                f"To {what} you need the user to agree, and nobody is at the workstation to be asked. "
                "Tell them they can open Specter and ask again."
            )
        if decision == "timeout":
            return f"You asked to {what} and got no answer, so it was not done. Do not ask again unless they bring it up."
        return (
            f"The user said no: you may not {what} this time. Do not try to reach the same result another "
            "way. Ask what they would prefer."
        )

    async def _ask(self, name: str, what: str, detail: str, platform: Any) -> str:
        confirm = getattr(platform, "confirm_action", None)
        if not self._sinks:
            if callable(confirm):
                answer = await confirm(what, detail)  # None: there is a terminal, but nobody at it
                return "nobody" if answer is None else "once" if answer else "no"
            return "nobody"

        request_id = uuid.uuid4().hex
        action = {
            "type": "action:approval_request",
            "requestId": request_id,
            "tool": name,
            "agent": self.agent_name,
            "what": what,
            # Say so when it is cut: nobody should approve something they cannot see.
            "detail": detail[:MAX_SHOWN],
            "hidden": max(0, len(detail) - MAX_SHOWN),
            "canRemember": name in _CAN_REMEMBER and len(detail) <= MAX_SHOWN,
            "expiresAt": int((time.time() + ANSWER_SECONDS) * 1000),
        }
        pending = _Pending(action, asyncio.get_running_loop().create_future())
        self._pending[request_id] = pending
        deadline = turn_deadline.get()
        until = deadline.when() if deadline is not None else None
        asked_at = asyncio.get_running_loop().time()
        if deadline is not None and until is not None:
            deadline.reschedule(None)
        try:
            shown = [await self._show(sink, action) for sink in list(self._sinks.values())]
            if not any(shown):
                return "nobody"
            return await asyncio.wait_for(pending.answer, ANSWER_SECONDS)
        except TimeoutError:
            return "timeout"
        finally:
            self._pending.pop(request_id, None)
            if deadline is not None and until is not None and not deadline.expired():
                deadline.reschedule(until + asyncio.get_running_loop().time() - asked_at)
            for sink in list(self._sinks.values()):
                await self._show(sink, {"type": "action:approval_closed", "requestId": request_id})
