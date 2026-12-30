from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

import specter.entity as entity_module
from specter.config import EntityCognition, HarnessConfig, InferenceSettings
from specter.entity import Entity


class StubProvider:
    def __init__(
        self,
        models: list[str],
        embedding_models: set[str] | None = None,
        embedding_dimensions: int = 2,
    ) -> None:
        self.models = models
        self.embedding_models = (
            {"nomic-embed-text"} if embedding_models is None else embedding_models
        )
        self.closed = False
        self.embed_calls: list[tuple[str, str]] = []
        self.embedding_dimensions = embedding_dimensions

    async def list_models(self) -> list[str]:
        return self.models

    async def close(self) -> None:
        self.closed = True

    async def embed(self, model: str, text: str) -> list[float]:
        self.embed_calls.append((model, text))
        if model not in self.embedding_models or not text:
            return []
        return [1.0, *([0.0] * (self.embedding_dimensions - 1))]


@pytest.mark.asyncio
async def test_runtime_switch_rebinds_every_long_lived_inference_consumer(monkeypatch) -> None:
    config = SimpleNamespace(
        name="test",
        harness=HarnessConfig(inference=InferenceSettings(provider="remote_gateway", base_url="https://private.invalid")),
        cognition=EntityCognition(reflex_model="local-model", deliberate_model="local-model"),
    )
    old = StubProvider(["local-model"])
    replacement = StubProvider(
        ["gpt-6-astra"], {"text-embedding-3-small"}, embedding_dimensions=768
    )
    seen = {}

    def build(harness, *, bearer_token=None):
        seen["provider"] = harness.inference.provider
        seen["token"] = bearer_token
        return replacement

    monkeypatch.setattr(entity_module, "build_inference_provider", build)
    entity = Entity.__new__(Entity)
    entity.config = config
    entity.client = old
    entity._embedding_client = old
    entity._startup_inference = InferenceSettings(provider="remote_gateway", base_url="https://private.invalid")
    entity._startup_reflex_model = "local-model"
    entity._startup_deliberate_model = "local-model"
    entity._startup_embedding_model = "nomic-embed-text"
    entity._turn_lock = asyncio.Lock()
    entity._inference_switch_lock = asyncio.Lock()
    entity.knowledge = SimpleNamespace(client=old)
    entity.procedural = SimpleNamespace(client=old)
    entity.router = SimpleNamespace(client=old)
    entity.deliberate = SimpleNamespace(client=old)

    status = await entity.configure_inference({
        "mode": "frontier",
        "provider": "openai",
        "model": "gpt-6-astra",
        "apiKey": "runtime-secret",
        "embeddingMode": "provider",
        "embeddingModel": "text-embedding-3-small",
    })

    assert status == {
        "mode": "frontier",
        "provider": "openai",
        "model": "gpt-6-astra",
        "verified": True,
        "warning": "",
        "embeddingMode": "provider",
        "embeddingModel": "text-embedding-3-small",
        "embeddingDimensions": 768,
    }
    assert seen == {"provider": "openai", "token": "runtime-secret"}
    assert old.closed is True
    assert entity.client is replacement
    remembered = await entity.client.embed("text-embedding-3-small", "remember")
    assert len(remembered) == 768
    assert remembered[0] == 1.0
    assert replacement.embed_calls[0][0] == "text-embedding-3-small"
    assert all(component.client is entity.client for component in (
        entity.knowledge, entity.procedural, entity.router, entity.deliberate
    ))
    assert config.cognition.deliberate_model == "gpt-6-astra"
    assert config.harness.models.embedding == "text-embedding-3-small"
    assert "runtime-secret" not in repr(config)


@pytest.mark.asyncio
async def test_runtime_switch_can_explicitly_keep_existing_embeddings(monkeypatch) -> None:
    config = SimpleNamespace(
        name="test",
        harness=HarnessConfig(inference=InferenceSettings(provider="local")),
        cognition=EntityCognition(reflex_model="local-model", deliberate_model="local-model"),
    )
    old = StubProvider(["local-model"])
    replacement = StubProvider(["hosted-model"], set())
    monkeypatch.setattr(entity_module, "build_inference_provider", lambda *_args, **_kwargs: replacement)
    entity = Entity.__new__(Entity)
    entity.config = config
    entity.client = old
    entity._embedding_client = old
    entity._startup_inference = InferenceSettings(provider="local")
    entity._startup_reflex_model = "local-model"
    entity._startup_deliberate_model = "local-model"
    entity._startup_embedding_model = "nomic-embed-text"
    entity._turn_lock = asyncio.Lock()
    entity._inference_switch_lock = asyncio.Lock()
    entity.knowledge = SimpleNamespace(client=old)
    entity.procedural = SimpleNamespace(client=old)
    entity.router = SimpleNamespace(client=old)
    entity.deliberate = SimpleNamespace(client=old)

    status = await entity.configure_inference({
        "mode": "frontier",
        "provider": "openai",
        "model": "hosted-model",
        "apiKey": "secret",
        "embeddingMode": "existing",
    })

    assert status["embeddingMode"] == "existing"
    assert status["embeddingDimensions"] is None
    assert entity.client.chat_provider is replacement
    assert entity.client.embedding_provider is old
    assert old.closed is False


@pytest.mark.asyncio
async def test_runtime_switch_rejects_bad_hosted_embeddings_without_mutating_entity(monkeypatch) -> None:
    config = SimpleNamespace(
        name="test",
        harness=HarnessConfig(inference=InferenceSettings(provider="local")),
        cognition=EntityCognition(reflex_model="local-model", deliberate_model="local-model"),
    )
    old = StubProvider(["local-model"])
    replacement = StubProvider(["hosted-model"], set())
    monkeypatch.setattr(entity_module, "build_inference_provider", lambda *_args, **_kwargs: replacement)
    entity = Entity.__new__(Entity)
    entity.config = config
    entity.client = old
    entity._embedding_client = old
    entity._startup_inference = InferenceSettings(provider="local")
    entity._startup_reflex_model = "local-model"
    entity._startup_deliberate_model = "local-model"
    entity._startup_embedding_model = "nomic-embed-text"
    entity._turn_lock = asyncio.Lock()
    entity._inference_switch_lock = asyncio.Lock()
    entity.knowledge = SimpleNamespace(client=old)
    entity.procedural = SimpleNamespace(client=old)
    entity.router = SimpleNamespace(client=old)
    entity.deliberate = SimpleNamespace(client=old)

    with pytest.raises(RuntimeError, match="Hosted memory is not ready"):
        await entity.configure_inference({
            "mode": "frontier",
            "provider": "openai",
            "model": "hosted-model",
            "apiKey": "secret",
            "embeddingMode": "provider",
            "embeddingModel": "missing-embedding-model",
        })

    assert entity.client is old
    assert entity._embedding_client is old
    assert replacement.closed is True
    assert old.closed is False


def _bare_entity(client, *, startup_provider: str = "local", startup_model: str = "gemma4:26b"):
    entity = Entity.__new__(Entity)
    entity.config = SimpleNamespace(
        name="test",
        harness=HarnessConfig(inference=InferenceSettings(provider=startup_provider)),
        cognition=EntityCognition(reflex_model=startup_model, deliberate_model=startup_model),
    )
    entity.client = client
    entity._embedding_client = client
    entity._startup_inference = InferenceSettings(provider=startup_provider)
    entity._startup_reflex_model = startup_model
    entity._startup_deliberate_model = startup_model
    entity._startup_embedding_model = (
        "nomic-embed-text" if startup_provider == "local" else "text-embedding-3-small"
    )
    entity._turn_lock = asyncio.Lock()
    entity._inference_switch_lock = asyncio.Lock()
    for name in ("knowledge", "procedural", "router", "deliberate"):
        setattr(entity, name, SimpleNamespace(client=client))
    return entity


@pytest.mark.asyncio
async def test_claude_brain_uses_a_linked_provider_for_memory_and_frees_the_gpu(monkeypatch) -> None:
    old = StubProvider(["gemma4:26b"])
    claude = StubProvider(["claude-haiku-5-5"], set())
    memory = StubProvider([], {"text-embedding-3-small"}, embedding_dimensions=768)
    built = []

    def build(harness, *, bearer_token=None):
        built.append((harness.inference.provider, bearer_token))
        return claude if harness.inference.provider == "anthropic" else memory

    released_with = {}

    async def unload(base_url, models):
        released_with.update(base_url=base_url, models=set(models))
        return ["gemma4:26b"]

    monkeypatch.setattr(entity_module, "build_inference_provider", build)
    monkeypatch.setattr(entity_module, "unload_local_models", unload)
    entity = _bare_entity(old)
    status = await entity.configure_inference({
        "mode": "frontier",
        "provider": "anthropic",
        "model": "claude-haiku-5-5",
        "apiKey": "claude-key",
        "embeddingMode": "linked",
        "embeddingLink": {
            "provider": "openai", "apiKey": "openai-key", "model": "text-embedding-3-small",
        },
    })
    assert built == [("anthropic", "claude-key"), ("openai", "openai-key")]
    assert entity.client.chat_provider is claude
    assert entity.client.embedding_provider is memory
    assert old.closed is True
    assert status["releasedLocalModels"] == ["gemma4:26b"]
    assert {"gemma4:26b", "nomic-embed-text"} <= released_with["models"]
    assert "claude-key" not in repr(entity.config) and "openai-key" not in repr(status)


@pytest.mark.asyncio
async def test_memory_can_be_switched_off_for_an_api_without_embeddings(monkeypatch) -> None:
    claude = StubProvider(["claude-haiku-5-5"], set())
    monkeypatch.setattr(entity_module, "build_inference_provider", lambda *_a, **_k: claude)
    entity = _bare_entity(StubProvider(["x"]), startup_provider="remote_gateway")
    await entity.configure_inference({
        "mode": "frontier", "provider": "anthropic", "model": "claude-haiku-5-5",
        "apiKey": "k", "embeddingMode": "none",
    })
    assert await entity.client.embed("", "anything") == []
    assert claude.embed_calls == []


@pytest.mark.asyncio
async def test_switching_to_local_after_a_hosted_start_uses_local_model_names(monkeypatch) -> None:
    local = StubProvider(["gemma4:26b"], {"nomic-embed-text"}, embedding_dimensions=768)
    monkeypatch.setattr(entity_module, "build_inference_provider", lambda *_a, **_k: local)
    entity = _bare_entity(
        StubProvider(["gpt-6-luna"]), startup_provider="openai", startup_model="gpt-6-luna"
    )
    status = await entity.configure_inference({"mode": "local"})
    assert status["model"] == "gemma4:26b"
    assert status["embeddingModel"] == "nomic-embed-text"


def test_saved_brain_file_resolves_the_linked_memory_key(tmp_path) -> None:
    import json

    from specter.inference.brain_file import load_brain_file

    path = tmp_path / "brain.json"
    assert load_brain_file(str(path)) is None
    path.write_text(json.dumps({
        "configured": True, "mode": "frontier", "provider": "anthropic",
        "model": "claude-haiku-5-5", "apiKey": "a", "embeddingMode": "linked",
        "embeddingProvider": "openai", "embeddingModel": "text-embedding-3-small",
        "frontierProfiles": {"openai": {"apiKey": "o"}},
    }))
    runtime = load_brain_file(str(path))
    assert runtime["apiKey"] == "a"
    assert runtime["embeddingLink"]["apiKey"] == "o"
    assert runtime["embeddingLink"]["model"] == "text-embedding-3-small"


@pytest.mark.asyncio
async def test_unload_only_touches_the_named_local_models() -> None:
    from aiohttp import web

    from specter.inference.local_runtime import unload_local_models

    calls = []

    async def ps(_request):
        return web.json_response({"models": [
            {"name": "gemma4:26b"}, {"name": "nomic-embed-text:latest"}, {"name": "someone-elses:7b"},
        ]})

    async def generate(request):
        calls.append(await request.json())
        return web.json_response({"done": True, "done_reason": "unload"})

    app = web.Application()
    app.router.add_get("/api/ps", ps)
    app.router.add_post("/api/generate", generate)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    try:
        released = await unload_local_models(
            f"http://127.0.0.1:{port}", ["gemma4:26b", "nomic-embed-text"]
        )
    finally:
        await runner.cleanup()
    assert released == ["gemma4:26b", "nomic-embed-text:latest"]
    assert calls == [
        {"model": "gemma4:26b", "keep_alive": 0},
        {"model": "nomic-embed-text:latest", "keep_alive": 0},
    ]
    assert await unload_local_models("http://127.0.0.1:9", ["gemma4:26b"]) == []
