"""The screens in the scene: what stands there, what each one shows, and who is watching.

Agents open them with a tool and the user from the workstation. A screen shows one of four things:

- ``page``      a web page, a local app, or an HTML file from the agent's own folder, live
- ``file``      a text file in the agent's own folder, as it changes
- ``terminal``  what a command the agent left running prints
- ``work``      whatever the agent is busy with: the file it writes, the command it runs

Nothing is drawn or read while nobody watches.
"""

from __future__ import annotations

import asyncio
import contextlib
import difflib
import ipaddress
import json
import math
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import structlog

from specter.agent_settings import entity_home
from specter.presence.tools.execution_rpc import _BG_PROCS, _command_env, workspace_root
from specter.presence.tools.public_web import is_private, private_address
from specter.screens.browser import Browser, BrowserProblem, Page
from specter.screens.preview import Preview

log = structlog.get_logger("specter.screens")

MAX_SCREENS = 8
MAX_TEXT = 60_000
WORK = "work"
_LIVE_FPS = 24.0
_TEXT_FILE = 2_000_000
_WEB = re.compile(r"^https?://", re.IGNORECASE)
_BARE_HOST = re.compile(r"^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(/.*)?$", re.IGNORECASE)


class ScreenProblem(ValueError):
    """Something to tell the agent or the user, in words."""


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}".lower() if parts.scheme in ("http", "https") else ""


def on_this_network(url: str) -> bool:
    """Whether an address, as written, is this computer or its home network."""
    host = (urlsplit(url).hostname or "").lower()
    if not host:
        return False
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        return True
    try:
        # A browser also takes 127.1 and 2130706433 for this computer.
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return bool(re.fullmatch(r"(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}", host))
    return is_private(host)


@dataclass
class Screen:
    id: str
    kind: str
    source: str
    title: str = ""
    beside: str = "agent"
    place: dict[str, Any] | None = None
    by: str = "agent"
    page: Page | None = None
    #: The folder an HTML file is shown from, and the file.
    preview: Preview | None = None
    file: Path | None = None
    #: Sites on this computer it may show, and sites the agent may click and type on.
    allowed: set[str] = field(default_factory=set)
    trusted: set[str] = field(default_factory=set)
    doc: dict[str, Any] | None = None
    problem: str = ""
    stamp: Any = None
    opening: asyncio.Lock = field(default_factory=asyncio.Lock)

    def public(self) -> dict[str, Any]:
        page = self.page
        shown = {} if page is None else {"url": self.address(page.url), "loading": page.loading, "pageTitle": page.title}
        return {
            "id": self.id, "kind": self.kind, "source": self.source, "title": self.title or self.name(),
            "beside": self.beside, "place": self.place, "by": self.by, "problem": self.problem, **shown,
        }

    def name(self) -> str:
        if self.kind == "work":
            return "Work"
        if self.kind == "page" and self.page is not None and self.page.title:
            return self.page.title
        if self.kind == "page" and self.file is None:
            return urlsplit(self.source).netloc or "Page"
        return Path(self.source).name or self.source

    def address(self, url: str) -> str:
        """Files from the agent's folder go by their name, not by the port they are served at."""
        if self.preview is not None and self.preview.origin and url.startswith(self.preview.origin):
            return url[len(self.preview.origin) + 1:] or "index.html"
        return "" if url == "about:blank" else url


class Watcher:
    """One open workstation window: what it looks at, and the newest picture of each screen for it."""

    def __init__(self, send_text: Callable[[str], Awaitable[None]], send_bytes: Callable[[bytes], Awaitable[None]]) -> None:
        self._send_text, self._send_bytes = send_text, send_bytes
        self.want: dict[str, float] = {}
        self._texts: dict[str, dict[str, Any]] = {}
        self._frames: dict[str, bytes] = {}
        #: Pictures on their way, for each screen. A window that is slow to draw gets fewer, never a queue.
        self._under_way: dict[str, int] = {}
        self._wake = asyncio.Event()

    def tell(self, key: str, message: dict[str, Any]) -> None:
        self._texts[key] = message  # an older one that has not left yet is out of date
        self._wake.set()

    def show(self, screen_id: str, frame: bytes) -> None:
        self._frames[screen_id] = frame
        self._wake.set()

    def seen(self, screen_id: str) -> None:
        self._under_way[screen_id] = max(0, self._under_way.get(screen_id, 0) - 1)
        self._wake.set()

    async def run(self) -> None:
        while True:
            await self._wake.wait()
            self._wake.clear()
            texts, self._texts = self._texts, {}
            for message in texts.values():
                await self._send_text(json.dumps(message, ensure_ascii=False))
            for screen_id in [i for i in self._frames if self._under_way.get(i, 0) < 2]:
                frame = self._frames.pop(screen_id)
                self._under_way[screen_id] = self._under_way.get(screen_id, 0) + 1
                name = screen_id.encode()
                await self._send_bytes(bytes([1, len(name)]) + name + frame)


class ScreenHub:
    def __init__(self, entity: Any) -> None:
        self.entity = entity
        self.home = entity_home(entity.config.name)
        self.browser = Browser(self.home / "screen-browser", _command_env())
        self.screens: dict[str, Screen] = {}
        self.watchers: set[Watcher] = set()
        #: Screens on their way to a display of the scene, waiting for a window to say how it went.
        self._placing: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._count = 0
        self._follow: asyncio.Task[None] | None = None
        self._tasks: set[asyncio.Task[Any]] = set()
        #: The command it left running last, for as long as it does nothing else worth showing.
        self._work_process = ""
        #: The user closed the work screen: do not put it back by itself.
        self._work_unwanted = False
        self._reloads: dict[str, asyncio.TimerHandle] = {}
        self._restore()

    @property
    def folder(self) -> Path:
        return workspace_root(self.entity)

    # -- which screens there are ----------------------------------------------------------------

    def _state_file(self) -> Path:
        return self.home / "screens.json"

    def _restore(self) -> None:
        try:
            kept = json.loads(self._state_file().read_text(encoding="utf-8"))
            self._work_unwanted = bool(kept.get("work_unwanted"))
            items = list(kept["screens"])[:MAX_SCREENS]
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            return
        for item in items:
            with contextlib.suppress(ValueError, TypeError, KeyError, AttributeError):  # its file may be gone by now
                screen = Screen(str(item["id"]), str(item["kind"]), str(item["source"]), str(item.get("title") or ""),
                                beside=str(item.get("beside") or "agent"), place=item.get("place"), by=str(item.get("by") or "agent"))
                if screen.kind not in ("page", "file", "work"):
                    continue
                screen.allowed = {str(x) for x in item.get("allowed") or []}
                if screen.kind != "work" and not _WEB.match(screen.source):
                    screen.file = self._own_file(screen.source)
                self.screens[screen.id] = screen
                self._count = max(self._count, int(re.sub(r"\D", "", screen.id) or 0))

    def _save(self) -> None:
        kept = [
            {"id": s.id, "kind": s.kind, "source": s.source, "title": s.title, "beside": s.beside, "place": s.place, "by": s.by,
             "allowed": sorted(s.allowed)}
            for s in self.screens.values() if s.kind != "terminal"
        ]
        with contextlib.suppress(OSError):
            path = self._state_file()
            path.parent.mkdir(parents=True, exist_ok=True)
            fresh = path.with_suffix(".tmp")
            fresh.write_text(json.dumps({"screens": kept, "work_unwanted": self._work_unwanted}, ensure_ascii=False), encoding="utf-8")
            fresh.replace(path)

    def _own_file(self, name: str) -> Path:
        folder = self.folder
        path = Path(name).expanduser()
        path = (path if path.is_absolute() else folder / path).resolve()
        if folder not in path.parents:
            raise ScreenProblem("Only files in the agent's own folder can be shown on a screen.")
        if not path.is_file():
            raise ScreenProblem(f"There is no file called {name} in {folder}.")
        return path

    def sort_out(self, source: str) -> tuple[str, str]:
        """(kind, source) for what someone typed or the agent asked for."""
        text = (source or "").strip()
        if not text or text.lower() == WORK:
            return "work", WORK
        if text.startswith("bg_") or text.lower().startswith("process:"):
            return "terminal", text.split(":", 1)[-1].strip()
        if _WEB.match(text):
            return "page", text
        with contextlib.suppress(ScreenProblem, OSError, ValueError):
            path = self._own_file(text)
            shown = path.relative_to(self.folder).as_posix()
            return ("page" if path.suffix.lower() in (".html", ".htm", ".svg") else "file"), shown
        if _BARE_HOST.match(text) and not re.search(r"\.(py|js|ts|json|md|txt|css|csv|log)$", text, re.IGNORECASE):
            local = on_this_network(f"http://{text}")
            return "page", f"{'http' if local else 'https'}://{text}"
        if "://" in text:
            raise ScreenProblem("A screen can show http and https addresses only.")
        self._own_file(text)  # says what is wrong with it
        raise ScreenProblem(f"Nothing called {text} can be shown.")

    async def open(self, source: str, *, title: str = "", beside: str = "agent", by: str = "agent") -> Screen:
        kind, source = self.sort_out(source)
        same = next((s for s in self.screens.values() if s.kind == kind and s.source == source), None)
        if same is not None:
            if title:
                same.title = title[:80]
            if kind == "page" and same.page is not None:
                await self._go(same, source)
            self.changed()
            return same
        if len(self.screens) >= MAX_SCREENS:
            raise ScreenProblem(f"There are already {MAX_SCREENS} screens. Close one first.")
        if kind == "terminal" and source not in _BG_PROCS:
            raise ScreenProblem(f"No command called {source} is running. Start one with run_background first.")
        self._count += 1
        screen = Screen(f"screen-{self._count}", kind, source, title[:80], beside=beside or "agent", by=by)
        if kind in ("page", "file") and not _WEB.match(source):
            screen.file = self._own_file(source)
        if kind == "page" and screen.file is None and on_this_network(source):
            screen.allowed.add(origin_of(source))  # asked and answered before this, or typed by the user
        if kind == "page" and by == "agent" and screen.file is None and origin_of(source) not in screen.allowed:
            await self._refuse_private(source)
        self.screens[screen.id] = screen
        if kind == "work":
            self._work_unwanted = False
        self.changed()
        self._save()
        if kind == "page":
            try:
                await self._ready(screen)
            except (BrowserProblem, ScreenProblem) as exc:
                await self.close(screen.id)
                raise ScreenProblem(str(exc)) from None
        self._keep_following()
        return screen

    async def put(self, screen: Screen, how: dict[str, Any], wait: float = 5.0) -> dict[str, Any]:
        """Put it somewhere in the scene. The open window knows the place, does it and says how it went.

        ``how``: ``on`` (a display or table), ``beside``, ``face``, and ``right``, ``up``, ``away``, ``width``
        in metres, ``turn`` and ``tilt`` in degrees. The answer has ``done``, and ``why`` when it did not work.
        """
        if not self.watchers:
            return {"done": False, "why": "nobody has the scene open"}
        answer: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._placing[screen.id] = answer
        try:
            for watcher in list(self.watchers):
                watcher.tell(f"put:{screen.id}", {"type": "put", "id": screen.id, "how": how})
            return await asyncio.wait_for(answer, wait)
        except asyncio.TimeoutError:
            return {"done": False, "why": "the window did not answer"}
        finally:
            self._placing.pop(screen.id, None)

    async def _refuse_private(self, url: str) -> None:
        if await private_address(urlsplit(url).hostname or ""):
            raise ScreenProblem(f"{urlsplit(url).hostname} leads to this computer or its home network, which web pages may not.")

    async def close(self, screen_id: str, *, by: str = "agent") -> None:
        screen = self.screens.pop(screen_id, None)
        if screen is None:
            raise ScreenProblem(f"There is no screen called {screen_id}.")
        if screen.kind == "work" and by == "user":
            self._work_unwanted = True
        self.changed()
        self._save()
        page, screen.page = screen.page, None
        if page is not None:
            await self.browser.close(page)
        if screen.preview is not None:
            await screen.preview.stop()

    def get(self, name: str) -> Screen:
        text = (name or "").strip().lower()
        if text in self.screens:
            return self.screens[text]
        found = [s for s in self.screens.values() if text and text in f"{s.title} {s.name()} {s.source}".lower()]
        if len(found) == 1:
            return found[0]
        if not text and len(self.screens) == 1:
            return next(iter(self.screens.values()))
        have = ", ".join(f"{s.id} ({s.title or s.name()})" for s in self.screens.values()) or "none"
        raise ScreenProblem(f"Say which screen, by its id. Open now: {have}.")

    def summary(self) -> str:
        """One line per screen for the agent's own knowledge of the room."""
        return "\n".join(
            f"- {s.id}: {s.title or s.name()} ({s.kind}{', ' + s.address(s.page.url) if s.page else ''})"
            + (f", on the {s.place['on']}" if s.place and s.place.get("on") else "")
            for s in self.screens.values()
        )

    async def stop(self) -> None:
        if self._follow is not None:
            self._follow.cancel()
        for task in self._tasks:
            task.cancel()
        await self.browser.stop()
        for screen in self.screens.values():
            screen.page = None
            if screen.preview is not None:
                await screen.preview.stop()

    # -- pages ----------------------------------------------------------------------------------

    def _may_visit(self, screen: Screen, url: str) -> bool:
        if url.startswith(("about:", "blob:", "data:", "chrome-error:")):
            return True
        origin = origin_of(url)
        if screen.preview is not None and origin == screen.preview.origin:
            return True
        return bool(origin) and (origin in screen.allowed or not on_this_network(url))

    async def _ready(self, screen: Screen) -> Page:
        """The page behind a screen, opened when it is first needed."""
        async with screen.opening:
            if screen.page is not None and not screen.page.closed:
                return screen.page
            if screen.file is not None and screen.preview is None:
                screen.preview = Preview(screen.file.parent)
                await screen.preview.start()
            page = await self.browser.open()
            page.may_visit = lambda url: self._may_visit(screen, url)
            page.on_frame = lambda frame: self._pass_on(screen.id, frame)
            page.on_change = self.changed
            screen.page, screen.problem = page, ""
            try:
                await page.go(self._target(screen))
            except BrowserProblem as exc:
                screen.problem = str(exc)
                raise
            finally:
                await self._pace(screen)
            return page

    def _target(self, screen: Screen) -> str:
        if screen.file is not None and screen.preview is not None:
            return f"{screen.preview.origin}/{screen.file.name}"
        return screen.source

    async def _go(self, screen: Screen, url: str, *, by: str = "agent") -> None:
        kind, source = self.sort_out(url)
        if kind != "page":
            raise ScreenProblem("That is not a page. Open another screen for it.")
        if not _WEB.match(source):
            screen.file = self._own_file(source)
            old, screen.preview = screen.preview, Preview(screen.file.parent)
            await screen.preview.start()
            if old is not None:
                await old.stop()
        else:
            screen.file = None
            if on_this_network(source):
                screen.allowed.add(origin_of(source))
            elif by == "agent":
                await self._refuse_private(source)
        screen.source = source
        screen.problem = ""
        self._save()
        if screen.page is None or screen.page.closed:
            await self._ready(screen)
        else:
            await screen.page.go(self._target(screen))
        self.changed()

    def _pass_on(self, screen_id: str, frame: bytes) -> None:
        for watcher in self.watchers:
            if watcher.want.get(screen_id, 0) > 0:
                watcher.show(screen_id, frame)

    async def _pace(self, screen: Screen) -> None:
        if screen.page is None or screen.page.closed:
            return
        fps = max((w.want.get(screen.id, 0) for w in self.watchers), default=0)
        with contextlib.suppress(BrowserProblem):
            await screen.page.cast(min(_LIVE_FPS, fps))
            await screen.page.rest(not self.watchers)

    # -- windows that watch ---------------------------------------------------------------------

    def watch(self, watcher: Watcher) -> Callable[[], None]:
        self.watchers.add(watcher)
        watcher.tell("screens", self._list())

        def leave() -> None:
            self.watchers.discard(watcher)
            self._later(self._pace_all())

        return leave

    def want(self, watcher: Watcher, want: dict[str, Any]) -> None:
        before = watcher.want
        watcher.want = {}
        for key, value in list(want.items())[:MAX_SCREENS * 2]:
            screen = self.screens.get(str(key))
            if screen is None:
                continue
            fps = max(0.0, min(_LIVE_FPS, float(value)))
            watcher.want[screen.id] = fps
            if fps > 0 and not before.get(screen.id):  # just came into view: catch up
                if screen.page is not None and screen.page.frame is not None:
                    watcher.show(screen.id, screen.page.frame)
                if screen.doc is not None:
                    watcher.tell(f"doc:{screen.id}", {"type": "doc", "id": screen.id, **screen.doc})
                if screen.kind == "page" and (screen.page is None or screen.page.closed) and not screen.problem:
                    self._later(self._wake_page(screen))
        self._later(self._pace_all())
        self._keep_following()

    async def _wake_page(self, screen: Screen) -> None:
        try:
            await self._ready(screen)
        except (BrowserProblem, ScreenProblem) as exc:
            screen.problem = str(exc)
        self.changed()

    async def _pace_all(self) -> None:
        for screen in list(self.screens.values()):
            await self._pace(screen)

    def _list(self) -> dict[str, Any]:
        return {"type": "screens", "screens": [s.public() for s in self.screens.values()], "folder": str(self.folder)}

    def changed(self) -> None:
        if self.watchers:
            message = self._list()
            for watcher in self.watchers:
                watcher.tell("screens", message)

    def _later(self, work: Awaitable[Any]) -> None:
        task = asyncio.ensure_future(work)
        self._tasks.add(task)

        def done(finished: asyncio.Task[Any]) -> None:
            self._tasks.discard(finished)
            if not finished.cancelled() and finished.exception() is not None:
                log.debug("screen_task_failed", error=str(finished.exception())[:200])

        task.add_done_callback(done)

    # -- text -----------------------------------------------------------------------------------

    def _set_doc(self, screen: Screen, name: str, text: str, status: str, *, lang: str = "", mark: bool = True) -> None:
        whole = len(text)
        if whole > MAX_TEXT:
            text = text[-MAX_TEXT:].split("\n", 1)[-1]
        before = screen.doc
        changed: list[int] = []
        if mark and before is not None and before["name"] == name and before["text"] != text:
            changed = changed_lines(before["text"], text)
        screen.doc = {"name": name, "text": text, "status": status, "lang": lang, "changed": changed, "at": int(time.time() * 1000),
                      "cut": whole > MAX_TEXT}
        for watcher in self.watchers:
            if watcher.want.get(screen.id, 0) > 0:
                watcher.tell(f"doc:{screen.id}", {"type": "doc", "id": screen.id, **screen.doc})

    def _keep_following(self) -> None:
        live = any(s.kind in ("file", "terminal", "work") or s.file is not None for s in self.screens.values())
        if live and self.watchers and (self._follow is None or self._follow.done()):
            self._follow = asyncio.ensure_future(self._follow_text())

    async def _follow_text(self) -> None:
        while self.watchers and self.screens:
            for screen in list(self.screens.values()):
                try:
                    self._read(screen)
                except OSError:
                    continue
            await asyncio.sleep(0.5)

    def _read(self, screen: Screen) -> None:
        if screen.kind == "terminal" or (screen.kind == "work" and self._work_process):
            running = _BG_PROCS.get(screen.source if screen.kind == "terminal" else self._work_process)
            if running is None:
                return
            out, err = _tail(running["out"]), _tail(running["err"])
            code = running["proc"].poll()
            stamp = (len(out), len(err), out[-200:], err[-200:], code)
            if stamp == screen.stamp:
                return
            screen.stamp = stamp
            text = f"$ {running['command']}\n{clean(out)}{clean(err)}"
            self._set_doc(screen, running["command"].splitlines()[0][:120], text, "running" if code is None else "done" if code == 0 else f"failed ({code})", lang="terminal", mark=False)
        elif screen.kind == "file" and screen.file is not None:
            info = screen.file.stat()
            stamp = (info.st_mtime_ns, info.st_size)
            if stamp == screen.stamp:
                return
            screen.stamp = stamp
            if info.st_size > _TEXT_FILE:
                self._set_doc(screen, screen.source, "This file is too large to show.", "", mark=False)
                return
            data = screen.file.read_bytes()
            text = "This is not a text file." if b"\0" in data[:4000] else data.decode("utf-8", errors="replace").replace("\r\n", "\n")
            self._set_doc(screen, screen.source, text, "", lang=screen.file.suffix.lstrip(".").lower())
        elif screen.kind == "work" and screen.doc is None:
            self._set_doc(screen, "", "", "idle", mark=False)

    # -- the work itself ------------------------------------------------------------------------

    def working(self, tool: str, args: dict[str, Any], result: str | None, *, platform: str = "", beside: str = "agent") -> None:
        """The agent is about to use a tool (no result yet), or has. Shown on its work screen."""
        try:
            self._show_work(tool, args, result, platform, beside)
        except Exception as exc:  # showing the work must never stop it
            log.warning("work_not_shown", tool=tool, error=str(exc)[:200])

    def _show_work(self, tool: str, args: dict[str, Any], result: str | None, platform: str, beside: str) -> None:
        if tool == "use_screen" and result is None:
            with contextlib.suppress(ScreenProblem):
                self._attend(self.get(str(args.get("screen") or "")))
            return
        shown = work_of(tool, args, result, self._read_own)
        if shown is None:
            return
        name, text, lang, status = shown
        self._work_process = ""
        if tool == "run_background" and status == "started":
            with contextlib.suppress(ValueError, AttributeError):
                self._work_process = str(json.loads(result or "{}").get("process_id") or "")
        if status == "saved":
            self._touched(name)
        screen = next((s for s in self.screens.values() if s.kind == "work"), None)
        if screen is None:
            if platform != "world" or not self.watchers or self._work_unwanted or len(self.screens) >= MAX_SCREENS:
                return
            self._count += 1
            screen = Screen(f"screen-{self._count}", "work", WORK, beside=beside)
            self.screens[screen.id] = screen
            self.changed()
            self._save()
        self._set_doc(screen, name, text, status, lang=lang, mark=lang != "terminal")
        if result is None:
            self._attend(screen)
        screen.stamp = None

    def _attend(self, screen: Screen) -> None:
        """Its body turns to the screen it is busy with."""
        for watcher in self.watchers:
            watcher.tell("attend", {"type": "attend", "id": screen.id})

    def _read_own(self, name: str) -> str | None:
        with contextlib.suppress(OSError, ScreenProblem, ValueError):
            path = self._own_file(name)
            if path.stat().st_size <= _TEXT_FILE:
                return path.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n")
        return None

    def _touched(self, name: str) -> None:
        """A file changed: pages made from that folder show it, as soon as the writing pauses."""
        try:
            path = self._own_file(name)
        except (OSError, ScreenProblem, ValueError):
            return
        for screen in self.screens.values():
            if screen.preview is None or screen.page is None or screen.preview.folder not in path.parents:
                continue
            old = self._reloads.pop(screen.id, None)
            if old is not None:
                old.cancel()
            page = screen.page
            self._reloads[screen.id] = asyncio.get_running_loop().call_later(0.5, lambda p=page: p.later(p.reload()))

    # -- the user, from the workstation -----------------------------------------------------------

    async def handle(self, watcher: Watcher, message: dict[str, Any]) -> None:
        kind = message.get("type")
        try:
            if kind == "seen":
                watcher.seen(str(message.get("id") or ""))
            elif kind == "watch" and isinstance(message.get("want"), dict):
                self.want(watcher, message["want"])
            elif kind == "open":
                screen = await self.open(str(message.get("source") or ""), title=str(message.get("title") or ""),
                                         beside=str(message.get("beside") or "user"), by="user")
                watcher.tell("opened", {"type": "opened", "id": screen.id, "ask": message.get("ask")})
            elif kind == "close":
                await self.close(str(message.get("id") or ""), by="user")
            elif kind == "files":
                watcher.tell("files", {"type": "files", "files": await asyncio.to_thread(recent_files, self.folder)})
            elif kind == "place":
                screen = self.get(str(message.get("id") or ""))
                if message.get("auto") and screen.place is not None:
                    return  # another window found it a place first
                screen.place = tidy_place(message.get("place"))
                self.changed()
                self._save()
            elif kind == "placed":
                answer = self._placing.get(str(message.get("id") or ""))
                if answer is not None and not answer.done():
                    have, where = message.get("have"), message.get("where")
                    answer.set_result({
                        "done": bool(message.get("done")),
                        "on": str(message.get("on") or "")[:80] or None,
                        "why": str(message.get("why") or "")[:200],
                        "have": [str(n)[:80] for n in have[:20]] if isinstance(have, list) else [],
                        "where": {str(k)[:30]: v for k, v in list(where.items())[:10] if isinstance(v, (int, float, bool))} if isinstance(where, dict) else {},
                    })
            elif kind == "go":
                await self._user_goes(self.get(str(message.get("id") or "")), message)
            elif kind == "input":
                await self._user_input(self.get(str(message.get("id") or "")), message)
        except (ScreenProblem, BrowserProblem) as exc:
            watcher.tell("problem", {"type": "problem", "text": str(exc), "ask": message.get("ask"), "about": kind})
        except (TypeError, ValueError, KeyError, OSError) as exc:
            log.debug("screen_message_ignored", kind=str(kind), error=str(exc)[:200])

    async def _user_goes(self, screen: Screen, message: dict[str, Any]) -> None:
        if message.get("url"):
            await self._go(screen, str(message["url"]), by="user")
            return
        page = await self._ready(screen)
        step = message.get("step")
        if step == "reload":
            await page.reload()
        elif step in ("back", "forward"):
            await page.step(-1 if step == "back" else 1)

    async def _user_input(self, screen: Screen, message: dict[str, Any]) -> None:
        page = screen.page
        if page is None or page.closed:
            return
        what = message.get("what")
        modifiers = int(message.get("modifiers") or 0) & 15
        # Passed on without waiting: a page that hangs must not take the rest of the screens with it.
        if what in ("mouseMoved", "mousePressed", "mouseReleased", "mouseWheel"):
            page.later(page.mouse(
                what, float(message["x"]), float(message["y"]),
                message.get("button") if message.get("button") in ("left", "middle", "right") else "none",
                int(message.get("clicks") or 0), dx=float(message.get("dx") or 0), dy=float(message.get("dy") or 0),
                modifiers=modifiers, buttons=int(message.get("buttons") or 0) & 7,
            ))
        elif what in ("keyDown", "keyUp"):
            page.later(page.key(what, str(message.get("key") or "")[:32], str(message.get("code") or "")[:32],
                                int(message.get("number") or 0), modifiers, str(message.get("text") or "")[:4]))
        elif what == "text":
            page.later(page.write(str(message.get("text") or "")[:20_000]))

    # -- the agent, with its tools ----------------------------------------------------------------

    def own_page(self, screen: Screen) -> bool:
        """Its own work: a file from its folder, or an app on this computer it was let into."""
        url = screen.page.url if screen.page is not None else ""
        origin = origin_of(url)
        return bool(origin) and (screen.preview is not None and origin == screen.preview.origin or origin in screen.allowed)

    def needs_yes(self, tool: str, args: dict[str, Any]) -> tuple[str, str] | None:
        """(what it wants to do, the exact thing) where the user has to agree first."""
        try:
            if tool == "open_screen":
                kind, source = self.sort_out(str(args.get("source") or ""))
                known = any(origin_of(source) in s.allowed for s in self.screens.values())
                if kind == "page" and _WEB.match(source) and on_this_network(source) and not known:
                    return "show an app from this computer on a screen", origin_of(source)
                return None
            if tool != "use_screen":
                return None
            screen, action = self.get(str(args.get("screen") or "")), str(args.get("action") or "")
            if action == "go":
                kind, source = self.sort_out(str(args.get("value") or ""))
                private = kind == "page" and _WEB.match(source) and on_this_network(source)
                if private and origin_of(source) not in screen.allowed:
                    return "show an app from this computer on a screen", origin_of(source)
                return None
            if action not in ("click", "type", "press") or screen.page is None or self.own_page(screen):
                return None
            origin = origin_of(screen.page.url)
            return None if not origin or origin in screen.trusted else ("click and type on this site, for as long as it is on the screen", origin)
        except ScreenProblem:
            return None  # the tool says what is wrong

    def said_yes(self, tool: str, args: dict[str, Any], detail: str) -> None:
        with contextlib.suppress(ScreenProblem):
            if tool == "use_screen":
                screen = self.get(str(args.get("screen") or ""))
                (screen.allowed if args.get("action") == "go" else screen.trusted).add(detail)

    async def use(self, name: str, action: str, *, ref: int = 0, value: str = "", x: float | None = None, y: float | None = None,
                  seconds: float = 0) -> tuple[Screen, dict[str, Any], str | None]:
        """Do something with a screen. Returns it, what there is to read, and a picture."""
        screen = self.get(name)
        if screen.kind != "page":
            if action != "look":
                raise ScreenProblem(f"{screen.id} shows text. You can only look at it.")
            screen.stamp = None
            self._read(screen)
            doc = screen.doc or {}
            return screen, {"showing": doc.get("name", ""), "status": doc.get("status", ""), "text": str(doc.get("text", ""))[-6000:]}, None
        if screen.page is not None and not screen.page.closed:
            await screen.page.rest(False)
        if action == "go":
            await self._go(screen, value)
            page = await self._ready(screen)
        else:
            page = await self._ready(screen)
            origin = origin_of(page.url)
            if action in ("click", "type", "press") and not self.own_page(screen) and self._asks() and origin not in screen.trusted:
                raise ScreenProblem("The page went to another site in the meantime. Look at it again first.")
            if action == "click":
                spot = await page.where(ref) if ref else (x, y) if x is not None and y is not None else None
                if spot is None:
                    raise ScreenProblem("Say what to click: a number from the list, or x and y.")
                await page.click(float(spot[0]), float(spot[1]))
            elif action == "type":
                if ref:
                    await page.click(*await page.where(ref))
                await page.write(value)
            elif action == "press":
                await page.press(value or "Enter", seconds)
            elif action == "scroll":
                await page.mouse("mouseWheel", 640, 360, dy=float(y if y is not None else 600))
            elif action == "back":
                await page.step(-1)
            elif action == "reload":
                await page.reload()
            elif action != "look":
                raise ScreenProblem("Unknown action. Use look, go, click, type, press, scroll, back or reload.")
        if action != "look":
            await asyncio.sleep(0.35)
        if page.loading or action in ("go", "back", "reload"):
            await page.settled()
        if page.refused:
            refused, page.refused = page.refused, ""
            raise ScreenProblem(f"The page wanted to go to {refused}, which is on this computer or its home network. It was stopped.")
        found = await page.look()
        if found.get("url"):
            found["url"] = screen.address(str(found["url"]))
        if page.problems:
            found["problems"] = list(page.problems)
        picture = await page.picture()
        await self._pace(screen)
        return screen, found, picture

    def _asks(self) -> bool:
        return self.entity.settings.approval == "ask"


def _tail(path: Path) -> str:
    size = path.stat().st_size
    with path.open("rb") as file:
        file.seek(max(0, size - MAX_TEXT))
        return file.read().decode("utf-8", errors="replace")


_ESCAPES = re.compile(r"\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[@-Z\\-_])")


def clean(text: str) -> str:
    """Terminal output as it looks in the end: no color codes, and rewritten lines only once."""
    lines = _ESCAPES.sub("", text).replace("\r\n", "\n").split("\n")
    return "\n".join(line.rstrip("\r").rsplit("\r", 1)[-1] for line in lines)


def changed_lines(before: str, after: str) -> list[int]:
    a, b = before.split("\n"), after.split("\n")
    if len(a) + len(b) > 6000:
        return []
    out: list[int] = []
    for tag, _, _, start, end in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag in ("replace", "insert"):
            out.extend(range(start, end))
        elif tag == "delete":
            out.append(min(start, len(b) - 1))
    return out[:400]


def work_of(tool: str, args: dict[str, Any], result: str | None, read: Callable[[str], str | None]) -> tuple[str, str, str, str] | None:
    """(name, text, language, status) for the tools whose work there is something to see of."""
    done = result is not None
    said: dict[str, Any] = {}
    if done:
        with contextlib.suppress(ValueError, TypeError):
            parsed = json.loads(result or "")
            said = parsed if isinstance(parsed, dict) else {}
    failed = bool(said.get("error")) or said.get("ok") is False
    if tool in ("write_file", "append_file", "apply_patch"):
        name = str(args.get("path") or "")
        if not name:
            return None
        text = read(name) if done or tool != "write_file" else str(args.get("content") or "")
        lang = Path(name).suffix.lstrip(".").lower()
        return name, text if text is not None else str(args.get("content") or ""), lang, "not saved" if failed else "saved" if done else "writing"
    if tool in ("run_command", "run_background", "execute_python", "execute_javascript"):
        command = str(args.get("command") or args.get("code") or "").strip()
        head = f"$ {command}" if "command" in args else command
        if not done:
            return command.splitlines()[0][:120] if command else tool, head, "terminal", "running"
        out = "\n".join(str(said[k]).rstrip() for k in ("stdout", "stderr", "error") if said.get(k)) or (result or "" if not said else "")
        code = said.get("exit_code")
        status = "started" if tool == "run_background" and not failed else "failed" if failed or code not in (None, 0) else "done"
        return command.splitlines()[0][:120] if command else tool, f"{head}\n\n{clean(out)}", "terminal", status
    return None


def _mount(place: dict[str, Any]) -> dict[str, Any]:
    """On a display that belongs to the scene: how far it leans back, how high its glass is, and its name."""
    if not place.get("mount"):
        return {}
    tilt, height = float(place.get("tilt") or 0), float(place.get("height") or 0)
    if not all(map(math.isfinite, (tilt, height))):
        raise ScreenProblem("That is not a place.")
    return {"mount": True, "tilt": max(-1.5, min(1.5, tilt)), "height": max(0.0, min(4.0, height)), "on": str(place.get("on") or "")[:80]}


def tidy_place(place: Any) -> dict[str, Any] | None:
    if not isinstance(place, dict):
        return None
    x, y, z = (float(v) for v in place["position"])
    numbers = [x, y, z, float(place.get("yaw") or 0), float(place.get("width") or 1.4)]
    if any(n != n or abs(n) > 1e4 for n in numbers):
        raise ScreenProblem("That is not a place.")
    return {"position": numbers[:3], "yaw": numbers[3], "width": max(0.15, min(4.0, numbers[4])), "scene": str(place.get("scene") or "")[:80],
            "desk": bool(place.get("desk")), **_mount(place)}


def recent_files(folder: Path, limit: int = 40) -> list[dict[str, Any]]:
    """What is in the agent's folder, newest first, without the parts nobody looks at."""
    found: list[tuple[float, str]] = []
    looked = 0
    stack = [folder]
    while stack and looked < 5000:
        with contextlib.suppress(OSError):
            for path in stack.pop().iterdir():
                looked += 1
                if path.name.startswith(".") or path.name in ("node_modules", "__pycache__", "dist", "venv") or path.is_symlink():
                    continue
                if path.is_dir():
                    stack.append(path)
                else:
                    found.append((path.stat().st_mtime, path.relative_to(folder).as_posix()))
    return [{"path": name, "at": int(at * 1000)} for at, name in sorted(found, reverse=True)[:limit]]
