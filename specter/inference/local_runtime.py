"""Free GPU memory held by a local Ollama runtime the Entity no longer uses."""

from __future__ import annotations

from typing import Iterable

import aiohttp
import structlog

log = structlog.get_logger("specter.inference.local_runtime")


def _canonical(name: str) -> str:
    n = (name or "").strip()
    return n if ":" in n.rsplit("/", 1)[-1] else f"{n}:latest"


async def unload_local_models(
    base_url: str, models: Iterable[str], *, timeout_seconds: float = 8.0
) -> list[str]:
    """Ask Ollama to drop ``models`` from memory. Returns the ones that were loaded.

    Only models named here are touched, so anything else the person runs in
    Ollama stays loaded. A missing or stopped Ollama is not an error.
    """
    base = (base_url or "").strip().rstrip("/")
    wanted = {_canonical(m) for m in models if (m or "").strip()}
    if not base or not wanted:
        return []
    released: list[str] = []
    timeout = aiohttp.ClientTimeout(total=timeout_seconds, connect=1.5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(f"{base}/api/ps") as resp:
                if resp.status >= 400:
                    return []
                loaded = [str(m.get("name") or "") for m in (await resp.json()).get("models") or []]
            for name in loaded:
                if _canonical(name) not in wanted:
                    continue
                async with session.post(
                    f"{base}/api/generate", json={"model": name, "keep_alive": 0}
                ) as resp:
                    if resp.status < 400:
                        released.append(name)
    except Exception as exc:
        log.debug("local_model_unload_skipped", error=str(exc)[:200])
    return released
