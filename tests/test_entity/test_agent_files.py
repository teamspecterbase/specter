"""The agent editor's files: what is refused, what is kept, and what takes effect at once."""

import json
from pathlib import Path

import pytest
import yaml
from aiohttp.test_utils import TestClient, TestServer

from specter.agent_files import AgentFiles, FileProblem, check_character, parse_character
from specter.bridge import bridge_server
from specter.config import brain_kind, cognition_from_dict, load_entity_config, load_harness_config
from specter.entity import CHARACTER_BASE_KEY, Entity, settle_list, settle_mapping


@pytest.fixture
def home(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    for key in ("SPECTER_INFERENCE_PROVIDER", "SPECTER_INFERENCE_MODEL", "SPECTER_BRIDGE_TOKEN"):
        monkeypatch.delenv(key, raising=False)
    return tmp_path


def make():
    entity = Entity(load_entity_config("rook"))
    return entity, AgentFiles(entity)


def edited(text, change):
    data = yaml.safe_load(text)
    change(data)
    return yaml.safe_dump(data, sort_keys=False, allow_unicode=True)


async def save(files, change, file="character"):
    now = files.read(file)
    return await files.write(file, edited(now["text"], change), now["version"])


@pytest.mark.asyncio
async def test_a_saved_character_is_in_effect_at_once_and_after_a_restart(home):
    entity, files = make()
    shipped = Path(entity.config.source_path).read_text(encoding="utf-8")
    autonomy = entity.config.harness.autonomy

    def change(d):
        d["personality"]["core_traits"]["warmth"] = 0.9
        d["personality"]["voice"]["quirks"] = ["counts in primes"]
        d["values"] = ["a new value"]
        d["autonomy"]["base_wake_interval_min"] = 30
        del d["autonomy"]["min_cycle_gap_seconds"]
        d["cognition"]["temperature"] = 0.2

    result = await save(files, change)
    assert result["edited"] and result["restart"] == [] and result["later"] is False
    assert entity.config.personality.core_traits["warmth"] == 0.9
    assert entity.config.personality.voice["quirks"] == ["counts in primes"]
    assert entity.config.raw["values"] == ["a new value"]
    assert entity.config.cognition.temperature == 0.2
    assert entity.config.harness.autonomy is autonomy and autonomy.base_wake_interval_min == 30
    assert autonomy.min_cycle_gap_seconds == load_harness_config().autonomy.min_cycle_gap_seconds
    assert Path(entity.config.source_path).read_text(encoding="utf-8") == shipped  # updates stay clean

    again = load_entity_config("rook")
    assert again.personality.core_traits["warmth"] == 0.9
    assert again.source_path == entity.config.source_path


@pytest.mark.asyncio
async def test_growth_survives_edits_except_where_they_touch_it(home):
    entity, files = make()
    await entity.editor_state()
    async with entity.store.session() as conn:
        traits = {**entity.config.personality.core_traits, "warmth": 0.4, "humor": 0.7}
        await entity._save_state(conn, "core_traits", traits)
        await entity._save_state(conn, "curiosity_topics", [*entity.config.drives.curiosity_topics, "tides"])
        await conn.commit()

    def change(d):
        d["personality"]["core_traits"]["humor"] = 0.1
        d["drives"]["curiosity_topics"] = d["drives"]["curiosity_topics"][1:] + ["moss"]

    first = yaml.safe_load(files.read("character")["text"])["drives"]["curiosity_topics"][0]
    await save(files, change)
    live = entity.config
    assert live.personality.core_traits["warmth"] == 0.4  # grew on its own, not edited
    assert live.personality.core_traits["humor"] == 0.1  # edited, so the edit counts
    assert "tides" in live.drives.curiosity_topics and "moss" in live.drives.curiosity_topics
    assert first not in live.drives.curiosity_topics

    # The same after a restart.
    other = Entity(load_entity_config("rook"))
    state = await other.editor_state()
    assert state["traits"]["warmth"] == 0.4 and state["traits"]["humor"] == 0.1

    await other.forget_growth()
    assert other.config.personality.core_traits["warmth"] == 0.34
    assert "tides" not in other.config.drives.curiosity_topics


def test_settling():
    assert settle_mapping({"a": 1, "b": 2}, {"a": 5, "b": 6, "c": 7}, {"a": 1, "b": 3}) == {"a": 5, "b": 2, "c": 7}
    assert settle_mapping({"a": 1}, {"a": 5, "gone": 1}, {"a": 1, "gone": 1}) == {"a": 5}
    assert settle_mapping({"a": 1}, None, {}) == {"a": 1}
    assert settle_list(["x", "new"], ["x", "own", "cut"], ["x", "cut"]) == ["x", "own", "new"]
    assert settle_list(["x"], None, []) == ["x"]


@pytest.mark.parametrize(("change", "at"), [
    (lambda d: d.update(name="Someone"), ["name"]),
    (lambda d: d["personality"]["core_traits"].update(warmth=3), ["personality", "core_traits", "warmth"]),
    (lambda d: d["personality"]["core_traits"].update(warmth="high"), ["personality", "core_traits", "warmth"]),
    (lambda d: d.update(values="one"), ["values"]),
    (lambda d: d["values"].append({"a": "b"}), ["values", 4]),
    (lambda d: d["autonomy"].update(base_wake_interval_min=900), ["autonomy", "base_wake_interval_min"]),
    (lambda d: d["cognition"].update(by_brain={"cloud": {}}), ["cognition", "by_brain", "cloud"]),
    (lambda d: d["cognition"].update(by_brain={"api": {"temperature": 9}}), ["cognition", "by_brain", "api", "temperature"]),
])
@pytest.mark.asyncio
async def test_a_bad_file_is_refused_with_the_place_and_changes_nothing(home, change, at):
    _, files = make()
    before = files.read("character")
    with pytest.raises(FileProblem) as caught:
        await files.write("character", edited(before["text"], change), before["version"])
    assert caught.value.at == at
    assert files.read("character") == before


def test_yaml_mistakes_name_their_line():
    with pytest.raises(FileProblem) as caught:
        parse_character('name: "Rook"\nvalues:\n  - "open\n')
    assert caught.value.line
    with pytest.raises(FileProblem) as caught:
        parse_character("name: Rook\ndrives: {}\nname: Other\n")
    assert caught.value.line == 3 and "twice" in str(caught.value)


def test_a_misspelled_section_is_pointed_out():
    assert "personality" in check_character({"name": "Rook", "personalty": {}}, name="Rook")[0]


@pytest.mark.asyncio
async def test_versions_conflicts_and_going_back(home):
    entity, files = make()
    original = files.read("character")
    await save(files, lambda d: d.update(values=["one"]))
    await save(files, lambda d: d.update(values=["two"]))
    with pytest.raises(FileProblem) as caught:
        await files.write("character", original["text"], original["version"])
    assert caught.value.code == "conflict"
    versions = files.history("character")
    assert [yaml.safe_load(files.past("character", v["id"])["text"])["values"][0] for v in versions][0] == "one"
    assert files.past("character", versions[-1]["id"])["text"] == original["text"]
    with pytest.raises(FileProblem):
        files.past("character", "../../memory")

    back = await files.reset("character")
    assert back["text"] == original["text"] and back["edited"] is False
    assert entity.config.raw["values"][0] == "autonomy and meaningful consent"
    assert len(files.history("character")) == 3  # the reset can be undone too

    await save(files, lambda d: d.update(values=["three"]))
    now = files.read("character")
    same = await files.write("character", original["text"], now["version"])
    assert same["edited"] is False and files.read("character")["edited"] is False


@pytest.mark.asyncio
async def test_what_needs_a_restart_is_said_until_it_is_undone(home):
    _, files = make()
    assert (await save(files, lambda d: d["automations"].update(enabled=True)))["restart"] == ["automations"]
    assert (await save(files, lambda d: d.update(values=["x"])))["restart"] == ["automations"]
    assert (await save(files, lambda d: d["automations"].update(enabled=False)))["restart"] == []
    assert (await save(files, lambda d: d["presence"].update(tool_activity=False)))["restart"] == []


@pytest.mark.asyncio
async def test_an_edit_waits_for_a_turn_that_is_running(home, monkeypatch):
    entity, files = make()
    real_wait = __import__("asyncio").wait

    async def quick(tasks, timeout=None):
        return await real_wait(tasks, timeout=0.05)

    monkeypatch.setattr("specter.entity.asyncio.wait", quick)
    async with entity._turn_lock:
        result = await save(files, lambda d: d.update(values=["later"]))
        assert result["later"] is True and entity.config.raw["values"] != ["later"]
        pending = set(entity._edits)
    await real_wait(pending)
    assert entity.config.raw["values"] == ["later"]


def test_each_kind_of_brain_can_think_its_own_way(home):
    harness = load_harness_config()
    cog = {"temperature": 0.7, "by_brain": {"api": {"max_context_tokens": 90000}, "local": {"temperature": 0.3}, "private": {"use_api_tools": False}}}
    seen = {}
    for provider in ("local", "remote_gateway", "anthropic", "custom"):
        harness.inference.provider = provider
        c = cognition_from_dict(cog, harness)
        seen[provider] = (brain_kind(harness), c.temperature, c.use_api_tools, c.max_context_tokens == 90000)
    assert seen == {
        "local": ("local", 0.3, True, False), "remote_gateway": ("private", 0.7, False, False),
        "anthropic": ("api", 0.7, True, True), "custom": ("api", 0.7, True, True),
    }


@pytest.mark.asyncio
async def test_a_chosen_brain_keeps_its_model_when_the_character_changes(home):
    entity, files = make()
    entity._brain_chosen = True
    entity.config.harness.inference.provider = "anthropic"
    entity._rethink("claude-x")
    await save(files, lambda d: d["cognition"].update(deliberate_model="other", by_brain={"api": {"thinking_mode": True}}))
    assert entity.config.cognition.deliberate_model == "claude-x"
    assert entity.config.cognition.thinking_mode is True
    state = await entity.editor_state()
    assert (state["brain"], state["model"], state["takesTemperature"]) == ("api", "claude-x", False)


@pytest.mark.asyncio
async def test_switching_brains_switches_how_it_thinks(home, monkeypatch):
    class Provider:
        async def list_models(self):
            return ["some-model"]

        async def close(self):
            pass

    monkeypatch.setattr("specter.entity.build_inference_provider", lambda *_a, **_k: Provider())
    entity, files = make()
    await save(files, lambda d: d["cognition"].update(by_brain={"api": {"temperature": 0.1, "max_context_tokens": 99000}}))
    cognition = entity.config.cognition
    assert cognition.temperature == 0.78
    await entity.configure_inference({
        "mode": "frontier", "provider": "custom", "model": "some-model", "apiKey": "k",
        "baseUrl": "https://example.invalid/v1", "embeddingMode": "none",
    })
    assert entity.config.cognition is cognition  # what holds on to it sees the change
    assert (cognition.temperature, cognition.max_context_tokens) == (0.1, 99000)
    assert (cognition.deliberate_model, cognition.reflex_model) == ("some-model", "some-model")


@pytest.mark.asyncio
async def test_other_files(home):
    entity, files = make()
    people = Path(entity.config.relationships_dir()).expanduser()
    people.mkdir(parents=True, exist_ok=True)
    (people / "mara.md").write_text("likes rain", encoding="utf-8")
    skills = Path(entity.config.skills_dir()).expanduser()
    skills.mkdir(parents=True, exist_ok=True)
    (skills / "tea.md").write_text("boil", encoding="utf-8")
    listed = {f["id"]: f for f in files.list()}
    assert listed["people/mara.md"]["editable"] is False and listed["skills/tea.md"]["editable"] is True
    with pytest.raises(FileProblem):
        await files.write("people/mara.md", "x", files.read("people/mara.md")["version"])
    for outside in ("skills/../memory.db", "../x", "settings"):
        with pytest.raises(FileProblem):
            files.read(outside)
    now = files.read("skills/tea.md")
    await files.write("skills/tea.md", "boil\r\nsteep\n", now["version"])
    assert files.read("skills/tea.md")["text"] == "boil\nsteep\n"


@pytest.mark.asyncio
async def test_an_unreadable_edit_falls_back_to_the_original(home):
    entity, files = make()
    await save(files, lambda d: d.update(values=["mine"]))
    path = home / ".specter/entities/Rook/character.yaml"
    path.write_text("name: [", encoding="utf-8")
    assert load_entity_config("rook").raw["values"][0] == "autonomy and meaningful consent"


@pytest.mark.asyncio
async def test_over_the_bridge(home):
    entity, _ = make()
    async with TestClient(TestServer(await bridge_server.create_bridge_app(entity))) as client:
        ws = await client.ws_connect("/")

        async def ask(**ask):
            await ws.send_json({"type": "agent.files", "id": "1", "ask": ask})
            while True:
                reply = await ws.receive_json()
                if reply["type"] == "agent.files":
                    return reply

        listed = await ask(op="list")
        assert listed["ok"] and listed["result"]["state"]["brain"] == "local"
        now = (await ask(op="read", file="character"))["result"]
        bad = await ask(op="write", file="character", text="name: [", version=now["version"])
        assert bad["ok"] is False and bad["line"] and bad["code"] == "invalid"
        good = await ask(op="write", file="character", text=now["text"] + "\n", version=now["version"])
        assert good["ok"] and good["result"]["edited"]
        assert (await ask(op="nonsense"))["ok"] is False
    async with entity.store.session() as conn:
        row = await (await conn.execute("SELECT value FROM entity_state WHERE key=?", (CHARACTER_BASE_KEY,))).fetchone()
    assert json.loads(row[0])["core_traits"]["warmth"] == 0.34
