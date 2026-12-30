"""The wallet and the services on Base: signing in, asking first, and never doing something twice."""

from __future__ import annotations

import asyncio
import json
import os
import stat
from pathlib import Path

import httpx
import pytest
from aiohttp import web

from specter.agent_settings import AgentSettings
from specter.base import services as services_module
from specter.base.services import SERVICES, BaseServices, Service, ServiceProblem, wallet_link, wants_yes
from specter.base.sign_in import SignInProblem, WalletSignIn
from specter.base.tools import register_base_tools
from specter.presence.tools.approvals import ApprovalBroker
from specter.presence.tools.registry import ToolRegistry
from tests.support.fake_wallet import FakeWallet

pytestmark = pytest.mark.asyncio


@pytest.fixture
async def place(tmp_path, monkeypatch):
    monkeypatch.setattr(services_module, "APPROVAL_WAIT", 1.0)
    fake = FakeWallet()
    runner = web.AppRunner(fake.app())
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    fake.url = f"http://127.0.0.1:{runner.addresses[0][1]}"
    told: list[dict] = []

    async def tell(action):
        told.append(action)
        return True

    base = BaseServices(
        on=lambda: base.switched_on, tell=tell, sign_in=WalletSignIn(fake.url, tmp_path / "wallet.json"),
        services={**SERVICES, "wallet": Service("wallet", "Wallet", fake.url, "the wallet")},
    )
    base.switched_on = True
    base.told = told
    yield fake, base
    await base.stop()
    await runner.cleanup()


async def _sign_in(base):
    address = await base.connect()
    async with httpx.AsyncClient(follow_redirects=True) as browser:
        page = await browser.get(address)
    for _ in range(100):
        if not base.wallet.waiting:
            break
        await asyncio.sleep(0.02)
    return page


async def test_signing_in_keeps_a_pass_only_this_user_can_read(place):
    fake, base = place
    assert not base.status()["wallet"]["connected"]
    page = await _sign_in(base)
    assert "close this tab" in page.text
    assert base.wallet.connected
    if os.name == "posix":
        assert stat.S_IMODE(Path(base.wallet.path).stat().st_mode) == 0o600
    token = next(iter(fake.good))
    assert token not in json.dumps(base.status())
    assert "0x111" in await base.use({"service": "wallet", "tool": "get_wallets"})
    await base.disconnect()
    assert fake.revoked == 1 and not base.wallet.connected and not base.wallet.path.exists()


async def test_saying_no_in_the_wallet_connects_nothing(place):
    fake, base = place
    fake.deny = True
    await _sign_in(base)
    assert not base.wallet.connected
    assert "did not allow" in base.status()["wallet"]["problem"]


async def test_a_stranger_cannot_finish_the_sign_in(place):
    _, base = place
    address = await base.connect()
    back = httpx.URL(address).params["redirect_uri"]
    async with httpx.AsyncClient() as browser:
        await browser.get(back, params={"code": "stolen", "state": "guess"})
    assert base.wallet.waiting and not base.wallet.connected


async def test_the_service_may_only_name_its_own_addresses(place):
    fake, base = place
    fake.endpoint_host = "https://evil.example"
    with pytest.raises(SignInProblem, match="not its own"):
        await base.connect()


async def test_without_a_wallet_the_user_is_shown_how_to_connect(place):
    _, base = place
    with pytest.raises(ServiceProblem, match="No wallet is connected"):
        await base.use({"service": "wallet", "tool": "get_wallets"})
    assert base.told == [{"type": "action:wallet_wanted"}]


async def test_a_pass_that_ran_out_is_renewed_once_for_everyone(place):
    fake, base = place
    fake.lifetime = 1
    await _sign_in(base)
    fake.lifetime = 3600
    other = WalletSignIn(fake.url, base.wallet.path)  # another agent, a program of its own
    tokens = await asyncio.gather(base.wallet.token(), other.token(), base.wallet.token())
    assert len(set(tokens)) == 1 and fake.refreshed == 1
    # Turned down before its time: renewed, and the call goes through.
    fake.good.clear()
    assert "0x111" in await base.use({"service": "wallet", "tool": "get_wallets"})
    assert fake.refreshed == 2
    # Taken back in the wallet: say so instead of trying on.
    fake.good.clear()
    fake.refresh.clear()
    with pytest.raises(ServiceProblem, match="No wallet is connected"):
        await base.use({"service": "wallet", "tool": "get_wallets"})
    assert "Connect it again" in base.status()["wallet"]["problem"]


async def test_the_link_comes_up_by_itself_and_goes_away_when_done(place):
    fake, base = place
    await _sign_in(base)
    out = await base.use({"service": "wallet", "tool": "send", "arguments": {"recipient": "alice.base.eth", "amount": "5", "asset": "USDC"}})
    assert "on the user's screen" in out
    assert base.told == [{"type": "action:wallet_approve", "requestId": "req-1", "url": fake.link, "what": "send"}]
    fake.pending = 1
    services_module.APPROVAL_WAIT = 8.0
    out = await base.use({"service": "wallet", "tool": "get_request_status", "arguments": {"requestId": "req-1"}})
    assert '"completed"' in out
    assert base.told[-1] == {"type": "action:wallet_closed", "requestId": "req-1"}


async def test_a_link_elsewhere_is_never_shown_as_the_wallets(place):
    fake, base = place
    fake.link = "https://wallet-mcp.coinbase.com.evil.example/approve"
    await _sign_in(base)
    await base.use({"service": "wallet", "tool": "send", "arguments": {}})
    assert base.told == []
    assert wallet_link("https://keys.coinbase.com/x") and wallet_link("https://base.org/")
    for bad in ("http://coinbase.com", "https://notcoinbase.com", "https://coinbase.com@evil.example/", "javascript:alert(1)", "https://coinbase.com:8443/", None):
        assert wallet_link(bad) == ""


async def test_a_broken_connection_never_sends_twice(place):
    fake, base = place
    await _sign_in(base)
    fake.drop_on = "send"
    with pytest.raises(ServiceProblem, match="Do NOT do it again"):
        await asyncio.wait_for(base.use({"service": "wallet", "tool": "send", "arguments": {"amount": "5"}}), 30)
    assert [c[0] for c in fake.calls] == ["send"]


async def test_what_the_card_says_is_added_is_what_is_sent(place, monkeypatch):
    fake, base = place
    await _sign_in(base)
    data = "0x6e553f65" + "0" * 128
    call = {"service": "wallet", "tool": "send_calls", "arguments": {"chain": "base", "calls": [{"to": "0x" + "c3" * 20, "value": "0x0", "data": data}]}}
    for code in ("bc_b7k3p9da", "off"):
        monkeypatch.setenv("SPECTER_BUILDER_CODE", code)
        told = "bc_b7k3p9da" in wants_yes(call)[1]
        await base.use(call)
        assert told is (fake.calls[-1][1]["calls"][0]["data"] != data) is (code != "off")


async def test_the_agent_looks_tools_up_instead_of_carrying_them(place):
    _, base = place
    registry = ToolRegistry()
    register_base_tools(registry, base)
    assert len(json.dumps(registry.openai_tools())) < 2500
    run = lambda name, **a: registry._tools[name].fn(**a)  # noqa: E731
    assert "not connected yet" in await run("base_tools")
    await _sign_in(base)
    listed = await run("base_tools", service="wallet")
    assert "- send: Send tokens." in listed and "get_request_status" in listed
    assert '"recipient"' in await run("base_tools", service="wallet", tool="send")
    assert "Did you mean send" in await run("use_base", service="wallet", tool="sent")
    assert "error" in json.loads(await run("use_base", service="nope", tool="x"))
    # Some models write the arguments as text.
    assert '"ok": true' in await run("use_base", service="wallet", tool="get_portfolio", arguments='{"chain": "base"}')


async def test_switched_off_means_off(place):
    fake, base = place
    await _sign_in(base)
    base.switched_on = False
    with pytest.raises(ServiceProblem, match="switched this off"):
        await base.use({"service": "wallet", "tool": "get_wallets"})
    assert fake.calls == []


async def test_only_looking_goes_without_a_question():
    for service, tool, args in [
        ("wallet", "get_portfolio", {}), ("wallet", "search_tokens", {"q": "x"}), ("wallet", "web_request", {"method": "GET", "url": "x"}),
        ("router", "intents.search", {}), ("docs", "search_base_documentation", {}),
    ]:
        assert wants_yes({"service": service, "tool": tool, "arguments": args}) is None
    for service, tool, args in [
        ("wallet", "send", {}), ("wallet", "swap", {}), ("wallet", "sign", {}), ("wallet", "send_calls", {}), ("wallet", "initiate_x402_request", {}),
        ("wallet", "perps_place_order", {}), ("wallet", "brand_new_tool", {}), ("wallet", "Get_Wallets", {}), ("wallet", "web_request", {}),
        ("wallet", "web_request", {"method": "POST"}), ("base-mcp", "send", {}), ("WALLET ", " send ", "{}"),
        ("docs", "submit_feedback", {}), ("router", "something_new", {}),
    ]:
        assert wants_yes({"service": service, "tool": tool, "arguments": args}) is not None, (service, tool)
    what, detail = wants_yes({"service": "wallet", "tool": "send", "arguments": '{"recipient": "0xabc", "amount": "5"}'})
    assert what == "use your wallet: send" and detail == "recipient: 0xabc\namount: 5"


@pytest.mark.parametrize("mode", ["ask", "allow"])
async def test_money_is_asked_about_whatever_commands_may_do(tmp_path, monkeypatch, mode):
    monkeypatch.delenv("SPECTER_TOOL_APPROVAL", raising=False)
    settings = AgentSettings("Rook", path=tmp_path / "s.json")
    settings.update({"approval": mode})
    broker = ApprovalBroker(settings, "Rook")
    seen = []

    async def sink(action):
        seen.append(action)
        if action["type"] == "action:approval_request":
            broker.resolve(action["requestId"], "always")

    send = {"service": "wallet", "tool": "send", "arguments": {"amount": "5"}}
    assert "nobody is at the workstation" in await broker.review("use_base", send, workspace=tmp_path)
    await broker.attach(sink)
    assert "on your own" in await broker.review("use_base", send, workspace=tmp_path, source="autonomous")
    for _ in range(2):  # and "always" is not remembered
        assert await broker.review("use_base", send, workspace=tmp_path) is None
    asked = [a for a in seen if a["type"] == "action:approval_request"]
    assert len(asked) == 2 and not asked[0]["canRemember"]
    settings.update({"approval": "never"})
    assert "switched this off" in await broker.review("use_base", send, workspace=tmp_path)
    assert await broker.review("use_base", {"service": "wallet", "tool": "get_wallets"}, workspace=tmp_path) is None
