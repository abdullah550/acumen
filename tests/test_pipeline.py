"""The whole analysis on synthetic markets: what the app is told, and above all that nothing is called actionable unless the
evidence behind it says so. One world has trends planted in stocks and forex (the coins are noise), the other has nothing to find."""

from __future__ import annotations

import datetime as dt
import json
import math
import types

import numpy as np
import pytest

from acumen import cli

END = "2026-10-09"
NOW = dt.datetime(2026, 10, 12, 12, 0, tzinfo=dt.timezone.utc)


def build(root, *extra):
    code = cli.main(["-q", "demo", "--out", str(root / "site"), "--days", "1500", "--end", END, "--workers", "2", *extra], env={}, now=NOW)
    assert code == 0
    return load(root / "site")


def strict(text: str):
    def refuse(token):
        raise ValueError(f"{token} is not valid JSON")

    return json.loads(text, parse_constant=refuse)


def load(site):
    meta = strict((site / "meta.json").read_text())
    files = {name: strict((site / path).read_text()) for name, path in meta["files"].items()}
    return types.SimpleNamespace(site=site, meta=meta, files=files, ideas=files["ideas"]["ideas"], pools=files["calibration"]["markets"], overview=files["overview"])


@pytest.fixture(scope="module")
def structured(tmp_path_factory):
    return build(tmp_path_factory.mktemp("structured"))


@pytest.fixture(scope="module")
def noise(tmp_path_factory):
    return build(tmp_path_factory.mktemp("noise"), "--noise")


def pool(world, market, horizon):
    return world.pools[market]["horizons"][horizon]


# ------------------------------------------------------------------------------------------------ what is written
def test_every_file_is_strict_json_and_present(structured):
    meta = structured.meta
    assert meta["demo"] is True and set(meta["markets"]) == {"psx", "fx", "crypto"}
    assert all((structured.site / path).exists() for path in meta["files"].values())
    detail = list((structured.site / "detail").rglob("*.json"))
    assert len(detail) >= 100
    for path in detail[:25]:
        strict(path.read_text())
    assert any("DEMO DATA" in a["text"] for a in structured.overview["alerts"])


def test_bargains_are_for_pakistani_shares_only_and_listed_best_first(structured):
    body, tile = structured.files["bargains"], structured.overview["bargains"]
    assert tile["counts"] == body["counts"] and tile["asof"] == body["asof"]  # the home tile is a short form of the file
    assert body["counts"]["valued"] > 0 and body["counts"]["picks"] == len(body["picks"]) <= 25
    assert all(r["id"].startswith("PSX:") for r in body["picks"] + body["excluded"])
    order = [(-p["tier"], -p["mos_pct"]) for p in body["picks"]]
    assert order == sorted(order)  # best tier first, then the deepest discount
    assert all(p["px"] < p["fair"] and p["mos_pct"] >= p["tier"] for p in body["picks"])
    assert all(e["reasons"] for e in body["excluded"])  # a share that looks cheap but is not listed always says why
    assert body["scope"]["fx"] and body["scope"]["crypto"]  # forex and coins are explained, not silently left out


def test_the_bargains_record_follows_every_listed_share_from_its_first_day(structured):
    body = structured.files["bargains"]
    rec = body["record"]
    assert rec["counts"]["tracked"] == len(rec["rows"]) == body["counts"]["picks"]  # a first run logs every listed share, once
    assert {r["id"] for r in rec["rows"]} == {p["id"] for p in body["picks"]}
    assert rec["verdict"] == ("early" if body["picks"] else "none")  # one day of history says nothing, and the file says so
    assert [h["days"] for h in rec["horizons"]] == [90, 180, 365] and not any(h["ready"] for h in rec["horizons"])
    assert all(r["status"] == "open" and r["days"] == 0 and r["ret_pct"] == 0.0 for r in rec["rows"])  # logged today: nothing has happened yet
    assert len(rec["caveats"]) >= 3 and rec["min_shares"] == 20 and rec["asof"] == body["asof"]


def test_money_flows_are_written_for_pakistan_and_come_with_the_test_of_whether_they_predict(structured):
    body, tile = structured.files["flows"], structured.overview["flows"]
    assert structured.meta["files"]["flows"] == "flows.json" and body["ready"] is True
    assert tile["ready"] and tile["asof"] == body["asof"] and tile["verdict"] == body["backtest"]["verdict"]  # the home tile is a short form of the file
    assert body["counts"]["sectors"] >= 4 and len(body["sectors"]) == body["counts"]["sectors"]
    assert {r["state"] for r in body["sectors"]} <= set(body["states"])
    assert body["report"]["lines"] and body["report"]["week"] == body["weeks"][0]["week"] and len(body["weeks"]) == 1  # a first run saves this week once
    bt = body["backtest"]
    assert len(bt["tests"]) == 11 and sum(t["primary"] for t in bt["tests"]) == 2  # the two tests fixed in advance, nine more
    assert bt["verdict"] in {"supported", "partial", "reversed", "not_shown", "too_short"} and bt["notes"]
    assert body["investor"]["available"] is False and body["investor"]["note"]  # price and volume only, and the file says so
    assert all(c["id"].startswith("PSX:") and c["pillars"] >= 2 for c in body["candidates"])
    assert set(tile["entering"]) <= {r["name"] for r in body["sectors"]} and len(tile["entering"]) <= 3


def test_a_world_with_nothing_to_find_never_shows_the_money_flows_as_a_signal(noise):
    bt = noise.files["flows"]["backtest"]
    assert bt["verdict"] != "supported"  # both fixed tests clearing the bar on pure noise would be a false alarm


def test_the_risk_desk_model_is_published_complete_and_agrees_with_itself(structured):
    risk = structured.files["risk"]
    assert risk["ready"] and risk["version"] == 1 and "risk" in structured.meta["files"]
    desk = structured.overview["desk"]
    assert desk["ready"] and desk["shares"] == len(risk["shares"]) == risk["model"]["n_shares"] and desk["asof"] == risk["asof"]
    f, n = risk["factors"], len(risk["factors"]["names"])
    assert n == risk["model"]["n_factors"] == len(f["kinds"]) == len(f["vol_ann"]) == len(risk["series"]["f"])
    assert f["names"][:2] == ["Market", "USD/PKR"] and f["kinds"][:2] == ["market", "fx"]
    for key in ("cov", "cov_stress"):
        m = np.array(f[key])
        assert m.shape == (n, n) and np.allclose(m, m.T) and np.linalg.eigvalsh(m).min() > -1e-9
    for i in range(n):  # the annual volatility quoted for a factor is its own variance, annualised
        assert f["vol_ann"][i] == pytest.approx(math.sqrt(f["cov"][i][i] * risk["model"]["trading_days"]), abs=0.06)
    ids = [s["id"] for s in risk["shares"]]
    assert len(ids) == len(set(ids)) and all(i.startswith("PSX:") for i in ids)
    assert all(len(s["b"]) == 3 and s["sf"] < n and s["iv"] > 0 and s["vol"] > 0 and len(s["ret"]) == len(risk["windows"]["keys"]) for s in risk["shares"])
    lo, hi = risk["scen"]["ranges"]["mkt"]
    presets = {p["id"]: p for p in risk["scen"]["presets"]}
    assert {"crash10", "crash20", "crash35", "pkr10"} <= set(presets) and all(lo <= p["mkt"] <= hi for p in presets.values() if p["mkt"] is not None)
    assert risk["scen"]["replays"] and all(r["to"] <= risk["asof"] for r in risk["scen"]["replays"])
    assert 0.5 < risk["model"]["quality"]["model_vs_realised_vol"] < 1.6  # the model's own risk is in the same range as what the shares did
    assert {"liquidity", "costs", "rules"} <= set(risk["defaults"]) and risk["defaults"]["rules"]["max_position_pct"] > 0
    assert not {"lots", "holdings", "portfolio"} & set(risk)  # the shared file never carries anyone's holdings


def test_the_published_ideas_agree_with_the_evidence_behind_them(structured):
    assert structured.ideas
    for idea in structured.ideas:
        edge = pool(structured, idea["market"], idea["horizon"])["edge"]
        assert idea["actionable"] == (not idea["blockers"]), idea["id"]
        if idea["actionable"]:
            assert edge["tested"] and edge["passed"], f"{idea['id']} {idea['horizon']} is actionable but its pool did not beat random entries"
            assert idea["evidence"]["skill"] is True and idea["exp_r"] > 0
        elif not edge["passed"] and idea["action"] != "AVOID":
            assert "no_edge" in idea["blockers"], f"{idea['id']} {idea['horizon']}: the pool has no proven edge, so the idea must say so"


def test_a_pool_that_cannot_be_tested_says_why_and_is_not_actionable(structured):
    for market in ("psx", "fx", "crypto"):
        long = pool(structured, market, "long")["edge"]
        assert long["tested"] is False and long["passed"] is False and "stretches" in long["why"]
        assert not [i for i in structured.ideas if i["market"] == market and i["horizon"] == "long" and i["actionable"]]


def test_the_edge_test_reports_what_it_compared(structured):
    e = pool(structured, "psx", "medium")["edge"]
    assert e["tested"] and e["matched"] >= 0.9 * e["n"] and e["instruments"] >= 30 and e["spans"] >= 10
    assert e["lag_days"] >= 60 and e["match_days"] == 14 and e["alpha"] == 0.01 and e["level"] == 0.98
    assert e["ci"][0] < e["edge_r"] < e["ci"][1] and 0 <= e["p"] <= 1 and e["df"] >= 2


# ------------------------------------------------------------------------------------------------ the planted world
def test_trends_planted_in_stocks_and_forex_are_found_and_pure_noise_is_not(structured):
    assert pool(structured, "psx", "medium")["edge"]["passed"] and pool(structured, "fx", "medium")["edge"]["passed"]
    for horizon in ("short", "medium"):
        e = pool(structured, "crypto", horizon)["edge"]
        assert e["tested"] and not e["passed"], (horizon, e)
    actionable = [i for i in structured.ideas if i["actionable"]]
    assert actionable and {i["market"] for i in actionable} <= {"psx", "fx"} and not [i for i in actionable if i["horizon"] == "long"]
    assert any("not clearly better than random" in a["text"] or "no better" in a["text"] or "Positive past results" in a["text"] for a in structured.overview["alerts"])


def test_beating_random_entries_is_not_enough_when_costs_eat_the_difference(structured):
    # swing trades on the demo exchange beat random entries before costs but lose money after them: research only
    e = pool(structured, "psx", "short")
    assert e["edge"]["passed"] and e["avg_r"] < 0.02
    swing = [i for i in structured.ideas if i["market"] == "psx" and i["horizon"] == "short" and i["action"] != "AVOID"]
    assert swing and not [i for i in swing if i["actionable"]]
    assert all("negative_expectancy" in i["blockers"] for i in swing)


# ------------------------------------------------------------------------------------------------ the world without structure
def test_markets_with_nothing_to_find_produce_nothing_actionable(noise):
    assert noise.ideas, "ideas are still listed, as research candidates"
    assert not [i for i in noise.ideas if i["actionable"]]
    for market in noise.pools:
        for horizon, p in noise.pools[market]["horizons"].items():
            assert not p["edge"]["passed"], (market, horizon, p["edge"])
    assert all(i["blockers"] for i in noise.ideas)
    assert any("research" in a["text"].lower() or "random entries" in a["text"] for a in noise.overview["alerts"])
