"""Serves what the agent has made in its own folder to the agent's own browser, on this computer only."""

from __future__ import annotations

import mimetypes
from pathlib import Path

from aiohttp import web

# Windows takes these from its registry, where other programs have written all sorts of things.
_TYPES = {
    ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".htm": "text/html",
    ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".glb": "model/gltf-binary",
}


class Preview:
    """One folder, readable at an address of its own."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder.resolve()
        self._runner: web.AppRunner | None = None
        self.origin = ""

    async def start(self) -> None:
        app = web.Application()
        app.router.add_get("/{path:.*}", self._serve)
        self._runner = web.AppRunner(app, access_log=None)
        await self._runner.setup()
        site = web.TCPSite(self._runner, "127.0.0.1", 0)
        await site.start()
        port = self._runner.addresses[0][1]
        self.origin = f"http://127.0.0.1:{port}"

    async def stop(self) -> None:
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None

    async def _serve(self, request: web.Request) -> web.StreamResponse:
        if f"http://{request.host}" != self.origin:
            raise web.HTTPForbidden  # another site's name made to point here
        name = request.match_info["path"]
        if any(part.startswith(".") for part in Path(name).parts):
            raise web.HTTPNotFound
        path = (self.folder / name).resolve()
        if path != self.folder and self.folder not in path.parents:
            raise web.HTTPNotFound
        if path.is_dir():
            path = path / "index.html"
        if not path.is_file():
            raise web.HTTPNotFound
        kind = _TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        return web.FileResponse(path, headers={"Content-Type": kind, "Cache-Control": "no-store"})
