"""The connection a workstation window watches the screens through."""

from __future__ import annotations

import asyncio
import contextlib
import json

from aiohttp import WSMsgType, web

from specter.screens.hub import ScreenHub, Watcher


async def serve(request: web.Request, hub: ScreenHub) -> web.WebSocketResponse:
    ws = web.WebSocketResponse(heartbeat=30.0, max_msg_size=256 * 1024)
    await ws.prepare(request)
    watcher = Watcher(ws.send_str, ws.send_bytes)
    leave = hub.watch(watcher)
    sending = asyncio.create_task(watcher.run())
    try:
        async for message in ws:
            if message.type is not WSMsgType.TEXT:
                continue
            with contextlib.suppress(ValueError):
                data = json.loads(message.data)
                if isinstance(data, dict):
                    await hub.handle(watcher, data)
    finally:
        leave()
        sending.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await sending
    return ws
