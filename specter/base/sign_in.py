"""Signing in to the wallet: OAuth with PKCE, in the user's own browser.

The user's password or passkey never comes near Specter. What comes back is a pass for this
computer, kept in ``~/.specter/base/wallet.json``, readable by this user only and shared by every
agent here. It is shown to nobody: not to the page, not to the agent, not to the model.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit

import httpx
import structlog
from aiohttp import web

log = structlog.get_logger("specter.base")

WAIT_FOR_USER = 600.0
_CALLBACK = "/wallet/connected"


class SignInProblem(Exception):
    """Something the user can read."""


def store_path() -> Path:
    return Path("~/.specter/base/wallet.json").expanduser()


def _page(title: str, text: str) -> web.Response:
    return web.Response(
        text=f"<!doctype html><meta charset=utf-8><title>{title}</title><body style=\"margin:0;min-height:100vh;display:grid;"
        "place-content:center;text-align:center;background:#0c0d0f;color:#f2f3f5;font:17px/1.5 Inter,system-ui,sans-serif\">"
        f"<h1 style=\"margin:0 0 6px;font-size:24px\">{title}</h1><p style=\"margin:0;color:#a4a8b0\">{text}</p>",
        content_type="text/html", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )


class WalletSignIn:
    def __init__(self, url: str, path: Path | None = None) -> None:
        self.url = url
        self.path = path or store_path()
        self.problem = ""
        self._server: web.AppRunner | None = None
        self._waiting: asyncio.Task[None] | None = None
        self._refreshing = asyncio.Lock()

    # -- what is kept --------------------------------------------------------------------

    def _load(self) -> dict[str, Any]:
        try:
            kept = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        # A pass is only good for the place it came from.
        return kept if isinstance(kept, dict) and kept.get("url") == self.url and kept.get("access") else {}

    def _keep(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
            json.dump(data, f)
        tmp.replace(self.path)

    @property
    def connected(self) -> bool:
        return bool(self._load())

    @property
    def since(self) -> int | None:
        return self._load().get("since")

    @property
    def waiting(self) -> bool:
        return self._waiting is not None and not self._waiting.done()

    # -- the web's side ------------------------------------------------------------------

    def _same_place(self, address: Any) -> str:
        """The server tells where to sign in. It may only name itself."""
        here, there = urlsplit(self.url), urlsplit(str(address or ""))
        if (there.scheme, there.netloc) != (here.scheme, here.netloc):
            raise SignInProblem("The wallet service gave an address that is not its own, so nothing was opened.")
        return str(address)

    async def _about(self, http: httpx.AsyncClient) -> dict[str, Any]:
        root = "{0.scheme}://{0.netloc}".format(urlsplit(self.url))
        answer = await http.get(f"{root}/.well-known/oauth-authorization-server")
        answer.raise_for_status()
        about = answer.json()
        if "S256" not in (about.get("code_challenge_methods_supported") or []):
            raise SignInProblem("The wallet service does not offer a safe way to sign in.")
        for key in ("authorization_endpoint", "token_endpoint", "registration_endpoint"):
            self._same_place(about.get(key))
        return about

    async def begin(self) -> str:
        """The address to open. The rest happens when the user has said yes there."""
        await self.cancel()
        self.problem = ""
        state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
        came: asyncio.Future[dict[str, str]] = asyncio.get_running_loop().create_future()

        async def callback(request: web.Request) -> web.Response:
            if not hmac.compare_digest(request.query.get("state", ""), state) or came.done():
                return _page("Nothing to do here", "Start again from Settings.")
            came.set_result(dict(request.query))
            if request.query.get("code"):
                return _page("Almost there", "You can close this tab and go back to your agent.")
            return _page("Not connected", "You can close this tab.")

        app = web.Application()
        app.router.add_get(_CALLBACK, callback)
        runner = web.AppRunner(app, access_log=None)  # the code would be in the log
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        self._server = runner
        port = runner.addresses[0][1]
        back = f"http://127.0.0.1:{port}{_CALLBACK}"
        try:
            async with httpx.AsyncClient(timeout=20) as http:
                about = await self._about(http)
                scope = " ".join(about.get("scopes_supported") or [])
                signed_up = await http.post(about["registration_endpoint"], json={
                    "client_name": "Specter", "redirect_uris": [back], "token_endpoint_auth_method": "none",
                    "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
                    **({"scope": scope} if scope else {}),
                })
                signed_up.raise_for_status()
                client = str(signed_up.json()["client_id"])
        except (httpx.HTTPError, KeyError, ValueError) as exc:
            await self.cancel()
            log.warning("wallet_sign_in_failed", error=type(exc).__name__)
            raise SignInProblem("The wallet service could not be reached. Check your connection and try again.") from None
        except SignInProblem:
            await self.cancel()
            raise
        self._waiting = asyncio.create_task(self._finish(came, state, verifier, client, back, about), name="wallet-sign-in")
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        page = urlsplit(about["authorization_endpoint"])
        return page._replace(query=urlencode([*parse_qsl(page.query), *{
            "response_type": "code", "client_id": client, "redirect_uri": back, "state": state,
            "code_challenge": challenge, "code_challenge_method": "S256", "resource": self.url,
            **({"scope": scope} if scope else {}),
        }.items()])).geturl()

    async def _finish(self, came: asyncio.Future[dict[str, str]], state: str, verifier: str, client: str, back: str, about: dict[str, Any]) -> None:
        try:
            answer = await asyncio.wait_for(came, WAIT_FOR_USER)
            if not answer.get("code"):
                self.problem = "You did not allow the connection." if answer.get("error") == "access_denied" else "The wallet service said no."
                return
            if answer.get("iss") and answer["iss"] != about.get("issuer"):
                self.problem = "The answer came from somewhere else, so it was not used."
                return
            async with httpx.AsyncClient(timeout=20) as http:
                got = await http.post(about["token_endpoint"], data={
                    "grant_type": "authorization_code", "code": answer["code"], "redirect_uri": back,
                    "client_id": client, "code_verifier": verifier, "resource": self.url,
                })
                got.raise_for_status()
                self._keep(self._pass(got.json(), {
                    "url": self.url, "client": client, "token_endpoint": about["token_endpoint"],
                    "revocation_endpoint": about.get("revocation_endpoint"), "since": int(time.time()),
                }))
            log.info("wallet_connected")
        except TimeoutError:
            self.problem = "Nobody answered in the wallet, so it was not connected."
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("wallet_sign_in_failed", error=type(exc).__name__)
            self.problem = "The wallet service did not finish the sign-in. Try again."
        finally:
            await self._close()

    @staticmethod
    def _pass(token: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
        return {
            **base, "access": str(token["access_token"]), "refresh": token.get("refresh_token") or base.get("refresh"),
            "until": time.time() + float(token["expires_in"]) if token.get("expires_in") else None,
        }

    async def _close(self) -> None:
        server, self._server = self._server, None
        if server is not None:
            await asyncio.sleep(0.3)  # the browser still gets its page
            await server.cleanup()

    async def cancel(self) -> None:
        waiting, self._waiting = self._waiting, None
        if waiting is not None and not waiting.done():
            waiting.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await waiting
        await self._close()

    async def forget(self) -> None:
        """Disconnect: hand the pass back, then drop it. It is dropped even when nobody answers."""
        await self.cancel()
        self.problem = ""
        kept = self._load()
        with contextlib.suppress(OSError):
            self.path.unlink()
        if kept.get("revocation_endpoint"):
            with contextlib.suppress(httpx.HTTPError, SignInProblem):
                async with httpx.AsyncClient(timeout=10) as http:
                    await http.post(self._same_place(kept["revocation_endpoint"]), data={
                        "token": kept.get("refresh") or kept["access"], "client_id": kept["client"],
                    })

    # -- using it ------------------------------------------------------------------------

    async def token(self, *, refused: str = "") -> str:
        """A pass that is good now, or "" when the user has to sign in. ``refused`` is one that just was not."""
        def good(kept: dict[str, Any]) -> bool:
            return bool(kept) and kept["access"] != refused and (not kept.get("until") or kept["until"] - time.time() > 60)

        kept = self._load()
        if not kept or good(kept):
            return kept.get("access", "")
        async with self._refreshing, self._only_one_program():
            kept = self._load()  # another agent may have done it by now, and each renewal ends the one before
            if not kept or good(kept):
                return kept.get("access", "")
            if not kept.get("refresh"):
                self._expired()
                return ""
            async with httpx.AsyncClient(timeout=20) as http:
                got = await http.post(self._same_place(kept["token_endpoint"]), data={
                    "grant_type": "refresh_token", "refresh_token": kept["refresh"], "client_id": kept["client"], "resource": self.url,
                })
            if got.status_code in (400, 401):
                self._expired()
                return ""
            got.raise_for_status()
            kept = self._pass(got.json(), kept)
            self._keep(kept)
            return str(kept["access"])

    def _expired(self) -> None:
        with contextlib.suppress(OSError):
            self.path.unlink()
        self.problem = "The connection to your wallet ended. Connect it again."

    @contextlib.asynccontextmanager
    async def _only_one_program(self) -> Any:
        """Several agents share the pass, each a program of its own."""
        lock = self.path.with_suffix(".lock")
        for _ in range(100):
            try:
                os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                break
            except FileExistsError:
                with contextlib.suppress(OSError):
                    if time.time() - lock.stat().st_mtime > 45:  # left behind by a program that stopped
                        lock.unlink()
                await asyncio.sleep(0.25)
        try:
            yield
        finally:
            with contextlib.suppress(OSError):
                lock.unlink()
