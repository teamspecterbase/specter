"""The user decides what the agent does on their computer."""

from __future__ import annotations

import asyncio
import os
from types import SimpleNamespace

import pytest

from specter.agent_settings import AgentSettings
from specter.presence.tools import approvals as approvals_module
from specter.presence.tools import execution_rpc
from specter.presence.tools.approvals import ApprovalBroker, describe, turn_deadline


@pytest.fixture(autouse=True)
def on_a_personal_computer(monkeypatch):
    monkeypatch.delenv("RAILWAY_ENVIRONMENT", raising=False)
    monkeypatch.delenv("SPECTER_TOOL_APPROVAL", raising=False)


@pytest.fixture
def broker(tmp_path):
    return ApprovalBroker(AgentSettings("Rook", path=tmp_path / "settings.json"), "Rook")


async def _window(broker, answer):
    """A workstation window that answers every card with ``answer`` (None: leaves it)."""
    seen: list[dict] = []

    async def sink(action):
        seen.append(action)
        if action["type"] == "action:approval_request" and answer:
            broker.resolve(action["requestId"], answer)

    detach = await broker.attach(sink)
    return seen, detach


async def _review(broker, tool, args, tmp_path, **extra):
    return await broker.review(tool, args, workspace=tmp_path, **extra)


@pytest.mark.asyncio
async def test_looking_and_its_own_files_need_no_permission(broker, tmp_path):
    seen, _ = await _window(broker, "no")
    for tool, args in [
        ("search_web", {"query": "x"}),
        ("write_file", {"path": "a.txt", "content": "x"}),
        ("read_pdf", {"path": "mine.pdf"}),
        ("send_dm", {"list_targets": True}),
        ("send_message_to", {"target_person": "Sam", "message": "hi"}),
    ]:
        assert await _review(broker, tool, args, tmp_path) is None
    assert seen == []


@pytest.mark.asyncio
async def test_a_command_waits_for_yes_and_shows_exactly_what_runs(broker, tmp_path):
    seen, _ = await _window(broker, "once")
    assert await _review(broker, "run_command", {"command": "git status"}, tmp_path) is None
    request, closed = seen
    assert request["detail"] == "git status" and request["canRemember"] is True
    assert closed == {"type": "action:approval_closed", "requestId": request["requestId"]}
    # Yes once is once.
    await _review(broker, "run_command", {"command": "git status"}, tmp_path)
    assert len(seen) == 4


@pytest.mark.asyncio
async def test_no_means_no(broker, tmp_path):
    await _window(broker, "no")
    assert "said no" in await _review(broker, "execute_python", {"code": "print(1)"}, tmp_path)


@pytest.mark.asyncio
async def test_always_covers_only_the_same_command_and_survives_a_restart(broker, tmp_path):
    seen, _ = await _window(broker, "always")
    await _review(broker, "run_command", {"command": "npm test"}, tmp_path)
    seen.clear()
    again = ApprovalBroker(AgentSettings("Rook", path=tmp_path / "settings.json"), "Rook")
    asked, _ = await _window(again, "no")
    assert await _review(again, "run_command", {"command": "npm test"}, tmp_path) is None
    # Even alone, it may do what was allowed for good.
    assert await _review(again, "run_command", {"command": "npm test"}, tmp_path, source="autonomous") is None
    assert asked == []
    assert await _review(again, "run_command", {"command": "npm test; rm -rf ~"}, tmp_path)
    assert len(asked) == 2


@pytest.mark.asyncio
async def test_code_is_never_remembered(broker, tmp_path):
    await _window(broker, "always")
    assert await _review(broker, "execute_python", {"code": "1"}, tmp_path) is None
    assert broker.settings.remembered == []


@pytest.mark.asyncio
async def test_alone_or_with_nobody_there_it_does_not_ask(broker, tmp_path):
    assert "nobody" in await _review(broker, "run_command", {"command": "ls"}, tmp_path)
    seen, detach = await _window(broker, "once")
    refused = await _review(broker, "run_command", {"command": "ls"}, tmp_path, source="autonomous")
    assert "on your own" in refused and seen == []
    detach()
    assert "nobody" in await _review(broker, "run_command", {"command": "ls"}, tmp_path)


@pytest.mark.asyncio
async def test_the_terminal_can_answer_when_no_window_is_open(broker, tmp_path):
    asked = []

    async def confirm(what, detail):
        asked.append((what, detail))
        return True

    platform = SimpleNamespace(confirm_action=confirm)
    assert await _review(broker, "run_command", {"command": "ls"}, tmp_path, platform=platform) is None
    assert asked == [("run a command", "ls")]


@pytest.mark.asyncio
async def test_modes(broker, tmp_path, monkeypatch):
    broker.settings.update({"approval": "never"})
    assert "switched this off" in await _review(broker, "run_command", {"command": "ls"}, tmp_path)
    broker.settings.update({"approval": "allow"})
    assert await _review(broker, "run_command", {"command": "ls"}, tmp_path) is None
    fresh = AgentSettings("Rook", path=tmp_path / "other.json")
    assert fresh.approval == "ask"
    monkeypatch.setenv("RAILWAY_ENVIRONMENT", "production")
    assert fresh.approval == "allow"


@pytest.mark.asyncio
async def test_a_window_that_reconnects_sees_what_is_still_waiting(broker, tmp_path):
    await _window(broker, None)
    waiting = asyncio.create_task(_review(broker, "run_command", {"command": "ls"}, tmp_path))
    await asyncio.sleep(0)
    seen, _ = await _window(broker, "once")
    assert await waiting is None
    assert seen[0]["detail"] == "ls"


@pytest.mark.asyncio
async def test_waiting_does_not_use_up_the_turn_and_silence_is_no(broker, tmp_path, monkeypatch):
    monkeypatch.setattr(approvals_module, "ANSWER_SECONDS", 0.15)
    await _window(broker, None)
    async with asyncio.timeout(0.1) as deadline:
        token = turn_deadline.set(deadline)
        try:
            refused = await _review(broker, "run_command", {"command": "ls"}, tmp_path)
        finally:
            turn_deadline.reset(token)
        assert "no answer" in refused
        assert deadline.when() is not None


def test_long_things_say_that_they_are_cut_and_outside_files_are_named(tmp_path):
    what, detail = describe("read_pdf", {"path": "/etc/secret.pdf"}, tmp_path)
    assert "outside" in what and detail == "/etc/secret.pdf"
    assert describe("tail_file", {"path": "../settings.json"}, tmp_path)
    assert describe("mcp_github_create_issue", {"title": "x"}, tmp_path) == ("use github: create issue", "title: x")


@pytest.mark.asyncio
async def test_commands_run_in_its_own_folder_without_the_keys(tmp_path, monkeypatch):
    monkeypatch.setattr(execution_rpc, "entity_home", lambda name: tmp_path / name)
    monkeypatch.delenv("SPECTER_EXECUTION_WORKSPACE_DIR", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-very-secret")
    monkeypatch.setenv("SPECTER_BRIDGE_TOKEN", "secret-token")
    entity = SimpleNamespace(
        config=SimpleNamespace(
            name="Rook", raw={},
            harness=SimpleNamespace(
                tools={}, deployment=SimpleNamespace(mode="local"),
            ),
        )
    )
    folder = execution_rpc.workspace_root(entity)
    assert folder == (tmp_path / "Rook" / "workspace").resolve() and folder.is_dir()
    client = execution_rpc.ExecutionRPCClient(
        base_url="", rpc_path="/rpc", token="", timeout=10, allow_local_backend=True, workspace_root=folder,
    )
    # Where it runs, then everything it can see: cmd on Windows, sh elsewhere.
    show = "cd && set" if os.name == "nt" else "pwd && env"
    out = (await client.call("run_command", {"command": show, "timeout": 5}))["stdout"]
    assert str(folder) in out and "PATH=" in out.upper()
    assert "sk-very-secret" not in out and "secret-token" not in out


@pytest.mark.asyncio
async def test_after_one_no_it_does_not_ask_again_in_the_same_turn(broker, tmp_path):
    seen, _ = await _window(broker, "once")
    refused = await _review(broker, "run_command", {"command": "ls"}, tmp_path, already_refused=True)
    assert "already told no" in refused and seen == []
