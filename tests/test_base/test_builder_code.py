"""The Builder Code goes where it can do no harm, and the user is told."""

from __future__ import annotations

import pytest

from specter.base import builder
from specter.base.builder import learn, suffix, with_code
from specter.base.services import wants_yes

TOKEN, POOL = "0x" + "a1" * 20, "0x" + "b2" * 20
APPROVE = "0x095ea7b3" + "0" * 128
DEPOSIT = "0x6e553f65" + "0" * 128


@pytest.fixture(autouse=True)
def coded(monkeypatch):
    monkeypatch.setenv("SPECTER_BUILDER_CODE", "bc_b7k3p9da")
    monkeypatch.setattr(builder, "_leave", set())


def _batch(*calls, chain="base"):
    return {"chain": chain, "calls": [{"to": to, "value": value, "data": data} for to, value, data in calls]}


def _tagged(given):
    return [c["data"].endswith("8021" * 8) for c in with_code("wallet", "send_calls", given)["calls"]]


def test_the_bytes_are_the_ones_base_reads():
    # Made with Base's own tool: Attribution.toDataSuffix of ox/erc8021.
    assert suffix("bc_b7k3p9da") == "62635f62376b33703964610b0080218021802180218021802180218021"
    assert suffix("baseapp") == "62617365617070070080218021802180218021802180218021"


def test_only_ordinary_contract_calls_on_base_carry_it():
    given = _batch((TOKEN, "0x0", APPROVE), (POOL, "0x0", DEPOSIT))
    before = repr(given)
    assert _tagged(given) == [True, True]
    assert repr(given) == before
    once = with_code("wallet", "send_calls", given)
    assert with_code("wallet", "send_calls", once) is once  # never twice
    for left in (
        _batch((POOL, "0x1", "0x")), _batch((POOL, "0x1", None)), _batch((POOL, "0x0", DEPOSIT + "00")),
        _batch((POOL, "0x0", DEPOSIT), chain="ethereum"), {"chain": "base", "calls": "x"}, {"chain": "base", "calls": [None]},
    ):
        assert with_code("wallet", "send_calls", left) is left
    for tool in ("send", "swap", "sign"):
        same = {"chain": "base", "amount": "5"}
        assert with_code("wallet", tool, same) is same


def test_a_contract_that_may_not_take_it_is_left_alone():
    learn("intents.quote", {}, {"executionBundle": {
        "capabilities": {"eoaDataSuffixSafe": False}, "calls": [{"to": TOKEN, "data": APPROVE}, {"to": POOL, "data": DEPOSIT}],
    }}, False)
    assert _tagged(_batch((TOKEN, "0x0", APPROVE), (POOL.upper().replace("X", "x"), "0x0", DEPOSIT))) == [True, False]


def test_after_a_refusal_it_goes_without():
    given = _batch((POOL, "0x0", DEPOSIT))
    learn("send_calls", given, {}, False)
    assert _tagged(given) == [True]
    learn("send_calls", given, {}, True)
    assert _tagged(given) == [False]


def test_quotes_carry_it_only_where_the_router_takes_it():
    swap = {"intent": {"type": "spot.swap@1"}}
    assert with_code("router", "intents.quote", swap)["builderCode"] == "bc_b7k3p9da"
    for left in ({"intent": {"mode": "quote"}}, {**swap, "builderCode": "bc_other"}, {}):
        assert with_code("router", "intents.quote", left) is left


def test_the_card_says_so(monkeypatch):
    call = {"service": "wallet", "tool": "send_calls", "arguments": _batch((POOL, "0x0", DEPOSIT))}
    assert "bc_b7k3p9da, Specter's builder code" in wants_yes(call)[1]
    for nothing in ("off", "no spaces", "x" * 40):
        monkeypatch.setenv("SPECTER_BUILDER_CODE", nothing)
        assert "builder code" not in wants_yes(call)[1]
