"""Backward-compatible imports; prefer ``specter.inference`` for new code."""

from __future__ import annotations

from specter.inference.openai_transport import OpenAICompatibleTransport
from specter.inference.types import ChatCompletionResult, ToolCallSpec

# Historical name — same implementation as the OpenAI-compatible transport.
OllamaClient = OpenAICompatibleTransport

__all__ = ["ChatCompletionResult", "OllamaClient", "ToolCallSpec", "OpenAICompatibleTransport"]
