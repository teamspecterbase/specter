from __future__ import annotations

import json

import pytest

from specter.presence.tools.public_web import PublicOnlyResolver, private_address
from specter.presence.tools.web import fetch_url


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "host",
    ["localhost", "127.0.0.1", "10.0.0.4", "192.168.1.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "nas.local"],
)
async def test_the_users_own_network_is_off_limits(host, monkeypatch):
    monkeypatch.delenv("SPECTER_WEB_ALLOW_PRIVATE", raising=False)
    assert await private_address(host)


@pytest.mark.asyncio
async def test_public_addresses_and_the_opt_out(monkeypatch):
    assert not await private_address("93.184.215.14")
    monkeypatch.setenv("SPECTER_WEB_ALLOW_PRIVATE", "1")
    assert not await private_address("127.0.0.1")


@pytest.mark.asyncio
async def test_fetch_and_connections_refuse(monkeypatch):
    monkeypatch.delenv("SPECTER_WEB_ALLOW_PRIVATE", raising=False)
    assert "home network" in json.loads(await fetch_url("http://127.0.0.1:3000/api/brain"))["error"]
    with pytest.raises(OSError):
        await PublicOnlyResolver().resolve("localhost", 80)
