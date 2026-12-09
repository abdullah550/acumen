"""The Python portfolio engine must give the website's numbers.

``tests/fixtures/desk_golden.json`` holds what the JavaScript engine computes (``web/test/desk-golden.mjs`` writes it, and a JavaScript test keeps it
current). Every figure in it has to be reproduced here, so the report on the command line and the Risk Desk in the browser cannot disagree.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any

import pytest

from acumen.desk import portfolio as P

GOLDEN = Path(__file__).parent / "fixtures" / "desk_golden.json"
TOL = 1e-9


def snake(key: str) -> str:
    return re.sub(r"[A-Z]", lambda m: "_" + m.group(0).lower(), key)


def differences(expected: Any, actual: Any, where: str = "golden") -> list[str]:
    """Every place ``actual`` (Python) departs from ``expected`` (what JavaScript wrote). Fields JavaScript named in camelCase are snake_case here."""
    if expected is None:  # JSON has no Infinity or NaN: JavaScript wrote null for them
        ok = actual is None or (isinstance(actual, float) and not math.isfinite(actual))
        return [] if ok else [f"{where}: expected null, got {actual!r}"]
    if isinstance(expected, bool):
        return [] if actual is expected else [f"{where}: expected {expected}, got {actual!r}"]
    if isinstance(expected, (int, float)):
        if isinstance(actual, bool) or not isinstance(actual, (int, float)):
            return [f"{where}: expected {expected}, got {actual!r}"]
        close = math.isclose(expected, actual, rel_tol=TOL, abs_tol=TOL)
        return [] if close else [f"{where}: expected {expected!r}, got {actual!r}"]
    if isinstance(expected, list):
        if not isinstance(actual, (list, tuple)) or len(actual) != len(expected):
            return [f"{where}: expected a list of {len(expected)}, got {actual!r:.80}"]
        out: list[str] = []
        for i, (e, a) in enumerate(zip(expected, actual)):
            out += differences(e, a, f"{where}[{i}]")
        return out
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return [f"{where}: expected a record, got {actual!r:.80}"]
        out = []
        for k, e in expected.items():
            key = k if k in actual else snake(k)
            if key not in actual:
                out.append(f"{where}.{k}: missing")
                continue
            out += differences(e, actual[key], f"{where}.{k}")
        return out
    return [] if expected == actual else [f"{where}: expected {expected!r}, got {actual!r}"]


def compute(model_json: dict[str, Any], scenarios: list[dict[str, Any]], inputs: dict[str, Any]) -> dict[str, Any]:
    """What ``runCase`` in web/test/desk-golden.mjs computes, with this module's functions."""
    model = P.index_model(model_json)
    prices, rows = inputs.get("prices") or {}, inputs.get("rows") or {}
    pf = P.build_portfolio(inputs["lots"], inputs["cash"], model, price_of=prices.get, row_of=rows.get)
    rules = P.resolve_limits(inputs["defaults"], inputs["mine"])
    part = inputs["participation"]
    risk, risk10 = P.portfolio_risk(model, pf, 1), P.portfolio_risk(model, pf, 10)
    return {
        "portfolio": pf, "risk": risk, "risk10": risk10,
        "stress": [P.stress_test(model, pf, sc) for sc in scenarios],
        "stress5": P.stress_test(model, pf, scenarios[0], horizon=5),
        "replays": [P.replay_test(model, pf, rp) for rp in model_json["scen"]["replays"]],
        "reverse": [P.reverse_stress(model, pf, x) for x in (10, 25)],
        "liquidity": [P.liquidity(pf, part), P.liquidity(pf, 10, 0.5)],
        "sectors": P.sector_weights(pf),
        "rules": rules,
        "evaluate": P.evaluate(model, pf, rules, part),
        "evaluate_given": P.evaluate(model, pf, rules, part, risk=risk10, crash=12.5),
    }


@pytest.fixture(scope="module")
def golden() -> dict[str, Any]:
    return json.loads(GOLDEN.read_text())


def test_python_reproduces_every_golden_number(golden):
    problems: list[str] = []
    for case in golden["cases"]:
        got = compute(golden["model"], golden["scenarios"], case["inputs"])
        problems += [f"[{case['name']}] {p}" for p in differences(case["expected"], got, "")]
    assert not problems, f"{len(problems)} differences from the JavaScript engine, first ones:\n" + "\n".join(problems[:15])


def test_the_comparison_notices_a_difference(golden):
    """A parity test that cannot fail proves nothing: nudge one number and one field and require both to be reported."""
    case = golden["cases"][0]
    got = compute(golden["model"], golden["scenarios"], case["inputs"])
    got["risk"]["vol"] *= 1.001
    del got["sectors"][0]["sec"]
    found = differences(case["expected"], got, "")
    assert any(".risk.vol" in f for f in found) and any("sec: missing" in f for f in found)


# ---------------------------------------------------------------------------------------------- independent of the golden file
@pytest.fixture(scope="module")
def typical(golden):
    case = golden["cases"][0]
    model = P.index_model(golden["model"])
    pf = P.build_portfolio(case["inputs"]["lots"], case["inputs"]["cash"], model)
    return model, pf


def test_valuation_by_hand(typical):
    _, pf = typical
    # 150,000 AAA at 100, 20,000 BBB at 200, 150,000 CCC at 50, 8,000 DDD at 400, and 750,000 in cash
    assert pf["invested"] == 15_000_000 + 4_000_000 + 7_500_000 + 3_200_000
    assert pf["nav"] == 30_450_000 and pf["cash"] == 750_000
    assert [p["sym"] for p in pf["positions"]] == ["AAA", "CCC", "BBB", "DDD"]  # largest first
    aaa = pf["positions"][0]
    assert aaa["qty"] == 150_000 and aaa["w"] == pytest.approx(15_000_000 / 30_450_000)
    assert aaa["cost"] == pytest.approx((100_000 * 90 + 50_000 * 110) / 150_000) and aaa["first"] == "2024-11-02"
    assert aaa["pl"] == pytest.approx(15_000_000 - (9_000_000 + 5_500_000))
    assert sum(p["w"] for p in pf["positions"]) + pf["cash_w"] == pytest.approx(1)


def test_what_is_not_a_holding_is_left_out_or_reported():
    model = P.index_model({"ready": True, "shares": [], "factors": {"names": ["M", "X"], "cov": [[1, 0], [0, 1]]}, "model": {}})
    pf = P.build_portfolio([{"sym": "zzz", "qty": 10, "cost": 1}, {"sym": "", "qty": 5}, {"sym": "AAA", "qty": 0}], -5, model)
    assert pf["positions"] == [] and pf["unknown"] == [{"sym": "ZZZ", "qty": 10.0}]
    assert pf["cash"] == 0 and pf["nav"] == 0 and pf["cash_w"] == 0
    assert P.index_model(None) is None and P.index_model({"ready": False}) is None


def test_a_share_that_does_not_trade_takes_forever_to_sell(golden):
    case = golden["cases"][1]
    model = P.index_model(golden["model"])
    rows = case["inputs"]["rows"]
    pf = P.build_portfolio(case["inputs"]["lots"], case["inputs"]["cash"], model, row_of=rows.get)
    liq = P.liquidity(pf, 20)
    yyy = next(r for r in liq["rows"] if r["sym"] == "YYY")
    assert yyy["days"] == math.inf and liq["worst"] == math.inf
    ev = P.evaluate(model, pf, P.resolve_limits(case["inputs"]["defaults"], {}), 20)
    slow = next(r for r in ev["results"] if r["id"] == "max_days_to_sell")
    assert slow["value"] == 1e9 and slow["status"] == "breach" and slow["at"] == "YYY"


def test_status_edges():
    assert P.status_of("max", 10, 10) == "warn" and P.status_of("max", 10.0000000001, 10) == "warn"  # inside the 1e-9 slack
    assert P.status_of("max", 10.001, 10) == "breach" and P.status_of("max", 8.9, 10) == "ok" and P.status_of("max", 9, 10) == "warn"
    assert P.status_of("min", 5, 5) == "warn" and P.status_of("min", 4.9, 5) == "breach" and P.status_of("min", 6, 5) == "ok"
    assert P.status_of("max", None, 10) == "off" and P.status_of("max", 1, math.inf) == "off" and P.status_of("max", math.nan, 10) == "off"
    assert P.status_of("max", True, 10) == "off"  # a true/false is not a measurement


def test_the_limits_in_force():
    r = P.resolve_limits({"max_position_pct": 12, "warn_at": 0.8}, {"limits": {"max_position_pct": 20, "max_beta": None, "min_positions": "3", "max_vol_pct": 18}, "off": {"max_beta": True}, "blocked": ["abc", "Xyz"]})
    assert r["limits"]["max_position_pct"] == 20 and r["limits"]["max_vol_pct"] == 18 and r["limits"]["warn_at"] == 0.8
    assert r["limits"]["max_beta"] == P.FALLBACK["max_beta"] and r["limits"]["min_positions"] == P.FALLBACK["min_positions"]  # not numbers: ignored
    assert r["off"] == {"max_beta": True} and r["blocked"] == ["ABC", "XYZ"]
    assert P.resolve_limits(None, None)["limits"] == P.FALLBACK


def test_every_rule_is_checked_once_and_an_excluded_share_is_a_breach(golden):
    case = golden["cases"][3]
    model = P.index_model(golden["model"])
    pf = P.build_portfolio(case["inputs"]["lots"], case["inputs"]["cash"], model)
    ev = P.evaluate(model, pf, P.resolve_limits(case["inputs"]["defaults"], case["inputs"]["mine"]), 35)
    ids = [r["id"] for r in ev["results"]]
    assert ids == [r["id"] for r in P.RULES] + ["blocked"] and len(set(ids)) == len(ids)
    blocked = ev["results"][-1]
    assert blocked["status"] == "breach" and [i["label"] for i in blocked["items"]] == ["CCC"]
    assert next(r for r in ev["results"] if r["id"] == "max_vol_pct")["status"] == "off"  # switched off, value kept
    assert ev["summary"] == {"breach": sum(r["status"] == "breach" for r in ev["results"]), "warn": sum(r["status"] == "warn" for r in ev["results"]), "ok": sum(r["status"] == "ok" for r in ev["results"])}


def test_the_empty_portfolio_has_nothing_to_check(golden):
    case = golden["cases"][2]
    model = P.index_model(golden["model"])
    pf = P.build_portfolio([], case["inputs"]["cash"], model)
    assert P.evaluate(model, pf, P.resolve_limits(None, None))["empty"] is True
    risk = P.portfolio_risk(model, pf)
    assert risk["sd"] == 0 and risk["hist"] is None and risk["eff_n"] is None and risk["div_ratio"] is None and risk["pairs"] == []


def test_the_rate_shock_is_an_assumption_the_model_states(typical):
    model, pf = typical
    moves = {r["sym"]: r["move"] for r in P.stress_test(model, pf, {"mkt": None, "fx": None, "rate": 3})["rows"]}
    # fixture: every share falls 2.0 per point of rate (valuation_pct_per_pp) times rv=1; the banks gain their own rs = 2.5 per point back
    assert moves["CCC"] == pytest.approx(-6.0) and moves["AAA"] == pytest.approx(3 * (-2.0 + 2.5))


def test_sums_are_added_in_the_order_javascript_adds_them():
    """sum() compensates for rounding since Python 3.12, so a plain loop is used: the two sums below differ in the last place."""
    row, vec = [1.0, 1e-16, 1e-16], [1.0, 1.0, 1.0]
    assert P._dot(row, vec) == 1.0 and sum(a * b for a, b in zip(row, vec)) != 1.0
