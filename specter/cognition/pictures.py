"""Pictures a tool brings back in the middle of a turn.

Tool results are plain text, so a tool that has something to show puts it here and the agent
loop hands it to the model with its next message. Pictures are only for the turn they belong
to: they are never written into history.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any

_PENDING: ContextVar[list[dict[str, Any]] | None] = ContextVar("specter_turn_pictures", default=None)

#: Models that answered an image with an error; they get text only from then on.
_TEXT_ONLY: set[str] = set()


def begin_turn() -> None:
    _PENDING.set([])


def show(data_uri: str, caption: str) -> bool:
    """Queue a picture for the model's next step. False when nothing is there to receive it."""
    pending = _PENDING.get()
    if pending is None or not data_uri.startswith("data:image/"):
        return False
    pending.append({"url": data_uri, "caption": caption})
    return True


def with_pictures(text: str) -> str | list[dict[str, Any]]:
    """The text, with any queued pictures after it."""
    pending = _PENDING.get()
    if not pending:
        return text
    parts: list[dict[str, Any]] = [{"type": "text", "text": text}]
    for picture in pending[-2:]:
        parts.append({"type": "text", "text": picture["caption"]})
        parts.append({"type": "image_url", "image_url": {"url": picture["url"], "detail": "auto"}})
    pending.clear()
    return parts


def has_pictures(messages: list[dict[str, Any]]) -> bool:
    return any(
        isinstance(m.get("content"), list)
        and any(isinstance(b, dict) and b.get("type") == "image_url" for b in m["content"])
        for m in messages
    )


def without_pictures(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for m in messages:
        content = m.get("content")
        if isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "image_url" for b in content):
            kept = [b for b in content if not (isinstance(b, dict) and b.get("type") == "image_url")]
            kept.append({"type": "text", "text": "[There was a picture here, but this model cannot see pictures. Go by the written description.]"})
            if all(b.get("type") == "text" for b in kept):
                m = {**m, "content": "\n".join(str(b.get("text", "")) for b in kept)}
            else:
                m = {**m, "content": kept}
        out.append(m)
    return out


def cannot_see(model: str) -> bool:
    return model in _TEXT_ONLY


def refused_pictures(error: BaseException) -> bool:
    """Whether an error means the model takes no images (as opposed to any other failure)."""
    text = str(error).lower()
    return any(w in text for w in ("image", "vision", "multimodal", "multi-modal")) and any(
        w in text
        for w in ("support", "invalid", "not allowed", "unknown", "unrecognized", "cannot", "expected", "unable", "does not")
    )


def remember_text_only(model: str) -> None:
    _TEXT_ONLY.add(model)
