"""Validation and readiness checks for hosted inference providers."""

from __future__ import annotations

import asyncio
from urllib.parse import urlsplit

import click

from specter.config import load_harness_config
from specter.inference import build_inference_provider


def validate_secret(value: str) -> str:
    secret = (value or "").strip()
    if not secret:
        raise click.ClickException("The hosted provider requires an API key.")
    if any(char in secret for char in "\r\n\0"):
        raise click.ClickException("The API key contains an invalid control character.")
    return secret


def validate_api_base_url(value: str, *, required: bool) -> str:
    raw = (value or "").strip().rstrip("/")
    if not raw:
        if required:
            raise click.ClickException("A custom OpenAI-compatible API base URL is required.")
        return ""
    try:
        parsed = urlsplit(raw)
    except ValueError as exc:
        raise click.ClickException("The hosted API base URL is invalid.") from exc
    loopback = (parsed.hostname or "").lower() in {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme != "https" and not (parsed.scheme == "http" and loopback):
        raise click.ClickException(
            "Hosted API endpoints must use HTTPS; HTTP is allowed only on loopback."
        )
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise click.ClickException(
            "The API base URL cannot contain credentials, a query, or a fragment."
        )
    if not parsed.hostname:
        raise click.ClickException("The hosted API base URL must include a hostname.")
    return raw


async def probe_provider(
    *, provider_name: str, model: str, embedding_model: str, base_url: str, api_key: str
) -> tuple[bool, int]:
    harness = load_harness_config()
    harness.inference.provider = provider_name
    harness.inference.base_url = base_url
    harness.inference.pass_num_ctx = False
    provider = build_inference_provider(harness, bearer_token=api_key)
    try:
        catalog = await asyncio.wait_for(provider.list_models(), timeout=30.0)
        if not embedding_model:
            return model in set(catalog), 0
        vector = await asyncio.wait_for(
            provider.embed(embedding_model, "specter memory readiness probe"), timeout=30.0
        )
        if not vector:
            raise click.ClickException(
                f"The provider returned no embedding for {embedding_model!r}."
            )
        expected = int(harness.memory.embedding_dimensions)
        if len(vector) != expected:
            raise click.ClickException(
                f"The embedding model returned {len(vector)} dimensions; Specter requires {expected}."
            )
        return model in set(catalog), len(vector)
    except click.ClickException:
        raise
    except Exception as exc:
        status = getattr(exc, "status", None)
        if status in (401, 403):
            raise click.ClickException("The hosted provider rejected the API key.") from None
        raise click.ClickException(
            f"Hosted inference readiness check failed: {str(exc)[:240]}"
        ) from None
    finally:
        await provider.close()
