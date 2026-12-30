"""Keeps web tools on the public internet.

A web page can tell the agent to open an address on the user's own computer or router. Those
answer anyone on the inside, so they are off limits unless ``SPECTER_WEB_ALLOW_PRIVATE=1``.
"""

from __future__ import annotations

import asyncio
import ipaddress
import os
import socket
from typing import Any

from aiohttp.abc import AbstractResolver, ResolveResult
from aiohttp.resolver import DefaultResolver


def _allowed() -> bool:
    return (os.environ.get("SPECTER_WEB_ALLOW_PRIVATE") or "").strip().lower() in ("1", "true", "yes")


def is_private(ip: str) -> bool:
    try:
        address = ipaddress.ip_address(ip.split("%", 1)[0].strip("[]"))
    except ValueError:
        return False
    mapped = getattr(address, "ipv4_mapped", None)
    return not (mapped or address).is_global


async def private_address(host: str) -> bool:
    """True when a host name or IP leads to this machine or its local network."""
    if _allowed() or not host:
        return False
    if is_private(host) or host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        return True
    try:
        found = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError:
        return False  # behind a proxy, or it does not exist: the request itself will tell
    return any(is_private(str(row[4][0])) for row in found)


class PublicOnlyResolver(AbstractResolver):
    """Refuses private addresses at connection time, so redirects cannot get around the check."""

    def __init__(self) -> None:
        self._inner = DefaultResolver()

    async def resolve(self, host: str, port: int = 0, family: Any = socket.AF_INET) -> list[ResolveResult]:
        found = await self._inner.resolve(host, port, family)
        if not _allowed() and any(is_private(row["host"]) for row in found):
            raise OSError(f"{host} is on this computer or its home network")
        return found

    async def close(self) -> None:
        await self._inner.close()
