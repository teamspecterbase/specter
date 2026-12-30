"""Read the brain choice the workstation saves (``workstation/.runtime/brain.json``)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_FIELDS = ("mode", "provider", "model", "baseUrl", "apiKey", "embeddingMode", "embeddingModel")


def load_brain_file(path: str | None) -> dict[str, Any] | None:
    """Return a payload for ``Entity.configure_inference``, or None when nothing is saved."""
    if not (path or "").strip():
        return None
    try:
        saved = json.loads(Path(str(path)).expanduser().read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    if not isinstance(saved, dict) or saved.get("configured") is not True:
        return None
    runtime: dict[str, Any] = {key: str(saved.get(key) or "") for key in _FIELDS}
    if runtime["embeddingMode"] == "linked":
        source = str(saved.get("embeddingProvider") or "")
        profiles = saved.get("frontierProfiles")
        profile = profiles.get(source) if isinstance(profiles, dict) else None
        profile = profile if isinstance(profile, dict) else {}
        runtime["embeddingLink"] = {
            "provider": source,
            "apiKey": str(profile.get("apiKey") or ""),
            "baseUrl": str(profile.get("baseUrl") or ""),
            "model": runtime["embeddingModel"],
        }
    return runtime
