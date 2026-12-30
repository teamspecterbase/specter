"""A wallet service with a sign-in, on this computer. It moves nothing."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
from typing import Any
from urllib.parse import urlencode

from aiohttp import web

TOOLS = [
    ("get_wallets", "List the user's wallets.", {}),
    ("get_portfolio", "Balances.", {"chain": {"type": "string"}}),
    ("send", "Send tokens. Returns an approval link.", {"recipient": {"type": "string"}, "amount": {"type": "string"}, "asset": {"type": "string"}, "chain": {"type": "string"}}),
    ("get_request_status", "Status of a request.", {"requestId": {"type": "string"}}),
    ("send_calls", "A batch of contract calls.", {"chain": {"type": "string"}, "calls": {"type": "array"}}),
    ("brand_new_tool", "Something added later.", {}),
]


class FakeWallet:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.good: set[str] = set()
        self.refresh: set[str] = set()
        self.codes: dict[str, dict[str, str]] = {}
        self.pending = 1  # times a request is still pending
        self.lifetime = 3600
        self.drop_on = ""
        self.refreshed = self.revoked = 0
        self.endpoint_host = ""
        self.deny = False
        self.need_token = True
        self.link = "https://wallet-mcp.coinbase.com/approve/req-1"
        self.url = ""

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/.well-known/oauth-authorization-server", self.about)
        app.router.add_post("/register", self.register)
        app.router.add_get("/authorize", self.authorize)
        app.router.add_post("/token", self.token)
        app.router.add_post("/revoke", self.revoke)
        app.router.add_route("*", "/", self.mcp)
        return app

    async def about(self, request: web.Request) -> web.Response:
        root = f"http://{request.host}"
        return web.json_response({
            "issuer": root, "authorization_endpoint": f"{root}/authorize", "token_endpoint": f"{self.endpoint_host or root}/token",
            "registration_endpoint": f"{root}/register", "revocation_endpoint": f"{root}/revoke",
            "code_challenge_methods_supported": ["S256"], "scopes_supported": ["agent_wallet:transact"],
        })

    async def register(self, request: web.Request) -> web.Response:
        body = await request.json()
        assert all(u.startswith("http://127.0.0.1:") for u in body["redirect_uris"])
        return web.json_response({"client_id": "client-1", **body}, status=201)

    async def authorize(self, request: web.Request) -> web.Response:
        q = request.query
        code = secrets.token_hex(8)
        self.codes[code] = dict(q)
        answer = {"error": "access_denied"} if self.deny else {"code": code}
        raise web.HTTPFound(f"{q['redirect_uri']}?{urlencode({**answer, 'state': q['state']})}")

    def _issue(self) -> web.Response:
        access, refresh = secrets.token_hex(8), secrets.token_hex(8)
        self.good, self.refresh = {access}, {refresh}
        return web.json_response({"access_token": access, "refresh_token": refresh, "token_type": "Bearer", "expires_in": self.lifetime})

    async def token(self, request: web.Request) -> web.Response:
        form = await request.post()
        if form["grant_type"] == "refresh_token":
            if form["refresh_token"] not in self.refresh:
                return web.json_response({"error": "invalid_grant"}, status=400)
            self.refreshed += 1
            return self._issue()
        asked = self.codes.pop(str(form["code"]))
        proof = base64.urlsafe_b64encode(hashlib.sha256(str(form["code_verifier"]).encode()).digest()).rstrip(b"=").decode()
        assert proof == asked["code_challenge"] and form["redirect_uri"] == asked["redirect_uri"]
        return self._issue()

    async def revoke(self, request: web.Request) -> web.Response:
        self.revoked += 1
        self.good.clear()
        return web.Response()

    async def mcp(self, request: web.Request) -> web.StreamResponse:
        if self.need_token and request.headers.get("Authorization", "").removeprefix("Bearer ") not in self.good:
            return web.json_response({"error": "invalid_token"}, status=401)
        if request.method != "POST":
            return web.Response(status=405)
        msg = await request.json()
        if "id" not in msg:
            return web.Response(status=202)
        result: dict[str, Any]
        if msg["method"] == "initialize":
            result = {"protocolVersion": msg["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "fake", "version": "1"}}
        elif msg["method"] == "tools/list":
            result = {"tools": [{"name": n, "description": d, "inputSchema": {"type": "object", "properties": p}} for n, d, p in TOOLS]}
        else:
            name, args = msg["params"]["name"], msg["params"].get("arguments") or {}
            self.calls.append((name, args))
            if name == self.drop_on:
                assert request.transport is not None
                request.transport.close()
                return web.Response()
            result = {"content": [{"type": "text", "text": json.dumps(self.answer(name, args))}]}
        return web.json_response({"jsonrpc": "2.0", "id": msg["id"], "result": result})

    def answer(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "send":
            return {"status": "approval_required", "approvalUrl": self.link, "requestId": "req-1"}
        if name == "get_request_status":
            self.pending -= 1
            return {"requestId": args.get("requestId"), "status": "pending" if self.pending >= 0 else "completed"}
        if name == "get_wallets":
            return {"baseAccount": {"evm": "0x" + "1" * 40}}
        return {"ok": True, "tool": name}
