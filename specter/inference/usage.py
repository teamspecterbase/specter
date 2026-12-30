"""What the agent spends on a paid model API: counted per day, capped, and shown in Settings.

Local models cost nothing per call, so only hosted providers are wrapped.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import structlog

log = structlog.get_logger("specter.inference.usage")

#: "conversation": someone is talking to it, or asked for this.
#: "thoughts": moods and inner noise. Small calls, answered by the provider's cheap model.
#: "own": it woke by itself and is doing something.
purpose: ContextVar[str] = ContextVar("specter_usage_purpose", default="conversation")

KEEP_DAYS = 30
#: Whatever it does by itself may use at most this share of the day, so there is always room to talk.
OWN_SHARE = 0.5

#: Dollars per million tokens (in, out), list prices as of 28 December 2026. For the estimate in
#: Settings only; a model that is not here shows tokens without an amount. Longest match wins.
PRICES: dict[str, tuple[float, float]] = {
    "claude-fable-5-2": (8.0, 40.0),
    "claude-opus-5-6": (4.0, 20.0),
    "claude-opus-5-5": (4.0, 20.0),
    "claude-sonnet-5-6": (2.0, 10.0),
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-haiku-4-5": (1.0, 5.0),
    "gpt-6-astra": (10.0, 50.0),
    "gpt-6.2-astra": (8.0, 40.0),
    "gpt-6.2-sol": (2.0, 10.0),
    "gpt-6.1-sol": (2.0, 10.0),
    "gpt-6-sol": (2.0, 10.0),
    "gpt-6.1-terra": (1.0, 5.0),
    "gpt-6-luna": (0.10, 0.50),
    "gemini-3.7-flash": (1.50, 7.50),  # from 1 January 2027; half that before
}

#: The small model each provider answers inner thoughts with.
THOUGHT_MODELS = {
    "openai": "gpt-6-luna",
    "anthropic": "claude-haiku-5-5",
    "gemini": "gemini-3.7-flash",
}


class DailyLimitReached(RuntimeError):
    """Today's tokens are used up."""


@contextmanager
def spending_on(what: str) -> Iterator[None]:
    token = purpose.set(what)
    try:
        yield
    finally:
        purpose.reset(token)


def price_of(model: str) -> tuple[float, float] | None:
    name = model.rsplit("/", 1)[-1].lower()
    known = [key for key in PRICES if name == key or name.startswith(f"{key}-")]
    return PRICES[max(known, key=len)] if known else None


def _repeat_rate(model: str) -> float:
    """What a token the provider still had from the last call costs, as a share of the normal price."""
    name = model.rsplit("/", 1)[-1].lower()
    return 0.1 if name.startswith(("claude-", "gpt-5.6", "gpt-6")) else 0.5


class UsageMeter:
    def __init__(self, path: Path, settings: Any) -> None:
        self.path = path
        self.settings = settings
        self._days: dict[str, dict[str, dict[str, float]]] = {}
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            days = raw.get("days")
            if isinstance(days, dict):
                self._days = days
        except (OSError, ValueError, AttributeError):
            pass

    @staticmethod
    def _today() -> str:
        return date.today().isoformat()

    def add(
        self, model: str, tokens_in: int, tokens_out: int, cost: float | None = None, *, repeated: int = 0, stored: int = 0
    ) -> None:
        """``repeated`` of the tokens came from the provider's cache; ``stored`` were put there, which costs a quarter more."""
        repeated = max(0, min(repeated, tokens_in))
        if cost is None:
            price = price_of(model)
            fresh = tokens_in - repeated
            paid = fresh + min(max(0, stored), fresh) * 0.25 + repeated * _repeat_rate(model)
            cost = (paid * price[0] + tokens_out * price[1]) / 1e6 if price else None
        row = self._days.setdefault(self._today(), {}).setdefault(
            f"{purpose.get()}|{model}", {"calls": 0, "in": 0, "out": 0, "cost": 0.0, "unpriced": 0}
        )
        row["calls"] += 1
        row["in"] += tokens_in
        row["out"] += tokens_out
        row["repeated"] = row.get("repeated", 0) + repeated
        if cost is None:
            row["unpriced"] += 1
        else:
            row["cost"] += cost
        self.save()

    def save(self) -> None:
        for day in sorted(self._days)[:-KEEP_DAYS]:
            del self._days[day]
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"days": self._days}), encoding="utf-8")
            tmp.replace(self.path)
        except OSError as exc:
            log.debug("usage_not_saved", error=str(exc))

    def tokens_today(self, *, own_only: bool = False) -> int:
        rows = self._days.get(self._today(), {})
        return int(sum(
            row["in"] + row["out"] for key, row in rows.items()
            if not own_only or not key.startswith("conversation|")
        ))

    def check(self) -> None:
        """Raise when this call would go over what the user allows for a day."""
        limit = self.settings.daily_tokens
        if limit <= 0:
            return
        if purpose.get() != "conversation" and self.tokens_today(own_only=True) >= limit * OWN_SHARE:
            raise DailyLimitReached("Its own time for today is used up.")
        if self.tokens_today() >= limit:
            raise DailyLimitReached(
                f"I have used today's {limit:,} tokens, so I am stopping here to keep your bill in "
                "check. You can raise the daily limit in Settings, or we can carry on after midnight."
            )

    def summary(self) -> dict[str, Any]:
        def total(rows: dict[str, dict[str, float]]) -> dict[str, Any]:
            return {
                "calls": int(sum(r["calls"] for r in rows.values())),
                "tokens": int(sum(r["in"] + r["out"] for r in rows.values())),
                "repeated": int(sum(r.get("repeated", 0) for r in rows.values())),
                "cost": round(sum(r["cost"] for r in rows.values()), 4),
                # Some calls went to a model whose price is unknown: the amount is too low.
                "partial": any(r.get("unpriced") for r in rows.values()),
            }

        today = self._days.get(self._today(), {})
        month: dict[str, dict[str, float]] = {}
        since = (date.today() - timedelta(days=KEEP_DAYS - 1)).isoformat()
        for day, rows in self._days.items():
            if day >= since:
                month.update({f"{day}|{key}": row for key, row in rows.items()})
        midnight = datetime.combine(date.today() + timedelta(days=1), datetime.min.time())
        return {
            "today": total(today),
            "own": total({k: r for k, r in today.items() if not k.startswith("conversation|")}),
            "last30Days": total(month),
            "limit": self.settings.daily_tokens,
            "resetsAt": int(midnight.timestamp() * 1000),
        }


class MeteredProvider:
    """A hosted provider whose calls are counted, capped and, for inner thoughts, made cheaper."""

    def __init__(self, inner: Any, meter: UsageMeter, provider_name: str) -> None:
        self._inner = inner
        self._meter = meter
        self._provider_name = provider_name
        self._thought_model = THOUGHT_MODELS.get(provider_name, "")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def chat_completion(self, model: str, messages: list[dict[str, Any]], **options: Any) -> Any:
        self._meter.check()
        if purpose.get() == "thoughts" and self._thought_model and model != self._thought_model:
            try:
                return await self._counted(self._thought_model, messages, options)
            except Exception as exc:
                if getattr(exc, "status", None) not in (400, 403, 404):
                    raise
                # Not every account may use it. Stay on the chosen model from here on.
                log.info("thought_model_unavailable", model=self._thought_model)
                self._thought_model = ""
        return await self._counted(model, messages, options)

    async def _counted(self, model: str, messages: list[dict[str, Any]], options: dict[str, Any]) -> Any:
        try:
            result = await self._inner.chat_completion(model, messages, **options)
        except Exception as exc:
            exc.provider, exc.model = self._provider_name, model  # type: ignore[attr-defined]
            raise
        if options.get("stream"):
            return self._counted_stream(model, messages, result)
        usage = getattr(result, "usage", None) or {}
        tokens_in, tokens_out = usage.get("prompt_tokens"), usage.get("completion_tokens")
        if tokens_in is None:
            tokens_in, tokens_out = _guess(messages), len(getattr(result, "content", "") or "") // 4
        self._meter.add(model, int(tokens_in), int(tokens_out or 0), usage.get("cost"),
                        repeated=int(usage.get("repeated_tokens") or 0), stored=int(usage.get("stored_tokens") or 0))
        return result

    async def _counted_stream(
        self, model: str, messages: list[dict[str, Any]], stream: AsyncIterator[str]
    ) -> AsyncIterator[str]:
        said = 0
        try:
            async for part in stream:
                said += len(part)
                yield part
        finally:
            self._meter.add(model, _guess(messages), said // 4)  # streams report no usage


def _guess(messages: list[dict[str, Any]]) -> int:
    """About four characters a token; a picture is charged like a thousand tokens."""
    size = 0
    for message in messages:
        content = message.get("content")
        if isinstance(content, str):
            size += len(content)
        elif isinstance(content, list):
            size += sum(
                len(str(block.get("text") or "")) if "text" in block else 4000
                for block in content if isinstance(block, dict)
            )
    return size // 4
