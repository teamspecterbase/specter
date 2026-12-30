"""Screens in the scene: what may be shown, what asks first, and what a real page does."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

from specter.agent_settings import AgentSettings
from specter.presence.tools.approvals import ApprovalBroker
from specter.screens import hub as hub_module
from specter.screens.browser import find_browser
from specter.screens.hub import ScreenHub, ScreenProblem, Watcher, changed_lines, clean, on_this_network, work_of


@pytest.fixture
def hub(tmp_path, monkeypatch):
    home, folder = tmp_path / "home", tmp_path / "workspace"
    folder.mkdir()
    monkeypatch.setattr(hub_module, "entity_home", lambda _name: home)
    monkeypatch.setattr(hub_module, "workspace_root", lambda _entity: folder.resolve())
    entity = SimpleNamespace(config=SimpleNamespace(name="Rook"), settings=SimpleNamespace(approval="ask"))
    return ScreenHub(entity)


def watching(hub):
    said, shown = [], []

    async def text(data):
        said.append(json.loads(data))

    async def picture(data):
        shown.append(data)

    watcher = Watcher(text, picture)
    hub.watch(watcher)
    return watcher, said, shown


@pytest.mark.parametrize("url", [
    "http://localhost:3000", "http://127.0.0.1", "http://127.1", "http://2130706433", "http://0x7f.0.0.1", "http://[::1]:80",
    "http://192.168.1.4", "http://nas.local", "http://app.localhost:5173", "http://169.254.169.254/latest",
])
def test_this_computer_and_the_home_network_are_recognized(url):
    assert on_this_network(url)


def test_public_addresses_are_not_private():
    assert not on_this_network("https://example.com")
    assert not on_this_network("https://1.1.1.1")


def test_what_someone_typed_becomes_the_right_kind_of_screen(hub):
    (hub.folder / "game").mkdir()
    (hub.folder / "game" / "index.html").write_text("hi")
    (hub.folder / "notes.md").write_text("hi")
    assert hub.sort_out("") == ("work", "work")
    assert hub.sort_out("bg_12") == ("terminal", "bg_12")
    assert hub.sort_out("game/index.html") == ("page", "game/index.html")
    assert hub.sort_out("notes.md") == ("file", "notes.md")
    assert hub.sort_out("example.com/a") == ("page", "https://example.com/a")
    assert hub.sort_out("localhost:5173") == ("page", "http://localhost:5173")


@pytest.mark.parametrize("source", ["file:///etc/passwd", "../secret.txt", "/etc/passwd", "chrome://settings", "javascript:alert(1)", "missing.py"])
def test_nothing_outside_the_agents_folder_can_be_shown(hub, source):
    (hub.folder.parent / "secret.txt").write_text("no")
    with pytest.raises(ScreenProblem):
        hub.sort_out(source)


def test_an_app_on_this_computer_asks_and_a_public_page_does_not(hub):
    assert hub.needs_yes("open_screen", {"source": "https://example.com"}) is None
    assert hub.needs_yes("open_screen", {"source": "work"}) is None
    what, detail = hub.needs_yes("open_screen", {"source": "http://localhost:5173/a?b"})
    assert "this computer" in what and detail == "http://localhost:5173"
    assert hub.needs_yes("read_file", {"path": "x"}) is None


async def test_the_answer_for_one_app_can_be_remembered(tmp_path):
    settings = AgentSettings(tmp_path / "settings.json")
    broker = ApprovalBroker(settings, "Rook")
    asked = []

    async def sink(action):
        if action["type"] == "action:approval_request":
            asked.append(action)
            broker.resolve(action["requestId"], "always")

    await broker.attach(sink)
    wanted = ("show an app from this computer on a screen", "http://localhost:5173")
    for _ in range(2):
        assert await broker.review("open_screen", {}, workspace=tmp_path, platform=None, source="world", wanted=wanted) is None
    assert len(asked) == 1 and asked[0]["canRemember"]


async def test_the_work_screen_puts_itself_up_and_stays_away_when_closed(hub):
    watcher, said, _ = watching(hub)
    hub.working("read_file", {"path": "a.py"}, None, platform="world")
    assert not hub.screens
    hub.working("write_file", {"path": "a.py", "content": "one\n"}, None, platform="world", beside="rook")
    [screen] = hub.screens.values()
    assert (screen.kind, screen.beside, screen.doc["status"], screen.doc["text"]) == ("work", "rook", "writing", "one\n")
    (hub.folder / "a.py").write_text("one\ntwo\n")
    hub.working("apply_patch", {"path": "a.py", "unified_diff": "x"}, '{"ok": true}', platform="world")
    assert screen.doc["status"] == "saved" and screen.doc["changed"] == [1]
    await hub.close(screen.id, by="user")
    hub.working("write_file", {"path": "a.py", "content": "x"}, None, platform="world")
    assert not hub.screens
    assert ScreenHub(hub.entity)._work_unwanted
    await hub.stop()


def test_a_command_and_what_it_printed():
    name, text, lang, status = work_of("run_command", {"command": "npm test"}, json.dumps({"stdout": "\x1b[32mok\x1b[0m\n", "exit_code": 0}), lambda _n: None)
    assert (name, lang, status) == ("npm test", "terminal", "done")
    assert text == "$ npm test\n\nok"
    assert work_of("run_command", {"command": "x"}, json.dumps({"stderr": "bad", "exit_code": 2}), lambda _n: None)[3] == "failed"
    assert clean("10%\r50%\r100%\ndone") == "100%\ndone"
    assert changed_lines("a\nb\nc", "a\nB\nc\nd") == [1, 3]


async def test_screens_come_back_after_a_restart(hub):
    (hub.folder / "notes.md").write_text("hi")
    (hub.folder / "gone.md").write_text("hi")
    screen = await hub.open("notes.md", by="user")
    await hub.open("gone.md", by="user")
    watcher, _, _ = watching(hub)
    place = {"position": [1, 0, 2], "yaw": 0.5, "width": 1.4, "scene": "loft", "desk": True, "mount": True}
    await hub.handle(watcher, {"type": "place", "id": screen.id, "place": place, "auto": True})
    await hub.handle(watcher, {"type": "place", "id": screen.id, "place": {**place, "yaw": 2}, "auto": True})
    (hub.folder / "gone.md").unlink()
    again = ScreenHub(hub.entity)
    assert list(again.screens) == [screen.id]
    assert again.screens[screen.id].place["yaw"] == 0.5
    assert again.screens[screen.id].place["mount"] is True
    assert (await again.open("work")).id not in ("", screen.id)


async def test_a_message_that_makes_no_sense_changes_nothing(hub):
    watcher, said, _ = watching(hub)
    for bad in ({}, {"type": "place", "id": "x"}, {"type": "input", "id": "no", "what": "mousePressed"}, {"type": "watch", "want": {"a": "b"}},
                {"type": "open", "source": "file:///etc/passwd", "ask": 7}):
        await hub.handle(watcher, bad)
    assert not hub.screens
    assert watcher._texts["problem"]["ask"] == 7


async def test_a_slow_window_gets_fewer_pictures_and_never_a_queue(hub):
    watcher, said, shown = watching(hub)
    sending = asyncio.create_task(watcher.run())
    for n in range(20):
        watcher.show("screen-1", str(n).encode())
        await asyncio.sleep(0)
    watcher.tell("files", {"type": "files"})
    await asyncio.sleep(0.01)
    assert len(shown) == 2 and said[-1] == {"type": "files"}
    await hub.handle(watcher, {"type": "seen", "id": "screen-1"})
    await asyncio.sleep(0.01)
    assert len(shown) == 3 and shown[-1].endswith(b"19")
    sending.cancel()


PAGE = """<title>Counter</title><button onclick="n.textContent=++c">Add</button><p id=n>0</p><input placeholder=Name>
<script>var c=0; onkeydown = e => { if (e.key === 'ArrowUp') n.textContent = 'up'; }; console.error('careful')</script>"""


@pytest.mark.skipif(find_browser() is None, reason="no browser here")
async def test_a_real_page_is_shown_used_and_reloaded(hub):
    (hub.folder / "app").mkdir()
    file = hub.folder / "app" / "index.html"
    file.write_text(PAGE)
    (hub.folder / "app" / ".secret").write_text("hidden")
    watcher, said, shown = watching(hub)
    sending = asyncio.create_task(watcher.run())
    try:
        screen = await hub.open("app/index.html")
        await screen.page.settled()
        assert hub.needs_yes("use_screen", {"action": "click", "screen": screen.id}) is None  # its own work
        await hub.handle(watcher, {"type": "watch", "want": {screen.id: 10}})
        _, found, picture = await hub.use(screen.id, "look")
        assert found["title"] == "Counter" and found["url"] == "index.html" and picture.startswith("data:image/jpeg")
        assert any("careful" in p for p in found["problems"])
        add = next(e["ref"] for e in found["elements"] if e["text"] == "Add")
        _, found, _ = await hub.use(screen.id, "click", ref=add)
        assert "1" in found["text"].split("\n")
        _, found, _ = await hub.use(screen.id, "press", value="ArrowUp")
        assert "up" in found["text"]
        file.write_text(PAGE.replace("Counter", "Better"))
        hub.working("write_file", {"path": "app/index.html"}, '{"ok": true}')
        for _ in range(40):
            await asyncio.sleep(0.1)
            if screen.page.title == "Better":
                break
        assert screen.page.title == "Better"
        assert shown and shown[0][0] == 1 and shown[0][2:2 + shown[0][1]].decode() == screen.id
        assert shown[0][2 + shown[0][1]:][:2] == b"\xff\xd8"
        with pytest.raises(ScreenProblem):
            await hub.use(screen.id, "nonsense")

        import aiohttp
        async with aiohttp.ClientSession() as web:
            async with web.get(f"{screen.preview.origin}/.secret") as answer:
                assert answer.status == 404
            async with web.get(f"{screen.preview.origin}/index.html", headers={"Host": "evil.example"}) as answer:
                assert answer.status == 403

        # Nobody has the workstation open: the page stands still, and wakes up when the agent uses it.
        async def ticks():
            return (await screen.page.call("Runtime.evaluate", {"expression": "window.t || 0"}))["result"]["value"]
        await screen.page.call("Runtime.evaluate", {"expression": "setInterval(() => { window.t = (window.t || 0) + 1 }, 20)"})
        hub.watchers.clear()
        await hub._pace(screen)
        await asyncio.sleep(0.3)
        still = await ticks()
        await asyncio.sleep(0.4)
        assert await ticks() - still <= 1
        await hub.use(screen.id, "press", value="a", seconds=0.3)
        assert await ticks() - still > 5
        hub.watchers.add(watcher)

        # The page tries to go somewhere on this computer that nobody agreed to.
        from aiohttp import web as server
        app = server.Application()
        app.router.add_get("/", lambda _r: server.Response(text="router settings"))
        runner = server.AppRunner(app)
        await runner.setup()
        site = server.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        other = f"http://127.0.0.1:{runner.addresses[0][1]}/"
        file.write_text(f"<button onclick=\"location='{other}'\">Go</button>")
        await hub.use(screen.id, "reload")
        with pytest.raises(ScreenProblem, match="was stopped"):
            await hub.use(screen.id, "click", ref=1)
            await asyncio.sleep(1)
            await hub.use(screen.id, "look")
        assert hub.needs_yes("use_screen", {"action": "go", "screen": screen.id, "value": other})
        await runner.cleanup()
    finally:
        sending.cancel()
        await hub.stop()
    assert not hub.browser.running


async def test_the_agent_hears_whether_its_screen_is_on_the_laptop(hub):
    (hub.folder / "notes.md").write_text("hi")
    screen = await hub.open("notes.md")
    assert not (await hub.put(screen, {"on": "laptop"}))["done"]  # nobody has the scene open
    watcher, said, _ = watching(hub)

    async def window(answer):
        while not (asked := [m for m in said if m["type"] == "put"]):
            await asyncio.sleep(0.01)
        await hub.handle(watcher, {"type": "placed", "id": asked[-1]["id"], **answer})
        return asked[-1]["how"]

    sending = asyncio.create_task(watcher.run())
    landed, how = await asyncio.gather(
        hub.put(screen, {"on": "laptop", "width": 0.4}),
        window({"done": True, "on": "laptop", "have": ["laptop"], "where": {"width": 0.4, "note": "x"}}),
    )
    assert (landed["done"], landed["on"], landed["where"], how) == (True, "laptop", {"width": 0.4}, {"on": "laptop", "width": 0.4})
    assert not (await hub.put(screen, {"on": "television"}, wait=0.05))["done"]
    sending.cancel()
    place = {"position": [1, 0.9, 2], "yaw": 0, "width": 0.4, "mount": True, "tilt": 0.25, "height": 0.28, "on": "laptop"}
    await hub.handle(watcher, {"type": "place", "id": screen.id, "place": place})
    assert screen.place["width"] == 0.4 and screen.place["tilt"] == 0.25
    assert "on the laptop" in hub.summary()
