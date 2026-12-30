from __future__ import annotations

import pytest

from specter.models import Input
from specter.bridge.spatial_tools import register_world_spatial_tools
from specter.presence.tools.registry import ToolRegistry
from specter.presence.tools.runtime import ToolRuntimeContext, reset_tool_runtime, set_tool_runtime
from specter.utils.ollama_client import ToolCallSpec


def _registry() -> ToolRegistry:
    registry = ToolRegistry()
    register_world_spatial_tools(registry)
    return registry


def test_spatial_surface_and_motion_tools_are_registered() -> None:
    registry = _registry()
    names = {name for name, _ in registry.list_tools()}
    assert {
        "world_inspect_surface",
        "world_move_to",
        "world_speak",
        "world_show_panel",
        "world_terminal",
        "world_play_youtube",
        "world_spawn_object",
        "world_spawn_toy",
        "world_spawn_text",
        "world_remove_object",
        "world_clear_objects",
        "world_draw_annotation",
        "world_set_environment",
        "world_request_capture",
        "world_generate_motion",
    } <= names
    gesture = registry.tool_discovery_detail("world_gesture")
    assert gesture is not None
    assert "greet" in gesture["parameters"]["properties"]["gesture"]["enum"]


@pytest.mark.asyncio
async def test_surface_inspection_reports_live_api_contract() -> None:
    state = {}
    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input(
                text="what can you do here?",
                person_id="person",
                person_name="Person",
                channel="world-session",
                platform="world",
                metadata={"world_context": "surface mode: desktop"},
            ),
            state=state,
        )
    )
    try:
        result = await _registry().execute(
            ToolCallSpec(name="world_inspect_surface", arguments={})
        )
    finally:
        reset_tool_runtime(token)

    assert '"surface": "world"' in result
    assert "world_show_panel" in result
    assert "surface mode: desktop" in result


@pytest.mark.asyncio
async def test_surface_tools_queue_protocol_actions() -> None:
    state = {}
    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input(
                text="show it",
                person_id="person",
                person_name="Person",
                channel="world-session",
                platform="world",
            ),
            state=state,
        )
    )
    try:
        registry = _registry()
        await registry.execute(
            ToolCallSpec(
                name="world_show_panel",
                arguments={"panel_id": "notes", "content": "Spatial notes"},
            )
        )
        await registry.execute(
            ToolCallSpec(
                name="world_generate_motion",
                arguments={
                    "prompt": "take a careful step forward",
                    "duration_seconds": 2,
                    "root_target": "forward",
                },
            )
        )
    finally:
        reset_tool_runtime(token)

    actions = state["_world_spatial_actions"]
    assert actions[0]["type"] == "action:show_panel"
    assert actions[0]["panel"]["id"] == "notes"
    assert "position" not in actions[0]["panel"]
    assert actions[1]["type"] == "action:generate_motion"
    assert actions[1]["constraints"] == {"rootTarget": "forward"}
    assert actions[1]["requestId"]


@pytest.mark.asyncio
async def test_shape_and_toy_tools_emit_real_physics_objects() -> None:
    state = {}
    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input(
                text="put a ball on my left and a sphere on my right",
                person_id="person",
                person_name="Person",
                channel="world-session",
                platform="world",
            ),
            state=state,
        )
    )
    try:
        registry = _registry()
        await registry.execute(
            ToolCallSpec(
                name="world_spawn_toy",
                arguments={
                    "object_id": "left-ball",
                    "toy_type": "bouncy_ball",
                    "position": "left",
                    "impulse": {"x": 0, "y": 1.5, "z": 0},
                },
            )
        )
        await registry.execute(
            ToolCallSpec(
                name="world_spawn_object",
                arguments={
                    "object_id": "right-sphere",
                    "shape": "sphere",
                    "position": "right",
                    "physics": True,
                },
            )
        )
    finally:
        reset_tool_runtime(token)

    toy, primitive = state["_world_spatial_actions"]
    assert toy["type"] == "action:spawn_toy"
    assert toy["toyType"] == "bouncy_ball"
    assert toy["position"] == "left"
    assert toy["impulse"] == {"x": 0.0, "y": 1.5, "z": 0.0}
    assert primitive["type"] == "action:spawn_object"
    assert primitive["shape"] == "sphere"
    assert primitive["position"] == "right"
    assert primitive["physics"] is True


def test_shape_tool_descriptions_disambiguate_geometry_from_text() -> None:
    tools = {
        row["name"]: row for row in _registry().tool_discovery_summaries()
    }
    assert "physical object" in tools["world_spawn_text"]["description"]
    assert "spawn a real 3D geometric primitive" in tools["world_spawn_object"]["description"]
    assert "balls" in tools["world_spawn_toy"]["description"]


@pytest.mark.asyncio
async def test_youtube_tool_routes_watch_url_to_dedicated_player() -> None:
    state = {}
    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input(
                text="play it",
                person_id="person",
                person_name="Person",
                channel="world-session",
                platform="world",
            ),
            state=state,
        )
    )
    try:
        result = await _registry().execute(
            ToolCallSpec(
                name="world_play_youtube",
                arguments={
                    "video": "https://music.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
                    "title": "Test track",
                    "volume": 65,
                },
            )
        )
    finally:
        reset_tool_runtime(token)

    action = state["_world_spatial_actions"][0]
    assert action["type"] == "action:play_youtube"
    assert action["videoId"] == "dQw4w9WgXcQ"
    assert action["title"] == "Test track"
    assert action["volume"] == 65
    assert action["startAt"] == 0
    assert action["sessionId"] == "world-session"
    assert "queued" in result


@pytest.mark.asyncio
async def test_surface_tools_stream_when_platform_accepts_live_actions() -> None:
    delivered = []
    state = {}

    class LivePlatform:
        async def send_spatial_action(self, action):
            delivered.append(action)
            return True

    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input(
                text="wave",
                person_id="person",
                person_name="Person",
                channel="world-session",
                platform="world",
            ),
            platform=LivePlatform(),
            state=state,
        )
    )
    try:
        await _registry().execute(
            ToolCallSpec(name="world_gesture", arguments={"gesture": "wave"})
        )
    finally:
        reset_tool_runtime(token)

    assert delivered[0]["type"] == "action:gesture"
    assert delivered[0]["gesture"] == "wave"
    assert "_world_spatial_actions" not in state


@pytest.mark.asyncio
async def test_spatial_tools_do_not_emit_on_other_surfaces() -> None:
    state = {}
    token = set_tool_runtime(
        ToolRuntimeContext(
            entity=object(),
            inp=Input("hello", "person", "Person", platform="telegram"),
            state=state,
        )
    )
    try:
        result = await _registry().execute(
            ToolCallSpec(name="world_set_environment", arguments={"preset": "space"})
        )
    finally:
        reset_tool_runtime(token)

    assert "only applies" in result
    assert "_world_spatial_actions" not in state


def _world_runtime(platform: object, state: dict | None = None) -> ToolRuntimeContext:
    return ToolRuntimeContext(
        entity=object(),
        inp=Input(text="", person_id="p", person_name="P", channel="world-session", platform="world"),
        platform=platform,  # type: ignore[arg-type]
        state=state if state is not None else {},
    )


@pytest.mark.asyncio
async def test_errand_waits_for_the_scene_and_shows_what_it_saw() -> None:
    from specter.bridge.spatial_tools import resolve_action_result
    from specter.cognition import pictures

    sent: list[dict] = []

    class Surface:
        async def send_spatial_action(self, action: dict) -> bool:
            sent.append(action)
            assert resolve_action_result({
                "requestId": action["requestId"], "ok": True, "detail": "standing at the bar counter",
                "sight": {"inView": [{"name": "coffee machine"}]}, "image": "data:image/jpeg;base64,AAAA",
            })
            return True

    pictures.begin_turn()
    token = set_tool_runtime(_world_runtime(Surface()))
    try:
        out = await _registry().execute(ToolCallSpec(name="world_go_to", arguments={"target": "bar counter"}))
    finally:
        reset_tool_runtime(token)
    assert sent[0]["type"] == "action:walk_to" and sent[0]["target"] == "bar counter"
    assert "standing at the bar counter" in out and "coffee machine" in out
    assert "AAAA" not in out
    shown = pictures.with_pictures("next")
    assert isinstance(shown, list) and shown[-1]["image_url"]["url"].endswith("AAAA")
    assert pictures.with_pictures("next") == "next"


@pytest.mark.asyncio
async def test_errand_gives_up_quietly_when_nobody_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    from specter.bridge import spatial_tools

    class Silent:
        async def send_spatial_action(self, action: dict) -> bool:
            return True

    token = set_tool_runtime(_world_runtime(Silent()))
    try:
        out = await spatial_tools._errand({"type": "action:stand"}, timeout=0.05)
    finally:
        reset_tool_runtime(token)
    assert "no answer" in out and not spatial_tools._WAITING


def test_pictures_are_dropped_for_models_that_cannot_see() -> None:
    from specter.cognition import pictures

    messages = [{"role": "user", "content": [
        {"type": "text", "text": "hello"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA"}},
    ]}]
    assert pictures.has_pictures(messages)
    plain = pictures.without_pictures(messages)
    assert not pictures.has_pictures(plain) and plain[0]["content"].startswith("hello")
    assert pictures.refused_pictures(RuntimeError("400: this model does not support image input"))
    assert not pictures.refused_pictures(RuntimeError("429: rate limited"))
