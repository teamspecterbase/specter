"""The files that make an agent who it is, for the editor in the workstation.

The character is one YAML file. The one that comes with Specter is never changed: an edited copy
is kept beside the agent's memory and used instead, so updates and edits stay out of each other's
way, and "back to the original" is deleting that copy. Every save keeps the version before it.

The agent's own file tools do not reach these files: they are outside its workspace.
"""

from __future__ import annotations

import difflib
import hashlib
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import yaml

from specter.agent_settings import entity_home

if TYPE_CHECKING:
    from specter.entity import Entity

MAX_BYTES = 1_000_000
KEEP_VERSIONS = 40
BRAINS = ("api", "local", "private")

#: What each kind of brain may set for itself, under ``cognition.by_brain``.
BRAIN_FIELDS = (
    "temperature", "thinking_mode", "max_context_tokens", "deliberate_max_tokens",
    "use_api_tools", "message_budget_per_turn", "tool_continuation_rounds",
)

_TOP_LEVEL = {
    "name", "created", "values", "boundaries", "personality", "drives", "cognition", "autonomy",
    "automations", "presence", "embodiment", "tools", "mcp_servers", "firecrawl",
    "continuity",
}


class FileProblem(ValueError):
    """Something the person can fix. ``at`` is the path in the YAML, ``line`` counts from 1."""

    def __init__(self, message: str, *, at: list[str | int] | None = None, line: int | None = None,
                 code: str = "invalid") -> None:
        super().__init__(message)
        self.at, self.line, self.code = at, line, code


class _UniqueKeys(yaml.SafeLoader):
    """Plain YAML drops the first of two equal keys without a word. Here that is a mistake."""


def _mapping(loader: _UniqueKeys, node: yaml.MappingNode, deep: bool = False) -> dict[Any, Any]:
    seen: set[Any] = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=True)
        if key in seen:
            raise FileProblem(f'"{key}" is there twice. Only one can count.', line=key_node.start_mark.line + 1)
        seen.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep)


_UniqueKeys.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _mapping)


def version_of(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def parse_character(text: str) -> dict[str, Any]:
    try:
        data = yaml.load(text, Loader=_UniqueKeys)  # noqa: S506 - a SafeLoader
    except yaml.MarkedYAMLError as exc:
        mark = exc.problem_mark or exc.context_mark
        raise FileProblem(
            f"This is not valid YAML: {exc.problem or exc.context or 'something is off here'}.",
            line=mark.line + 1 if mark else None,
        ) from None
    except yaml.YAMLError as exc:
        raise FileProblem(f"This is not valid YAML: {exc}") from None
    if not isinstance(data, dict):
        raise FileProblem("The file has to be a list of settings, such as name: Rook.")
    return data


def _need(ok: bool, message: str, *at: str | int) -> None:
    if not ok:
        raise FileProblem(message, at=list(at))


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def check_character(data: dict[str, Any], *, name: str) -> list[str]:
    """Raise for what would break the agent; return what is only odd."""
    _need(isinstance(data.get("name"), str) and bool(data["name"].strip()), "The agent needs a name.", "name")
    _need(
        data["name"] == name,
        f"The name in this file is what the agent's memory is filed under, so it has to stay {name}. "
        "What it is called in the scene is in the Body file.",
        "name",
    )
    sections = ("personality", "drives", "cognition", "autonomy", "automations", "presence", "tools")
    for key in sections:
        _need(data.get(key) is None or isinstance(data[key], dict), f"{key} has to hold settings, not a single value.", key)

    pers = data.get("personality") or {}
    for key in ("core_traits", "behavioral_patterns", "voice"):
        _need(pers.get(key) is None or isinstance(pers[key], dict), f"{key} has to hold settings.", "personality", key)
    for trait, value in (pers.get("core_traits") or {}).items():
        _need(_number(value) and 0 <= value <= 1, f"{trait} has to be a number from 0 to 1.", "personality", "core_traits", trait)
    _need(isinstance(pers.get("backstory") or "", str), "The backstory has to be text.", "personality", "backstory")
    voice = pers.get("voice") or {}
    level = voice.get("emotional_expressiveness")
    _need(level is None or (_number(level) and 0 <= level <= 1), "emotional_expressiveness has to be a number from 0 to 1.",
          "personality", "voice", "emotional_expressiveness")
    for at in (("values",), ("boundaries",), ("drives", "curiosity_topics"), ("personality", "voice", "quirks")):
        value: Any = data
        for part in at:
            value = (value or {}).get(part)
        _need(value is None or isinstance(value, list), f"{at[-1]} has to be a list, one line each with a dash.", *at)
        for i, item in enumerate(value or []):
            _need(isinstance(item, (str, int, float)), 'Each line has to be plain text. Put it in "quotes" if it has a colon.', *at, i)

    whole = {
        "drives": ("attachment_threshold", "restlessness_decay", "initiative_cooldown"),
        "cognition": ("deliberate_max_tokens", "system_prompt_char_limit", "rolling_history_max_messages",
                      "history_message_char_limit", "max_context_tokens", "thinking_budget",
                      "message_budget_per_turn", "tool_continuation_rounds"),
        "autonomy": ("min_cycle_gap_seconds", "max_cycles_per_hour", "base_wake_interval_min", "base_wake_interval_max"),
    }
    for section, keys in whole.items():
        for key in keys:
            value = (data.get(section) or {}).get(key)
            _need(value is None or (_number(value) and value >= 0), f"{key} has to be a number, 0 or more.", section, key)
    auto = data.get("autonomy") or {}
    low, high = auto.get("base_wake_interval_min"), auto.get("base_wake_interval_max")
    _need(low is None or high is None or low <= high, "The shortest time between wakes is longer than the longest.",
          "autonomy", "base_wake_interval_min")

    cog = data.get("cognition") or {}
    _check_thinking(cog, ("cognition",))
    by_brain = cog.get("by_brain")
    _need(by_brain is None or isinstance(by_brain, dict), "by_brain has to hold api, local or private.", "cognition", "by_brain")
    notes: list[str] = []
    for brain, own in (by_brain or {}).items():
        _need(brain in BRAINS, f"There is no kind of brain called {brain}. Use api, local or private.", "cognition", "by_brain", brain)
        _need(own is None or isinstance(own, dict), f"{brain} has to hold settings.", "cognition", "by_brain", brain)
        _check_thinking(own or {}, ("cognition", "by_brain", brain))
        for key in own or {}:
            if key not in BRAIN_FIELDS:
                notes.append(f"by_brain › {brain} › {key} has no effect: only some settings can differ per brain.")
    for key in data:
        if key not in _TOP_LEVEL:
            close = difflib.get_close_matches(str(key), _TOP_LEVEL, n=1)
            notes.append(f'Nothing reads "{key}".' + (f' Did you mean "{close[0]}"?' if close else ""))
    return notes


def _check_thinking(cog: dict[str, Any], at: tuple[str, ...]) -> None:
    heat = cog.get("temperature")
    _need(heat is None or (_number(heat) and 0 <= heat <= 2), "temperature has to be a number from 0 to 2.", *at, "temperature")
    size = cog.get("max_context_tokens")
    _need(size is None or (_number(size) and size >= 2048), "The context has to be at least 2048 tokens.", *at, "max_context_tokens")
    for key in ("thinking_mode", "use_api_tools", "always_deliberate", "fast_deliberate_mode"):
        _need(cog.get(key) is None or isinstance(cog[key], bool), f"{key} has to be true or false.", *at, key)


# ── Files ────────────────────────────────────────────────────────────────────


@dataclass
class AgentFile:
    id: str
    label: str
    about: str
    language: str
    path: Path
    editable: bool = True
    original: Path | None = None
    group: str = "Who it is"


def edited_character_path(name: str) -> Path:
    return entity_home(name) / "character.yaml"


class AgentFiles:
    def __init__(self, entity: Entity) -> None:
        self.entity = entity

    @property
    def _name(self) -> str:
        return self.entity.config.name

    def _all(self) -> list[AgentFile]:
        cfg = self.entity.config
        original = Path(cfg.source_path) if cfg.source_path else None
        live = cfg.is_live_container()
        found = []
        if original is not None and not live:
            found.append(AgentFile(
                "character", "Character", "Personality, voice, values, interests and how it thinks",
                "yaml", edited_character_path(self._name), original=original,
            ))
        found.append(AgentFile(
            "knowledge", "Knowledge", "What it has written down for itself. It reads this and adds to it",
            "markdown", Path(cfg.knowledge_path()).expanduser(), editable=not live, group="What it knows",
        ))
        for folder, group, about, editable in (
            (cfg.skills_dir(), "Skills", "A way of doing something that it learned", not live),
            (cfg.relationships_dir(), "People", "Its notes about someone, written from its memory", False),
        ):
            base = Path(folder).expanduser()
            if base.is_dir():
                kind = group.lower()
                for path in sorted(base.rglob("*.md"))[:200]:
                    if path.is_file() and not path.is_symlink():
                        rel = path.relative_to(base).as_posix()
                        found.append(AgentFile(f"{kind}/{rel}", path.stem.replace("_", " ").replace("-", " "), about,
                                               "markdown", path, editable=editable, group=group))
        for file_id, label, about, path in (
            ("journal", "Journal", "Its own diary", cfg.journal_path()),
            ("self-model", "Self-model", "How it currently describes itself", cfg.self_model_path()),
        ):
            p = Path(path).expanduser()
            if p.is_file():
                found.append(AgentFile(file_id, label, about, "json" if p.suffix == ".json" else "markdown", p,
                                       editable=False, group="What it knows"))
        return found

    def _file(self, file_id: str) -> AgentFile:
        for file in self._all():
            if file.id == file_id:
                return file
        raise FileProblem("That file is not there any more.", code="missing")

    @staticmethod
    def _text(file: AgentFile) -> str:
        path = file.path if file.path.is_file() or file.original is None else file.original
        try:
            size = path.stat().st_size
            raw = path.read_bytes() if size <= MAX_BYTES else b""
        except FileNotFoundError:
            return ""
        if size > MAX_BYTES:
            raise FileProblem("This file is too large to open here.", code="large")
        return raw.decode("utf-8-sig", errors="replace").replace("\r\n", "\n")

    def list(self) -> list[dict[str, Any]]:
        out = []
        for file in self._all():
            path = file.path if file.path.is_file() or file.original is None else file.original
            try:
                stat = path.stat()
                size, changed = stat.st_size, stat.st_mtime
            except OSError:
                size, changed = 0, 0.0
            out.append({
                "id": file.id, "label": file.label, "about": file.about, "group": file.group, "language": file.language,
                "editable": file.editable, "edited": bool(file.original and file.path.is_file()),
                "hasOriginal": file.original is not None, "size": size, "changedAt": int(changed * 1000),
            })
        return out

    def read(self, file_id: str) -> dict[str, Any]:
        file = self._file(file_id)
        text = self._text(file)
        return {"id": file.id, "text": text, "version": version_of(text), "editable": file.editable,
                "edited": bool(file.original and file.path.is_file())}

    def original(self, file_id: str) -> dict[str, Any]:
        file = self._file(file_id)
        if file.original is None:
            raise FileProblem("This file has no original to go back to.")
        text = file.original.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
        return {"id": file.id, "text": text, "version": version_of(text)}

    async def write(self, file_id: str, text: str, version: str, *, force: bool = False) -> dict[str, Any]:
        file = self._file(file_id)
        if not file.editable:
            raise FileProblem("This one can only be read: the agent writes it from its memory.")
        text = text.replace("\r\n", "\n")
        if len(text.encode("utf-8")) > MAX_BYTES:
            raise FileProblem("This is too long to keep. The limit is 1 MB.")
        current = self._text(file)
        if not force and version_of(current) != version:
            raise FileProblem("This file has changed since you opened it.", code="conflict")
        notes: list[str] = []
        data = None
        if file.id == "character":
            data = parse_character(text)
            notes = check_character(data, name=self._name)
            self.entity.check_character(data)
        self._remember(file, current)
        same = file.original is not None and self.original(file_id)["text"] == text
        if same:
            file.path.unlink(missing_ok=True)  # as it came with Specter: follow that again, updates included
        else:
            self._store(file.path, text)
        applied = await self._apply(file, data)
        return {"id": file.id, "version": version_of(text), "notes": notes,
                "edited": file.original is not None and not same, **applied}

    async def reset(self, file_id: str) -> dict[str, Any]:
        """Back to the file that came with Specter."""
        file = self._file(file_id)
        if file.original is None:
            raise FileProblem("This file has no original to go back to.")
        if file.path.is_file():
            data = parse_character(file.original.read_text(encoding="utf-8-sig"))
            self._remember(file, self._text(file))
            file.path.unlink()
            applied = await self._apply(file, data)
        else:
            applied = {"restart": self.entity.needs_restart(), "later": False}
        return {**self.read(file_id), "notes": [], **applied}

    async def _apply(self, file: AgentFile, data: dict[str, Any] | None) -> dict[str, Any]:
        if file.id == "character" and data is not None:
            return await self.entity.apply_character(data)
        if file.id == "knowledge":
            await self.entity.knowledge.refresh_after_edit()
        self.entity.personality.invalidate_cache()
        return {"restart": self.entity.needs_restart(), "later": False}

    @staticmethod
    def _store(path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8", newline="\n")
        tmp.replace(path)

    # -- versions -------------------------------------------------------------------------

    def _versions(self, file: AgentFile) -> Path:
        return entity_home(self._name) / "versions" / re.sub(r"[^A-Za-z0-9._-]+", "_", file.id)

    def _remember(self, file: AgentFile, text: str) -> None:
        if not text:
            return
        folder = self._versions(file)
        folder.mkdir(parents=True, exist_ok=True)
        kept = sorted(folder.glob("*.txt"))
        if kept and kept[-1].read_text(encoding="utf-8") == text:
            return
        (folder / f"{int(time.time() * 1000)}.txt").write_text(text, encoding="utf-8", newline="\n")
        for old in sorted(folder.glob("*.txt"))[:-KEEP_VERSIONS]:
            old.unlink()

    def history(self, file_id: str) -> list[dict[str, Any]]:
        folder = self._versions(self._file(file_id))
        if not folder.is_dir():
            return []
        return [{"id": p.stem, "at": int(p.stem), "size": p.stat().st_size}
                for p in sorted(folder.glob("*.txt"), reverse=True) if p.stem.isdigit()]

    def past(self, file_id: str, which: str) -> dict[str, Any]:
        path = self._versions(self._file(file_id)) / f"{which}.txt"
        if not re.fullmatch(r"\d{10,16}", which) or not path.is_file():
            raise FileProblem("That version is not there any more.", code="missing")
        text = path.read_text(encoding="utf-8")
        return {"id": file_id, "text": text, "version": version_of(text)}

    # -- the bridge -----------------------------------------------------------------------

    async def handle(self, ask: dict[str, Any]) -> dict[str, Any]:
        op, file_id = str(ask.get("op") or ""), str(ask.get("file") or "")
        if op == "list":
            return {"files": self.list(), "state": await self.entity.editor_state()}
        if op == "read":
            return self.read(file_id)
        if op == "original":
            return self.original(file_id)
        if op == "history":
            return {"versions": self.history(file_id)}
        if op == "past":
            return self.past(file_id, str(ask.get("which") or ""))
        if op == "check":
            data = parse_character(str(ask.get("text") or "")) if file_id == "character" else None
            if data is None:
                return {"notes": []}
            notes = check_character(data, name=self._name)
            self.entity.check_character(data)
            return {"notes": notes}
        if op == "write":
            if not isinstance(ask.get("text"), str):
                raise FileProblem("There is nothing to save.")
            return await self.write(file_id, ask["text"], str(ask.get("version") or ""), force=ask.get("force") is True)
        if op == "reset":
            return await self.reset(file_id)
        if op == "forget-growth":
            return {"later": not await self.entity.forget_growth(), "state": await self.entity.editor_state()}
        if op == "models":
            return {"models": sorted(await self.entity.client.list_models())[:600]}
        raise FileProblem("Unknown request.")
