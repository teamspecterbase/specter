"""Motion service: plays an engine's output in real time and streams it to world clients.

One WebSocket endpoint serves both kinds of client:

- world clients (Godot) receive ``hello`` once, then ``frame`` messages at the
  engine's frame rate, plus ``intent`` whenever the body's intent changes.
- controllers (the being, test scripts) send ``intent`` messages.

Any client may do both. ``GET /health`` reports status; ``POST /intent`` takes
the same JSON as the WebSocket message, for quick tests with curl.
"""

from __future__ import annotations

import asyncio
import collections
import json
import logging
import time
from dataclasses import asdict

import numpy as np
from aiohttp import WSMsgType, web

from .engines import Engine, Intent

log = logging.getLogger("specter_motion.server")


class MotionService:
    def __init__(self, engine: Engine, buffer_seconds: float = 0.5, replan_margin: int | None = None) -> None:
        self.engine = engine
        self.fps = engine.fps
        self.min_buffer = max(1, int(buffer_seconds * self.fps))
        patch = int(getattr(engine, "patch", 1))
        self.replan_margin = replan_margin if replan_margin is not None else max(patch, 6)
        self.queue: collections.deque = collections.deque()
        self.clients: dict[web.WebSocketResponse, "_Client"] = {}
        self.intent = Intent()
        self.frame_index = 0
        self.underruns = 0
        self._showing: str | None = None
        self._lock = asyncio.Lock()
        self._gen_ms: collections.deque = collections.deque(maxlen=50)
        self._tasks: list[asyncio.Task] = []

    # -- control ---------------------------------------------------------------
    async def set_intent(self, data: dict) -> Intent:
        target = data.get("target")
        look_at = data.get("look_at")
        intent = Intent(
            prompt=str(data.get("prompt", self.intent.prompt))[:300],
            target=(float(target[0]), float(target[1])) if target else None,
            look_at=tuple(float(v) for v in look_at) if look_at else None,
        )
        # Encoding a new prompt takes time; do it before touching playback.
        await asyncio.to_thread(self.engine.prepare, intent.prompt)
        async with self._lock:
            self.intent = intent
            await asyncio.to_thread(self.engine.set_intent, intent)
            # Throw away buffered frames beyond a small margin so the change shows up quickly.
            drop = len(self.queue) - self._margin()
            if drop > 0:
                dropped = self.engine.drop_tail(drop)
                for _ in range(min(dropped, len(self.queue))):
                    self.queue.pop()
        log.info("intent: %s", intent)
        await self.broadcast({"type": "intent", **asdict(intent)})
        return intent

    def _margin(self) -> int:
        """Frames that must stay queued so playback outlasts the next generation."""
        recent = list(self._gen_ms)[-10:]
        worst = max(recent) if recent else 0.0
        return max(self.replan_margin, min(int(self.fps), int(worst / 1000 * self.fps) + 5))

    # -- loops -----------------------------------------------------------------
    async def _producer(self) -> None:
        while True:
            if len(self.queue) < max(self.min_buffer, 2 * self._margin()):
                async with self._lock:
                    t0 = time.perf_counter()
                    window = await asyncio.to_thread(self.engine.next_window)
                    self._gen_ms.append((time.perf_counter() - t0) * 1000)
                    labels = window.labels or [None] * len(window.roots)
                    for root, rot, label in zip(window.roots, window.rotations, labels):
                        self.queue.append((root, rot, label))
            else:
                await asyncio.sleep(0.25 / self.fps)

    async def _player(self) -> None:
        period = 1.0 / self.fps
        next_t = time.perf_counter()
        while True:
            next_t += period
            if not self.queue and self.frame_index:
                self.underruns += 1  # the body holds still for this frame
            if self.queue:
                root, rot, label = self.queue.popleft()
                self.frame_index += 1
                if label is not None and label != self._showing:
                    # The engine knows what this frame shows (e.g. a replayed clip): tell clients
                    # when it changes, in step with the frames themselves.
                    self._showing = label
                    await self.broadcast({"type": "showing", "label": label})
                await self.broadcast(
                    {
                        "type": "frame",
                        "i": self.frame_index,
                        "root": np.round(root, 4).tolist(),
                        "rot": np.round(rot, 5).tolist(),
                    }
                )
            delay = next_t - time.perf_counter()
            if delay < -0.5:  # fell far behind (debugger, sleep): resync instead of bursting
                next_t = time.perf_counter()
            await asyncio.sleep(max(0.0, delay))

    async def broadcast(self, msg: dict) -> None:
        """Queue a message for every client without waiting on any of them."""
        if not self.clients:
            return
        data = json.dumps(msg, separators=(",", ":"))
        is_frame = msg.get("type") == "frame"
        for client in list(self.clients.values()):
            if is_frame and not client.wants_frames:
                continue
            client.offer(data, droppable=is_frame)

    # -- http ------------------------------------------------------------------
    def hello(self) -> dict:
        return {"type": "hello", "engine": self.engine.kind, "fps": self.fps, **self.engine.skeleton.describe(), "intent": asdict(self.intent)}

    @staticmethod
    def _no_web_pages(request: web.Request) -> None:
        """The workstation connects here without an Origin. Only a web page sends one, and it has no business here."""
        if request.headers.get("Origin"):
            raise web.HTTPForbidden()

    async def ws_handler(self, request: web.Request) -> web.WebSocketResponse:
        self._no_web_pages(request)
        ws = web.WebSocketResponse(heartbeat=20)
        await ws.prepare(request)
        await ws.send_str(json.dumps(self.hello()))
        # Controllers that only send intents can connect with ?frames=0.
        client = _Client(ws, wants_frames=request.query.get("frames", "1") != "0")
        self.clients[ws] = client
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(msg.data)
                except json.JSONDecodeError:
                    continue
                if data.get("type") == "intent":
                    await self.set_intent(data)
                elif data.get("type") == "ping":
                    await ws.send_str('{"type":"pong"}')
        finally:
            client.close()
            self.clients.pop(ws, None)
        return ws

    async def http_intent(self, request: web.Request) -> web.Response:
        self._no_web_pages(request)
        intent = await self.set_intent(await request.json())
        return web.json_response({"ok": True, "intent": asdict(intent)})

    async def health(self, _request: web.Request) -> web.Response:
        gen = list(self._gen_ms)
        return web.json_response(
            {
                "ok": True,
                "engine": self.engine.kind,
                "fps": self.fps,
                "buffered_frames": len(self.queue),
                "clients": len(self.clients),
                "frame": self.frame_index,
                "underruns": self.underruns,
                "window_ms_avg": round(sum(gen) / len(gen), 1) if gen else None,
                "intent": asdict(self.intent),
            }
        )

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/", self.ws_handler)
        app.router.add_get("/health", self.health)
        app.router.add_post("/intent", self.http_intent)

        async def start(_app):
            self._tasks = [asyncio.create_task(self._producer()), asyncio.create_task(self._player())]

        async def stop(_app):
            for t in self._tasks:
                t.cancel()

        app.on_startup.append(start)
        app.on_cleanup.append(stop)
        return app


class _Client:
    """One connected client with its own send queue.

    A slow or stalled client only loses its own frames (oldest first); it never
    holds up playback for anyone else. Intent and hello messages are not dropped.
    """

    MAX_QUEUED = 30

    def __init__(self, ws: web.WebSocketResponse, wants_frames: bool = True) -> None:
        self.ws = ws
        self.wants_frames = wants_frames
        self.queue: collections.deque = collections.deque()
        self.ready = asyncio.Event()
        self.dropped = 0
        self.task = asyncio.create_task(self._send_loop())

    def offer(self, data: str, droppable: bool) -> None:
        if droppable and len(self.queue) >= self.MAX_QUEUED:
            for i, (_, can_drop) in enumerate(self.queue):
                if can_drop:
                    del self.queue[i]
                    self.dropped += 1
                    break
        self.queue.append((data, droppable))
        self.ready.set()

    async def _send_loop(self) -> None:
        try:
            while not self.ws.closed:
                await self.ready.wait()
                self.ready.clear()
                while self.queue:
                    data, _ = self.queue.popleft()
                    await self.ws.send_str(data)
        except (ConnectionResetError, asyncio.CancelledError, RuntimeError):
            pass

    def close(self) -> None:
        self.task.cancel()
