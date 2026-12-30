"""Say what is wrong with the model connection, in words that help fix it."""

from __future__ import annotations

import asyncio

import aiohttp

from specter.inference.usage import DailyLimitReached

_NAMES = {
    "openai": "OpenAI", "anthropic": "Anthropic", "gemini": "Google Gemini",
    "openrouter": "OpenRouter", "xai": "xAI", "groq": "Groq", "together": "Together",
    "fireworks": "Fireworks", "mistral": "Mistral", "deepseek": "DeepSeek", "venice": "Venice",
    "local": "Ollama", "remote_gateway": "the private gateway", "custom": "the model server",
}


def provider_label(provider: str) -> str:
    return _NAMES.get((provider or "").strip().lower(), "the model provider")


def explain(error: BaseException, provider: str = "", model: str = "") -> str:
    """One or two plain sentences, or "" when this is not a problem with the model connection."""
    if isinstance(error, DailyLimitReached):
        return str(error)
    provider = provider or str(getattr(error, "provider", "") or "")
    model = model or str(getattr(error, "model", "") or "")
    who = provider_label(provider)
    text = _describe(error, provider, model, who)
    return text[:1].upper() + text[1:]


def _describe(error: BaseException, provider: str, model: str, who: str) -> str:
    if isinstance(error, aiohttp.ClientResponseError):
        said = str(error.message or "").lower()
        if error.status == 402 or any(
            words in said for words in ("insufficient_quota", "credit balance", "exceeded your current quota",
                                        "insufficient balance", "insufficient credit")
        ):
            return f"The key works, but the account at {who} has no credit left. Add some there and try again."
        if error.status == 401 or "api key not valid" in said or "invalid api key" in said:
            return f"{who} does not accept that API key. Check that all of it was copied, or make a new one."
        if error.status == 403:
            return f"That key is not allowed to use {model or 'this model'} at {who}."
        if error.status == 404 or "model_not_found" in said:
            return f"{who} has no model called {model or 'that'} for this account. Choose another one."
        if error.status == 429:
            return f"{who} is getting too many requests from this account. Wait a minute and try again."
        if error.status >= 500:
            return f"{who} is having trouble right now. Try again in a little while."
        return f"{who} turned the request down (error {error.status}): {str(error.message or '')[:200]}"
    if isinstance(error, (aiohttp.ClientConnectionError, ConnectionError)):
        if provider == "local":
            return "Ollama is not running. Start it, or choose an online model in Settings."
        return f"Could not reach {who}. Check your internet connection."
    if isinstance(error, (asyncio.TimeoutError, TimeoutError)):
        return f"{who} took too long to answer. Try again."
    return ""
