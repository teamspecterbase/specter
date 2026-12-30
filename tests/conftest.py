import pytest


@pytest.fixture(autouse=True)
def isolate_external_runtime(monkeypatch):
    """Keep a developer's local deployment credentials out of offline tests."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("SPECTER_BASE", "0")  # no test talks to the real services


@pytest.fixture
def anyio_backend():
    return "asyncio"
