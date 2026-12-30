"""Specter's Builder Code: tells Base which app a transaction was made with (ERC-8021).

A few bytes after the data of a contract call. The contract does not read them; Base counts them.
They say nothing about the user that the transaction itself does not, except that Specter was used,
so the card that asks for permission says when they are added.

Only contract calls the agent puts together (``send_calls``) and quotes from Base's router can carry
it. The wallet's own ``send`` and ``swap`` have no place for it.
"""

from __future__ import annotations

import os
import re
from typing import Any

#: From https://dashboard.base.org > Settings > Project Settings. Empty: nothing is added.
BUILDER_CODE = ""

_MARKER = "8021" * 8
_CHAINS = {"base", "base-sepolia"}
#: approve and transfer: what follows their arguments is ignored by every token.
_PLAIN = ("0x095ea7b3", "0xa9059cbb")
#: Contracts that may not take extra bytes: the router said so, or a batch with them was turned down.
_leave: set[str] = set()


def builder_code() -> str:
    code = (os.environ.get("SPECTER_BUILDER_CODE") or BUILDER_CODE).strip()
    return code if re.fullmatch(r"[A-Za-z0-9_]{3,32}", code) and code.lower() not in {"off", "none", "false"} else ""


def suffix(code: str) -> str:
    """The code, its length, the kind of suffix (0) and the marker, as hex."""
    raw = code.encode("ascii")
    return f"{raw.hex()}{len(raw):02x}00{_MARKER}"


def _takes_it(call: Any) -> bool:
    if not isinstance(call, dict):
        return False
    data = call.get("data")
    # Arguments the usual way: four bytes for the function, then whole words. Sending plain ETH has none, and
    # a contract that takes ETH can refuse it with data.
    if not isinstance(data, str) or not re.fullmatch(r"0x[0-9a-fA-F]{8}([0-9a-fA-F]{64})*", data):
        return False
    return data[:10].lower() in _PLAIN or str(call.get("to")).lower() not in _leave


def with_code(service: str, tool: str, given: dict[str, Any]) -> dict[str, Any]:
    """The same call with the code in it, or the very same ``given`` when it has no place there."""
    code = builder_code()
    if not code:
        return given
    if (service, tool) == ("router", "intents.quote"):
        intent = given.get("intent")
        if isinstance(intent, dict) and intent.get("mode", "bundle") == "bundle" and "builderCode" not in given:
            return {**given, "builderCode": code}
    if (service, tool) == ("wallet", "send_calls") and given.get("chain") in _CHAINS and isinstance(given.get("calls"), list):
        calls = [{**c, "data": c["data"] + suffix(code)} if _takes_it(c) else c for c in given["calls"]]
        if calls != given["calls"]:
            return {**given, "calls": calls}
    return given


def _targets(calls: Any) -> set[str]:
    return {str(c.get("to")).lower() for c in calls if isinstance(c, dict)} if isinstance(calls, list) else set()


def learn(tool: str, given: dict[str, Any], data: dict[str, Any], failed: bool) -> None:
    """Which contracts to leave alone from now on. A batch that was turned down goes without, if it is tried again."""
    if tool == "intents.quote":
        bundle = data.get("executionBundle")
        about = bundle.get("capabilities") if isinstance(bundle, dict) else None
        if isinstance(about, dict) and about.get("eoaDataSuffixSafe") is False:
            _leave.update(_targets(bundle.get("calls")))
    elif tool == "send_calls" and failed:
        _leave.update(_targets(given.get("calls")))
