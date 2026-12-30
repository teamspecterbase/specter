"""What the user allows this agent, and how much it may spend. Kept beside its memory.

The workstation's Settings change these through the world bridge. The agent has no tool that
can: they live outside its workspace, and only the bridge (which needs the token) writes them.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

APPROVAL_MODES = ("ask", "allow", "never")
THOUGHT_MODES = ("active", "always", "off")
DEFAULT_DAILY_TOKENS = 3_000_000
MAX_DAILY_TOKENS = 1_000_000_000
MAX_REMEMBERED = 200
MIN_CONTEXT, MAX_CONTEXT = 8_192, 2_000_000
BRAIN_KINDS = ("api", "local", "private")


def entity_home(name: str) -> Path:
    """The agent's private folder: memory, journal, settings."""
    return Path("~/.specter/entities").expanduser() / name


def on_own_container() -> bool:
    """True where the machine belongs to the agent (a Railway container), not to a person."""
    return bool((os.environ.get("RAILWAY_ENVIRONMENT") or "").strip())


class AgentSettings:
    def __init__(self, name: str, *, path: Path | None = None) -> None:
        self.path = path or entity_home(name) / "settings.json"
        self._lock = threading.Lock()
        self._data: dict[str, Any] = {}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                self._data = raw
        except (OSError, ValueError):
            pass

    # -- what is allowed -----------------------------------------------------------------

    @property
    def approval(self) -> str:
        """How commands, code and messages to others are handled.

        Asking is the rule on a person's computer. In a container of its own the agent decides.
        """
        env = (os.environ.get("SPECTER_TOOL_APPROVAL") or "").strip().lower()
        if env in APPROVAL_MODES:
            return env
        saved = self._data.get("approval")
        if saved in APPROVAL_MODES:
            return str(saved)
        return "allow" if on_own_container() else "ask"

    @property
    def remembered(self) -> list[dict[str, str]]:
        """Exact commands the user chose to always allow."""
        rows = self._data.get("remembered")
        return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []

    def is_remembered(self, tool: str, detail: str) -> bool:
        return any(r.get("tool") == tool and r.get("detail") == detail for r in self.remembered)

    def remember(self, tool: str, detail: str) -> None:
        if not self.is_remembered(tool, detail):
            rows = [*self.remembered, {"tool": tool, "detail": detail}]
            self._save({"remembered": rows[-MAX_REMEMBERED:]})

    @property
    def base(self) -> bool:
        """Whether it may use the wallet and the services on Base."""
        return self._data.get("base") is not False

    # -- what it costs -------------------------------------------------------------------

    def background_thoughts(self, *, hosted: bool) -> str:
        """When moods and inner thoughts may call the model without anyone talking to it."""
        saved = self._data.get("backgroundThoughts")
        if saved in THOUGHT_MODES:
            return str(saved)
        return "active" if hosted and not on_own_container() else "always"

    @property
    def daily_tokens(self) -> int:
        """Most tokens a day through a paid API. 0 means no limit."""
        try:
            return max(0, min(MAX_DAILY_TOKENS, int(self._data["dailyTokens"])))
        except (KeyError, TypeError, ValueError):
            return 0 if on_own_container() else DEFAULT_DAILY_TOKENS

    @property
    def context_tokens(self) -> dict[str, int]:
        """How much text it works with, for each kind of brain the user chose a size for."""
        saved = self._data.get("contextTokens")
        if not isinstance(saved, dict):
            return {}
        return {
            kind: size for kind, size in saved.items()
            if kind in BRAIN_KINDS and isinstance(size, int) and MIN_CONTEXT <= size <= MAX_CONTEXT
        }

    # -- reading and changing ------------------------------------------------------------

    def public(self, *, hosted: bool) -> dict[str, Any]:
        return {
            "approval": self.approval,
            "remembered": self.remembered,
            "backgroundThoughts": self.background_thoughts(hosted=hosted),
            "dailyTokens": self.daily_tokens,
        }

    def update(self, changes: dict[str, Any]) -> None:
        clean: dict[str, Any] = {}
        if "approval" in changes:
            if changes["approval"] not in APPROVAL_MODES:
                raise ValueError("Choose ask, allow or never.")
            clean["approval"] = changes["approval"]
        if "backgroundThoughts" in changes:
            if changes["backgroundThoughts"] not in THOUGHT_MODES:
                raise ValueError("Choose active, always or off.")
            clean["backgroundThoughts"] = changes["backgroundThoughts"]
        if "dailyTokens" in changes:
            try:
                tokens = int(changes["dailyTokens"])
            except (TypeError, ValueError):
                raise ValueError("The daily limit must be a number of tokens.") from None
            if not 0 <= tokens <= MAX_DAILY_TOKENS:
                raise ValueError("The daily limit is out of range.")
            clean["dailyTokens"] = tokens
        if "contextTokens" in changes:
            chosen = changes["contextTokens"]
            if not isinstance(chosen, dict) or not set(chosen) <= set(BRAIN_KINDS):
                raise ValueError("Say for which kind of brain the context is.")
            sizes = self.context_tokens
            for kind, size in chosen.items():
                if not size:
                    sizes.pop(kind, None)  # automatic
                elif isinstance(size, int) and not isinstance(size, bool) and MIN_CONTEXT <= size <= MAX_CONTEXT:
                    sizes[kind] = size
                else:
                    raise ValueError(f"The context has to be between {MIN_CONTEXT:,} and {MAX_CONTEXT:,} tokens.")
            clean["contextTokens"] = sizes
        if "base" in changes:
            if not isinstance(changes["base"], bool):
                raise ValueError("Switch it on or off.")
            clean["base"] = changes["base"]
        forget = changes.get("forget")
        if isinstance(forget, dict):
            clean["remembered"] = [
                r for r in self.remembered
                if (r.get("tool"), r.get("detail")) != (forget.get("tool"), forget.get("detail"))
            ]
        elif forget == "all":
            clean["remembered"] = []
        if clean:
            self._save(clean)

    def _save(self, changes: dict[str, Any]) -> None:
        with self._lock:
            self._data = {**self._data, **changes}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._data, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
