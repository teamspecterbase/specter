"""What the agent spends: counted, capped, and quiet when nobody is there."""

from __future__ import annotations

import time
from types import SimpleNamespace

import aiohttp
import pytest

from specter.agent_settings import AgentSettings
from specter.inference.errors import explain
from specter.inference.openai_transport import _cache_usage, _window
from specter.inference.types import ChatCompletionResult
from specter.inference.usage import (
    DailyLimitReached,
    MeteredProvider,
    UsageMeter,
    price_of,
    spending_on,
)
from specter.presence.daemon import PresenceDaemon


class FakeProvider:
    def __init__(self, missing=()):
        self.asked, self.missing = [], set(missing)

    async def chat_completion(self, model, messages, **options):
        self.asked.append(model)
        if model in self.missing:
            raise _http_error(404, "model_not_found")
        if options.get("stream"):
            async def words():
                yield "hello "
                yield "there"
            return words()
        return ChatCompletionResult(content="ok", usage={"prompt_tokens": 900, "completion_tokens": 100})


def _http_error(status, message):
    return aiohttp.ClientResponseError(SimpleNamespace(real_url="x"), (), status=status, message=message)


@pytest.fixture
def meter(tmp_path, monkeypatch):
    monkeypatch.delenv("RAILWAY_ENVIRONMENT", raising=False)
    return UsageMeter(tmp_path / "usage.json", AgentSettings("Rook", path=tmp_path / "settings.json"))


@pytest.mark.asyncio
async def test_calls_are_counted_priced_and_kept(meter, tmp_path):
    provider = MeteredProvider(FakeProvider(), meter, "anthropic")
    await provider.chat_completion("claude-opus-5-6", [{"role": "user", "content": "hi"}])
    today = UsageMeter(tmp_path / "usage.json", meter.settings).summary()["today"]
    assert today == {"calls": 1, "tokens": 1000, "repeated": 0, "cost": round((900 * 4 + 100 * 20) / 1e6, 4), "partial": False}
    await provider.chat_completion("some-new-model", [])
    assert meter.summary()["today"]["partial"] is True


@pytest.mark.asyncio
async def test_streams_are_counted_too(meter):
    provider = MeteredProvider(FakeProvider(), meter, "openai")
    stream = await provider.chat_completion("gpt-6-sol", [{"role": "user", "content": "x" * 400}], stream=True)
    assert "".join([part async for part in stream]) == "hello there"
    assert meter.tokens_today() == 102


@pytest.mark.asyncio
async def test_the_daily_limit_stops_and_its_own_time_never_takes_all_of_it(meter):
    meter.settings.update({"dailyTokens": 4000})
    provider = MeteredProvider(FakeProvider(), meter, "anthropic")
    with spending_on("own"):
        await provider.chat_completion("claude-opus-5-6", [])
        await provider.chat_completion("claude-opus-5-6", [])
        with pytest.raises(DailyLimitReached):
            await provider.chat_completion("claude-opus-5-6", [])
    await provider.chat_completion("claude-opus-5-6", [])
    await provider.chat_completion("claude-opus-5-6", [])
    with pytest.raises(DailyLimitReached) as stopped:
        await provider.chat_completion("claude-opus-5-6", [])
    assert "4,000 tokens" in explain(stopped.value)
    meter.settings.update({"dailyTokens": 0})
    await provider.chat_completion("claude-opus-5-6", [])


@pytest.mark.asyncio
async def test_inner_thoughts_use_the_small_model_and_fall_back(meter):
    inner = FakeProvider()
    provider = MeteredProvider(inner, meter, "anthropic")
    with spending_on("thoughts"):
        await provider.chat_completion("claude-opus-5-6", [])
    await provider.chat_completion("claude-opus-5-6", [])
    assert inner.asked == ["claude-haiku-5-5", "claude-opus-5-6"]

    inner = FakeProvider(missing=["claude-haiku-5-5"])
    provider = MeteredProvider(inner, meter, "anthropic")
    with spending_on("thoughts"):
        await provider.chat_completion("claude-opus-5-6", [])
        await provider.chat_completion("claude-opus-5-6", [])
    assert inner.asked == ["claude-haiku-5-5", "claude-opus-5-6", "claude-opus-5-6"]


def test_prices_match_dated_and_routed_names():
    assert price_of("anthropic/claude-haiku-5-5") == price_of("claude-haiku-5-5-20261007") == (0.10, 0.50)
    assert price_of("gpt-6-solar") is None and price_of("llama") is None


@pytest.mark.parametrize(
    ("status", "said", "expected"),
    [
        (401, "bad key", "does not accept that API key"),
        (400, "Your credit balance is too low", "has no credit left"),
        (429, "You exceeded your current quota", "has no credit left"),
        (429, "slow down", "too many requests"),
        (404, "", "no model called claude-x"),
        (529, "overloaded", "having trouble"),
    ],
)
def test_provider_errors_in_plain_words(status, said, expected):
    text = explain(_http_error(status, said), "anthropic", "claude-x")
    assert expected in text and "Anthropic" in text


def _daemon(monkeypatch, tmp_path, *, hosted, mode=None):
    monkeypatch.delenv("RAILWAY_ENVIRONMENT", raising=False)
    settings = AgentSettings("Rook", path=tmp_path / "s.json")
    if mode:
        settings.update({"backgroundThoughts": mode})
    daemon = object.__new__(PresenceDaemon)
    daemon.entity = SimpleNamespace(settings=settings, hosted_brain=hosted, _last_user_message_at=time.time() - 5)
    daemon._started_at = time.time()
    return daemon


def test_a_paid_model_is_left_alone_until_someone_talks(monkeypatch, tmp_path):
    daemon = _daemon(monkeypatch, tmp_path, hosted=True)
    assert daemon._may_think() is False
    daemon.entity._last_user_message_at = time.time() + 1
    assert daemon._may_think() is True
    daemon._started_at -= 7200
    daemon.entity._last_user_message_at = time.time() - 3600
    assert daemon._may_think() is False


def test_thoughts_can_be_always_or_off(monkeypatch, tmp_path):
    assert _daemon(monkeypatch, tmp_path, hosted=False)._may_think() is True
    assert _daemon(monkeypatch, tmp_path, hosted=True, mode="always")._may_think() is True
    assert _daemon(monkeypatch, tmp_path, hosted=False, mode="off")._may_think() is False


def test_settings_reject_nonsense(tmp_path):
    settings = AgentSettings("Rook", path=tmp_path / "s.json")
    for bad in ({"approval": "yolo"}, {"dailyTokens": "many"}, {"dailyTokens": -1}, {"backgroundThoughts": 1}):
        with pytest.raises(ValueError):
            settings.update(bad)


def test_what_the_provider_still_had_costs_a_tenth(meter):
    meter.add("claude-opus-5-6", 10_000, 0, repeated=8_000, stored=2_000)
    today = meter.summary()["today"]
    assert (today["tokens"], today["repeated"]) == (10_000, 8_000)
    assert today["cost"] == round((2_000 * 1.25 + 8_000 * 0.1) * 4 / 1e6, 4)
    assert meter.tokens_today() == 10_000  # the daily limit still counts every token


@pytest.mark.parametrize("details", [None, {}, {"cached_tokens": 0}, {"cached_tokens": None}])
def test_providers_that_say_nothing_about_a_cache(details):
    assert _cache_usage(details) == {}


def test_the_context_is_chosen_for_each_kind_of_brain(tmp_path):
    settings = AgentSettings("Rook", path=tmp_path / "settings.json")
    settings.update({"contextTokens": {"api": 400_000}})
    settings.update({"contextTokens": {"local": 16_384}})
    assert AgentSettings("Rook", path=tmp_path / "settings.json").context_tokens == {"api": 400_000, "local": 16_384}
    settings.update({"contextTokens": {"api": 0}})
    assert settings.context_tokens == {"local": 16_384}
    for bad in ({"cloud": 1}, {"api": 12}, {"api": "lots"}, {"api": True}, 5):
        with pytest.raises(ValueError):
            settings.update({"contextTokens": bad})


@pytest.mark.parametrize(("listed", "size"), [
    ({"max_input_tokens": 1_000_000}, 1_000_000), ({"context_length": 262_144}, 262_144), ({"context_length": None}, 0), ({}, 0),
])
def test_providers_say_how_much_a_model_takes(listed, size):
    assert _window(listed) == size
