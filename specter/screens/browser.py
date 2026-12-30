"""A browser of the agent's own, without a window, whose pages are shown on screens in the scene.

It drives the Edge, Chrome or Chromium that is already on the computer through its DevTools
connection, so there is nothing to download. The profile is new on every start: it is signed in
nowhere, and it shares nothing with the browser the user has open.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from collections import deque
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import aiohttp
import structlog

log = structlog.get_logger("specter.screens.browser")

WIDTH, HEIGHT = 1280, 720
#: In every request this browser makes. The workstation turns such requests away, so that an agent
#: can never open the app on one of its screens and press its own Allow button.
MARK = "SpecterScreen/1"


class BrowserProblem(RuntimeError):
    """Something to tell the agent or the user, in words."""


def find_browser() -> str | None:
    own = (os.environ.get("SPECTER_BROWSER") or "").strip()
    if own:
        return own if Path(own).is_file() else shutil.which(own)
    if sys.platform == "win32":
        roots = [os.environ.get(k) for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
        for tail in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
            for root in roots:
                if root and (Path(root) / tail).is_file():
                    return str(Path(root) / tail)
    if sys.platform == "darwin":
        for name in ("Google Chrome", "Microsoft Edge", "Chromium"):
            path = Path(f"/Applications/{name}.app/Contents/MacOS/{name}")
            if path.is_file():
                return str(path)
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"):
        found = shutil.which(name)
        if found:
            return found
    return None


def _platform_in_user_agent() -> str:
    return {"win32": "Windows NT 10.0; Win64; x64", "darwin": "Macintosh; Intel Mac OS X 10_15_7"}.get(
        sys.platform, "X11; Linux x86_64"
    )


class Browser:
    """One browser process and the connection to it. Starts when the first page is wanted."""

    def __init__(self, home: Path, env: dict[str, str] | None = None) -> None:
        self._home = home
        self._env = env
        self._process: subprocess.Popen[bytes] | None = None
        self._session: aiohttp.ClientSession | None = None
        self._ws: aiohttp.ClientWebSocketResponse | None = None
        self._reader: asyncio.Task[None] | None = None
        self._starting = asyncio.Lock()
        self._waiting: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._count = 0
        self._pages: dict[str, Page] = {}

    @property
    def running(self) -> bool:
        return self._ws is not None and not self._ws.closed

    async def _start(self) -> None:
        async with self._starting:
            if self.running:
                return
            await self.stop()
            path = find_browser()
            if path is None:
                raise BrowserProblem(
                    "There is no Edge, Chrome or Chromium on this computer to show pages with. "
                    "SPECTER_BROWSER can point to another one."
                )
            await asyncio.to_thread(self._clean_up)
            profile = self._home / uuid.uuid4().hex[:12]
            profile.mkdir(parents=True, exist_ok=True)
            args = [
                path, "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={profile}",
                "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
                "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
                "--mute-audio", "--force-color-profile=srgb", f"--window-size={WIDTH},{HEIGHT}",
                f"--user-agent=Mozilla/5.0 ({_platform_in_user_agent()}) AppleWebKit/537.36 (KHTML, like Gecko) "
                f"Chrome/140.0.0.0 Safari/537.36 {MARK}",
            ]
            if sys.platform.startswith("linux") and getattr(os, "geteuid", lambda: 1)() == 0:
                args.append("--no-sandbox")  # a container that runs as root has no other way
            flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0  # type: ignore[attr-defined]
            self._process = subprocess.Popen(  # noqa: S603
                [*args, "about:blank"], env=self._env, creationflags=flags,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            address = await self._address(profile)
            # Its own connection, never through a proxy: this stays on the computer.
            self._session = aiohttp.ClientSession(trust_env=False)
            self._ws = await self._session.ws_connect(address, max_msg_size=0, heartbeat=None)
            self._reader = asyncio.create_task(self._read(self._ws))
            await self.call("Target.setDiscoverTargets", {"discover": True})
            with contextlib.suppress(BrowserProblem):
                await self.call("Browser.setDownloadBehavior", {"behavior": "deny"})
            log.info("screen_browser_started", browser=Path(path).name)

    async def _address(self, profile: Path) -> str:
        said = profile / "DevToolsActivePort"
        until = time.monotonic() + 25
        while time.monotonic() < until:
            # Code 0 can be a launcher that handed over to the browser proper.
            if self._process is not None and self._process.poll():
                break
            with contextlib.suppress(OSError, ValueError, IndexError):
                port, path = said.read_text(encoding="utf-8").strip().splitlines()[:2]
                return f"ws://127.0.0.1:{int(port)}{path}"
            await asyncio.sleep(0.1)
        await self.stop()
        raise BrowserProblem("The browser for the screens did not start.")

    def _clean_up(self) -> None:
        """What an earlier run left behind: its browser, if it was cut off, and its profiles."""
        if not self._home.is_dir():
            return
        import psutil

        mark = f"--user-data-dir={self._home}"
        for process in psutil.process_iter(["cmdline"]):
            with contextlib.suppress(psutil.Error):
                if any(str(part).startswith(mark) for part in process.info["cmdline"] or []):
                    process.kill()
        shutil.rmtree(self._home, ignore_errors=True)

    async def stop(self) -> None:
        for page in list(self._pages.values()):
            page.gone()
        self._pages.clear()
        if self._ws is not None and not self._ws.closed:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.call("Browser.close"), 2)
            with contextlib.suppress(Exception):
                await self._ws.close()
        if self._reader is not None:
            self._reader.cancel()
        if self._session is not None:
            await self._session.close()
        process, self._process = self._process, None
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                await asyncio.to_thread(process.wait, 5)
            except subprocess.TimeoutExpired:
                process.kill()
        self._ws = self._session = self._reader = None

    async def _read(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        async for message in ws:
            if message.type is not aiohttp.WSMsgType.TEXT:
                continue
            data = json.loads(message.data)
            waiting = self._waiting.pop(data.get("id"), None) if "id" in data else None
            if waiting is not None:
                if not waiting.done():
                    waiting.set_result(data)
            elif "method" in data:
                self._event(data)
        for waiting in self._waiting.values():
            if not waiting.done():
                waiting.set_result({"error": {"message": "the browser closed"}})
        self._waiting.clear()
        for page in list(self._pages.values()):
            page.gone()
        self._pages.clear()

    def _event(self, data: dict[str, Any]) -> None:
        method, params = data["method"], data.get("params") or {}
        if method == "Target.targetCreated":
            # A link that wants a window of its own opens on the screen it came from.
            info = params.get("targetInfo") or {}
            opener = next((p for p in self._pages.values() if p.target == info.get("openerId")), None)
            if opener is not None and info.get("type") == "page":
                opener.later(self._take_popup(opener, info))
            return
        page = self._pages.get(data.get("sessionId") or "")
        if page is not None:
            page.event(method, params)

    async def _take_popup(self, opener: Page, info: dict[str, Any]) -> None:
        url = str(info.get("url") or "")
        for _ in range(20):
            if url and url != "about:blank":
                break
            await asyncio.sleep(0.1)
            found = await self.call("Target.getTargetInfo", {"targetId": info["targetId"]})
            url = str((found.get("targetInfo") or {}).get("url") or "")
        with contextlib.suppress(BrowserProblem):
            await self.call("Target.closeTarget", {"targetId": info["targetId"]})
        if url.startswith(("http://", "https://")):
            await opener.call("Page.navigate", {"url": url})

    async def call(self, method: str, params: dict[str, Any] | None = None, session: str | None = None,
                   timeout: float = 20) -> dict[str, Any]:
        if self._ws is None or self._ws.closed:
            raise BrowserProblem("The browser for the screens is not running.")
        self._count += 1
        number = self._count
        waiting: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._waiting[number] = waiting
        message: dict[str, Any] = {"id": number, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        try:
            await self._ws.send_str(json.dumps(message))
            answer = await asyncio.wait_for(waiting, timeout)
        except TimeoutError:
            raise BrowserProblem("The page did not answer in time.") from None
        except (ConnectionError, RuntimeError) as exc:
            raise BrowserProblem("The browser for the screens stopped.") from exc
        finally:
            self._waiting.pop(number, None)
        if "error" in answer:
            raise BrowserProblem(str((answer["error"] or {}).get("message") or "The page refused that."))
        return answer.get("result") or {}

    async def open(self) -> Page:
        await self._start()
        made = await self.call("Target.createTarget", {
            "url": "about:blank", "width": WIDTH, "height": HEIGHT,
            "newWindow": True,  # a tab behind another one is never painted
        })
        attached = await self.call("Target.attachToTarget", {"targetId": made["targetId"], "flatten": True})
        page = Page(self, made["targetId"], attached["sessionId"])
        self._pages[page.session] = page
        await page.prepare()
        return page

    async def close(self, page: Page) -> None:
        self._pages.pop(page.session, None)
        page.gone()
        with contextlib.suppress(BrowserProblem):
            await self.call("Target.closeTarget", {"targetId": page.target}, timeout=5)
        if not self._pages:
            await self.stop()


_KEYS = {
    "Enter": (13, "\r"), "Tab": (9, ""), "Escape": (27, ""), "Backspace": (8, ""), "Delete": (46, ""), "Space": (32, " "),
    "ArrowLeft": (37, ""), "ArrowUp": (38, ""), "ArrowRight": (39, ""), "ArrowDown": (40, ""),
    "Home": (36, ""), "End": (35, ""), "PageUp": (33, ""), "PageDown": (34, ""), "Shift": (16, ""), "Control": (17, ""), "Alt": (18, ""),
}

_LOOK = """(() => {
  const refs = window.__specterRefs = [], out = [];
  const words = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.title || e.alt || e.name || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  for (const e of document.querySelectorAll('a[href],button,input,select,textarea,summary,canvas,[role=button],[role=link],[role=tab],[role=checkbox],[contenteditable=true],[onclick]')) {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width < 4 || r.height < 4 || s.visibility === 'hidden' || s.display === 'none' || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    if (e.type === 'hidden') continue;
    refs.push(e);
    const secret = e.type === 'password';
    out.push({ ref: refs.length, kind: e.tagName.toLowerCase() + (e.type && e.tagName === 'INPUT' ? ':' + e.type : ''), text: secret ? '' : words(e), ...(e.disabled ? { disabled: true } : {}) });
    if (out.length >= 60) break;
  }
  const text = (document.body ? document.body.innerText : '').trim().replace(/\\n{3,}/g, '\\n\\n');
  return { title: document.title, url: location.href, text: text.slice(0, 3500), more: Math.max(0, text.length - 3500), elements: out,
    scroll: { at: Math.round(scrollY), of: Math.max(0, document.documentElement.scrollHeight - innerHeight) } };
})()"""


class Page:
    """One page and what is on it."""

    def __init__(self, browser: Browser, target: str, session: str) -> None:
        self.browser, self.target, self.session = browser, target, session
        self.url, self.title, self.loading = "about:blank", "", False
        self.closed = False
        self.problems: deque[str] = deque(maxlen=12)
        self.frame: bytes | None = None
        self.on_frame: Callable[[bytes], None] = lambda _frame: None
        self.on_change: Callable[[], None] = lambda: None
        #: May the page be here? Asked about every place it ends up, however it got there.
        self.may_visit: Callable[[str], bool] = lambda _url: True
        self.refused = ""
        self._fps = 0.0
        self._casting = False
        self._resting = False
        self._fresh = False
        self._turn = 0.0
        self._tasks: set[asyncio.Task[Any]] = set()
        self._loaded = asyncio.Event()

    def call(self, method: str, params: dict[str, Any] | None = None, timeout: float = 20) -> Awaitable[dict[str, Any]]:
        return self.browser.call(method, params, self.session, timeout)

    def later(self, work: Awaitable[Any]) -> None:
        async def run() -> None:
            with contextlib.suppress(BrowserProblem):
                await work

        task = asyncio.ensure_future(run())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def gone(self) -> None:
        if self.closed:
            return
        self.closed = True
        self._loaded.set()
        for task in self._tasks:
            task.cancel()
        self.on_change()

    async def prepare(self) -> None:
        await self.call("Page.enable")
        await self.call("Runtime.enable")
        await self.call("Emulation.setDeviceMetricsOverride", {"width": WIDTH, "height": HEIGHT, "deviceScaleFactor": 1, "mobile": False})
        await self.call("Emulation.setFocusEmulationEnabled", {"enabled": True})

    # -- what happens on it -----------------------------------------------------------------

    def event(self, method: str, params: dict[str, Any]) -> None:
        if method == "Page.screencastFrame":
            self.later(self._show(params))
        elif method == "Page.frameNavigated":
            frame = params.get("frame") or {}
            if frame.get("parentId"):
                return
            url = str(frame.get("url") or "")
            if frame.get("unreachableUrl"):
                url = str(frame["unreachableUrl"])
            if not self.may_visit(url):
                self.refused = url
                self.later(self.call("Page.navigate", {"url": "about:blank"}))
                return
            self.url, self.title = url, ""
            # Another page can mean another process, and the pictures would still come from the old one.
            self._fresh = False
            if self._casting:
                self.later(self._cast_again())
            self.on_change()
        elif method == "Page.navigatedWithinDocument":
            self.url = str(params.get("url") or self.url)
            self.on_change()
        elif method == "Page.frameStartedLoading":
            self._loaded.clear()
            self.loading = True
            self.on_change()
        elif method in ("Page.loadEventFired", "Page.frameStoppedLoading"):
            self.loading = False
            self._loaded.set()
            self.later(self._read_title())
            self.later(self._make_sure())
        elif method == "Page.javascriptDialogOpening":
            self.problems.append(f"The page said: {str(params.get('message') or '')[:200]}")
            self.later(self.call("Page.handleJavaScriptDialog", {"accept": params.get("type") == "alert"}))
        elif method == "Runtime.exceptionThrown":
            detail = params.get("exceptionDetails") or {}
            said = (detail.get("exception") or {}).get("description") or detail.get("text") or "error"
            self.problems.append(f"Error: {str(said).splitlines()[0][:300]} (line {int(detail.get('lineNumber') or 0) + 1})")
        elif method == "Runtime.consoleAPICalled" and params.get("type") in ("error", "warning", "assert"):
            said = " ".join(str(a.get("value", a.get("description", ""))) for a in params.get("args") or [])
            self.problems.append(f"Console {params['type']}: {said[:300]}")
        elif method == "Inspector.targetCrashed":
            self.problems.append("The page crashed.")
            self.gone()

    async def _read_title(self) -> None:
        found = await self.call("Runtime.evaluate", {"expression": "document.title", "returnByValue": True})
        self.title = str((found.get("result") or {}).get("value") or "")[:120]
        self.on_change()

    async def _show(self, params: dict[str, Any]) -> None:
        self._fresh = True
        self.frame = base64.b64decode(params["data"])
        self.on_frame(self.frame)
        # The next picture only comes once this one is acknowledged, which sets the pace.
        if self._fps > 0:
            # Several can be on their way at once, so each takes a turn of its own.
            now = time.monotonic()
            self._turn = max(now, self._turn + 1 / self._fps)
            await asyncio.sleep(min(self._turn - now, 2))
        await self.call("Page.screencastFrameAck", {"sessionId": params["sessionId"]})

    async def cast(self, fps: float) -> None:
        """Send pictures while anyone watches, as many as they need."""
        if fps > self._fps:
            self._turn = 0.0
        self._fps = fps
        if fps > 0 and not self._casting:
            self._casting = True
            await self._start_cast()
            self.later(self._make_sure())
        elif fps <= 0 and self._casting:
            self._casting = False
            await self.call("Page.stopScreencast")

    async def _start_cast(self) -> None:
        await self.call("Page.startScreencast", {"format": "jpeg", "quality": 72, "maxWidth": WIDTH, "maxHeight": HEIGHT, "everyNthFrame": 1})

    async def _make_sure(self) -> None:
        """A page that never changes can be done before the pictures start. Then take one by hand."""
        await asyncio.sleep(0.6)
        if self._casting and not self._fresh:
            shot = await self.call("Page.captureScreenshot", {"format": "jpeg", "quality": 72})
            if not self._fresh:
                self.frame = base64.b64decode(shot["data"])
                self.on_frame(self.frame)

    async def _cast_again(self) -> None:
        await self.call("Page.stopScreencast")
        if self._casting:
            await self._start_cast()

    async def rest(self, on: bool) -> None:
        """Stand still while no window is open to see it. A game left running costs power all night."""
        if on != self._resting:
            self._resting = on
            # A page that believes it is being looked at does not freeze.
            await self.call("Emulation.setFocusEmulationEnabled", {"enabled": not on})
            await self.call("Page.setWebLifecycleState", {"state": "frozen" if on else "active"})

    # -- using it ---------------------------------------------------------------------------

    async def go(self, url: str) -> None:
        self.refused = ""
        self.problems.clear()
        self._loaded.clear()
        result = await self.call("Page.navigate", {"url": url}, timeout=30)
        if result.get("errorText") and result["errorText"] != "net::ERR_ABORTED":
            raise BrowserProblem(f"{url} could not be opened: {str(result['errorText']).replace('net::', '')}")

    async def settled(self, seconds: float = 8) -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._loaded.wait(), seconds)
        await asyncio.sleep(0.25)

    async def step(self, by: int) -> None:
        past = await self.call("Page.getNavigationHistory")
        at = int(past["currentIndex"]) + by
        if 0 <= at < len(past["entries"]):
            await self.call("Page.navigateToHistoryEntry", {"entryId": past["entries"][at]["id"]})

    async def reload(self) -> None:
        self.problems.clear()
        self._loaded.clear()
        await self.call("Page.reload", {"ignoreCache": True})

    async def look(self) -> dict[str, Any]:
        found = await self.call("Runtime.evaluate", {"expression": _LOOK, "returnByValue": True})
        return dict((found.get("result") or {}).get("value") or {})

    async def picture(self) -> str:
        shot = await self.call("Page.captureScreenshot", {"format": "jpeg", "quality": 70})
        return f"data:image/jpeg;base64,{shot['data']}"

    async def where(self, ref: int) -> tuple[float, float]:
        script = (
            f"(() => {{ const e = (window.__specterRefs || [])[{int(ref) - 1}]; if (!e || !e.isConnected) return null;"
            " e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect();"
            " return [r.left + r.width / 2, r.top + r.height / 2]; })()"
        )
        found = await self.call("Runtime.evaluate", {"expression": script, "returnByValue": True})
        spot = (found.get("result") or {}).get("value")
        if not spot:
            raise BrowserProblem(f"There is no number {ref} on the page any more. Look at it again first.")
        return float(spot[0]), float(spot[1])

    async def click(self, x: float, y: float) -> None:
        for kind in ("mouseMoved", "mousePressed", "mouseReleased"):
            await self.mouse(kind, x, y, "none" if kind == "mouseMoved" else "left", 0 if kind == "mouseMoved" else 1)

    async def mouse(self, kind: str, x: float, y: float, button: str = "none", clicks: int = 0, *,
                    dx: float = 0, dy: float = 0, modifiers: int = 0, buttons: int = 0) -> None:
        params: dict[str, Any] = {"type": kind, "x": x, "y": y, "button": button, "clickCount": clicks, "modifiers": modifiers, "buttons": buttons}
        if kind == "mouseWheel":
            params.update(deltaX=dx, deltaY=dy)
        await self.call("Input.dispatchMouseEvent", params)

    async def write(self, text: str) -> None:
        await self.call("Input.insertText", {"text": text})

    async def key(self, kind: str, key: str, code: str = "", number: int = 0, modifiers: int = 0, text: str = "") -> None:
        params: dict[str, Any] = {"type": kind, "key": key, "code": code, "windowsVirtualKeyCode": number, "modifiers": modifiers}
        if text and kind == "keyDown":
            params["text"] = text
        await self.call("Input.dispatchKeyEvent", params)

    async def press(self, name: str, seconds: float = 0) -> None:
        if name in _KEYS:
            number, text = _KEYS[name]
            key, code = (" ", "Space") if name == "Space" else (name, name)
        elif len(name) == 1:
            key, text = name, name
            code = f"Key{name.upper()}" if name.isalpha() else f"Digit{name}" if name.isdigit() else ""
            number = ord(name.upper())
        else:
            raise BrowserProblem(f"There is no key called {name}. Use names such as Enter, Space, ArrowLeft, or one letter.")
        await self.key("keyDown", key, code, number, text=text)
        await asyncio.sleep(max(0.03, min(5.0, seconds)))
        await self.key("keyUp", key, code, number)
