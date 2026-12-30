"""An agent may say something nobody asked for, but it does not keep talking to itself."""

from types import SimpleNamespace

import pytest

from specter.bridge import bridge_server
from specter.bridge.bridge_server import _handle_shell_event, _may_speak_first


def _entity(mode="active"):
    settings = SimpleNamespace(background_thoughts=lambda *, hosted: mode)
    return SimpleNamespace(settings=settings, hosted_brain=True, _user_spoke_at=0.0, _spoke_first_at=0.0)


def test_it_greets_once_and_then_waits_for_an_answer():
    entity = _entity()
    assert _may_speak_first(entity, "proximity", 1000)
    entity._spoke_first_at = 1000
    assert not _may_speak_first(entity, "proximity", 9000)
    assert not _may_speak_first(entity, "silence", 9000)


def test_it_leaves_a_conversation_alone_until_there_is_a_lull():
    entity = _entity()
    entity._user_spoke_at = 1000
    assert not _may_speak_first(entity, "silence", 1030)
    assert _may_speak_first(entity, "silence", 1200)
    assert not _may_speak_first(entity, "proximity", 1200)
    assert _may_speak_first(entity, "proximity", 1700)


def test_it_stays_quiet_when_thoughts_of_its_own_are_off():
    assert not _may_speak_first(_entity("off"), "silence", 1000)


@pytest.mark.asyncio
async def test_nothing_reaches_the_model_when_it_may_not_speak(monkeypatch):
    entity = _entity()
    entity._spoke_first_at = 5.0
    event = {"type": "event:behavior_prompt", "prompt": "Say hello.", "context": {"triggerType": "proximity"}}
    assert await _handle_shell_event(entity, "event:behavior_prompt", event, "s", "rook", "Rook") == []
    assert bridge_server._QUIET_BEFORE["proximity"] > bridge_server._QUIET_BEFORE_ANY


@pytest.mark.asyncio
async def test_its_remarks_stop_when_its_own_share_is_used_up():
    asked = []

    class Meter:
        def check(self):
            from specter.inference.usage import DailyLimitReached, purpose
            asked.append(purpose.get())
            raise DailyLimitReached("used up")

    entity = _entity()
    entity.usage = Meter()
    event = {"type": "event:behavior_prompt", "prompt": "Say hello.", "context": {"triggerType": "proximity"}}
    assert await _handle_shell_event(entity, "event:behavior_prompt", event, "s", "rook", "Rook") == []
    assert asked == ["own"]
