"""The Risk Desk's model: it must recover loadings it was given, propagate shocks the way the covariance says, find the worst windows it was
shown and never publish a number the app cannot read."""

from __future__ import annotations

import json
import math

import numpy as np
import pandas as pd
import pytest

from acumen.desk import assemble as desk_build
from acumen.desk import model as md
from acumen.desk import scenarios as sc
from acumen.desk import signals as sg

SECTORS = ["Banks", "Cement", "Food", "Power", "Textile"]


def world(T: int = 1300, per_sector: int = 8, seed: int = 11):
    """Shares whose returns are built from known loadings on a market, a rupee and five sector factors."""
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range("2021-10-01", periods=T)
    m = rng.normal(0.0004, 0.012, T)
    x = rng.normal(0.0002, 0.004, T)
    sec = {s: rng.normal(0.0, 0.008, T) for s in SECTORS}
    close, rows, truth = {}, [], {}
    k = 0
    for s in SECTORS:
        for j in range(per_sector):
            beta, gamma, delta = 0.6 + 0.08 * j, -0.3 + 0.1 * (j % 4), 0.7 + 0.05 * j
            eps = rng.normal(0.0, 0.010, T)
            r = beta * m + gamma * x + delta * sec[s] + eps
            sid = f"PSX:{s[:2].upper()}{j}"
            close[sid] = pd.Series(100.0 * np.cumprod(1.0 + r), index=idx)
            truth[sid] = (beta, gamma, delta)
            rows.append({"id": sid, "sym": sid[4:], "name": f"{s} {j}", "sector": s, "adv": 5e6 + 1e6 * k, "px": float(close[sid].iloc[-1]), "mcap": 1e10 * (1 + j), "ff": 30.0, "pe": 5.0 + j, "pb": 1.0, "dy": 3.0, "roe": 12.0})
            k += 1
    mkt = pd.Series(1000.0 * np.cumprod(1.0 + m), index=idx)
    fx = pd.Series(200.0 * np.cumprod(1.0 + x), index=idx)
    bars = {i: pd.DataFrame({"open": c.shift(1).fillna(c), "high": c, "low": c, "close": c, "volume": 1e5}) for i, c in close.items()}
    return idx, mkt, fx, bars, rows, truth, (m, x, sec)


CFG = {"desk": {"min_adv_value": 1e6, "min_bars": 120, "window_days": 504, "rates": {"valuation_pct_per_pp": 2.0, "sector_pp": {"Banks": 2.5, "Cement": -1.5}},
                "defaults": {"rules": {"max_position_pct": 10}}}}


def cfg_get(path, default=None):
    cur = CFG
    for part in path.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return default
        cur = cur[part]
    return cur


@pytest.fixture(scope="module")
def fitted():
    idx, mkt, fx, bars, rows, truth, raw = world()
    ids = [r["id"] for r in rows]
    px = md.prices_on(idx, bars, ids)
    sector_of = {r["id"]: r["sector"] for r in rows}
    w = pd.Series({r["id"]: r["mcap"] * 0.3 for r in rows})
    f = md.fit(px, mkt, fx, sector_of, w, {"beta_horizon_days": 5, "half_life_days": 90, "window_days": 504, "min_sector_members": 4})
    return f, truth, rows, raw


def test_weights_halve_at_the_half_life_and_sum_to_one():
    w = md.ewma_weights(300, 90)
    assert abs(w.sum() - 1) < 1e-12 and w[-1] > w[0]
    assert abs(w[-1 - 90] / w[-1] - 0.5) < 1e-9
    assert md.ewma_weights(0, 90).size == 0


def test_capped_weights_respect_the_cap_and_fill_missing_values():
    raw = pd.Series({"a": 100.0, "b": 10.0, "c": 5.0, "d": 5.0, "e": float("nan"), "f": 0.0})
    w = md.capped_weights(raw, 0.3)
    assert abs(w.sum() - 1) < 1e-9 and w.max() <= 0.3 + 1e-9 and (w > 0).all()


def test_the_model_recovers_the_loadings_it_was_built_from(fitted):
    f, truth, rows, _ = fitted
    for k, sid in enumerate(f.ids):
        beta, gamma, delta = truth[sid]
        sf = f.factor_sector[f.sector_of[sid]]
        # shrinkage pulls loadings a little towards neutral, so the tolerance allows for it
        assert abs(f.B[k, 0] - beta) < 0.22, (sid, f.B[k, 0], beta)
        assert abs(f.B[k, sf] - delta) < 0.35, (sid, f.B[k, sf], delta)
    assert np.corrcoef(f.B[:, 0], [truth[i][0] for i in f.ids])[0, 1] > 0.9
    assert f.names[:2] == [md.MARKET, md.FX] and len(f.names) == 2 + len(SECTORS)


def test_the_factor_covariances_are_symmetric_and_positive(fitted):
    f = fitted[0]
    for F in (f.F, f.F_stress):
        assert np.allclose(F, F.T) and np.linalg.eigvalsh(F).min() > 0
    # market volatility was planted at 1.2% a day
    assert 0.9 < math.sqrt(f.F[0, 0]) < 1.5


def test_model_volatility_matches_what_the_shares_did(fitted):
    f = fitted[0]
    mv = md.model_vol(f)
    real = f.ret.iloc[-504:].std(ddof=1).to_numpy() * 100.0
    ratio = float(np.median(mv / real))
    assert 0.85 < ratio < 1.15, ratio


def test_a_small_sector_gets_no_factor_and_loads_on_the_market_only():
    idx, mkt, fx, bars, rows, truth, _ = world(per_sector=3)
    ids = [r["id"] for r in rows]
    f = md.fit(md.prices_on(idx, bars, ids), mkt, fx, {r["id"]: r["sector"] for r in rows}, pd.Series({r["id"]: 1.0 for r in rows}), {"min_sector_members": 4})
    assert f.names == [md.MARKET, md.FX] and f.factor_sector == {}


def test_shocks_propagate_through_the_covariance():
    # no correlation between the factors: a shock to one moves only the shares that load on it
    B = np.array([[1.0, 0.5, 0.0], [0.8, -0.2, 0.6]])
    F = np.diag([1.0, 0.25, 0.5])
    r = sc.responses(B, F)
    assert np.allclose(r["sm"], B[:, 0]) and np.allclose(r["sx"], B[:, 1]) and np.allclose(r["jm"], B[:, 0]) and np.allclose(r["jx"], B[:, 1])
    # a rupee factor that moves with the market: the market shock carries a rupee move of cov/var, the joint shock does not
    F = np.array([[1.0, -0.2, 0.0], [-0.2, 0.25, 0.0], [0.0, 0.0, 0.5]])
    r = sc.responses(B, F)
    assert np.allclose(r["sm"], B[:, 0] + B[:, 1] * (-0.2))
    assert np.allclose(r["sx"], B[:, 1] + B[:, 0] * (-0.2 / 0.25))
    assert np.allclose(r["jm"], B[:, 0]) and np.allclose(r["jx"], B[:, 1])  # both pinned and nothing else correlated: nothing left to propagate
    # a sector factor correlated with the market
    F = np.array([[1.0, 0.0, 0.3], [0.0, 0.25, 0.0], [0.3, 0.0, 0.5]])
    r = sc.responses(B, F)
    assert abs(r["sm"][1] - (0.8 + 0.6 * 0.3)) < 1e-9


def test_the_worst_windows_are_the_ones_planted():
    n = 600
    idx = pd.bdate_range("2023-01-02", periods=n)
    m = np.full(n, 0.0004)
    m[200:221] = -0.012  # a 21-day fall of about 22%
    m[400:421] = -0.009  # a smaller one, still worse than the week of falls plus its quiet neighbours
    m[100:105] = -0.03  # a week of 3% falls
    x = np.zeros(n)
    x[300:321] = 0.01
    sec = {"Banks": m * 1.2, "Cement": m * 0.5}
    out = sc.replays(idx, m, x, sec, ["Banks", "Cement"], {"replays": {"market": {5: 1, 21: 2}, "fx": {21: 1}}})
    by = {r["id"]: r for r in out}
    assert by["market5-1"]["from"] == idx[100].strftime("%Y-%m-%d") and by["market5-1"]["to"] == idx[104].strftime("%Y-%m-%d")
    assert by["market21-1"]["from"] == idx[200].strftime("%Y-%m-%d")
    assert by["market21-2"]["from"] == idx[400].strftime("%Y-%m-%d")  # not overlapping the first
    assert by["fx21-1"]["from"] == idx[300].strftime("%Y-%m-%d") and by["fx21-1"]["fx"] > 20
    assert by["market21-1"]["mkt"] < by["market21-2"]["mkt"] < 0
    assert by["market21-1"]["sec"]["Banks"] < 0 and "Cement" in by["market21-1"]["sec"]


def test_rate_terms_scale_with_the_multiple_and_use_the_sector_table():
    rows = [{"id": "a", "sector": "Banks", "pe": 4.0}, {"id": "b", "sector": "Cement", "pe": 8.0}, {"id": "c", "sector": "Other", "pe": None}, {"id": "d", "sector": "Cement", "pe": 400.0}]
    t = sc.rate_terms(rows, {"Banks": 2.5, "Cement": -1.5})
    assert t["a"][1] == 2.5 and t["b"][1] == -1.5 and t["c"] == (1.0, 0.0)
    assert t["a"][0] < t["b"][0] and 0.5 <= t["a"][0] and t["b"][0] <= 2.0
    assert t["d"][0] == 1.0  # an absurd multiple is not read as a very long duration


def test_signals_flag_a_planted_spike_and_a_stale_quote():
    idx = pd.bdate_range("2025-01-01", periods=300)
    rng = np.random.default_rng(3)
    r = rng.normal(0, 0.01, 300)
    r[-1] = 0.08
    close = pd.DataFrame({"AAA": 100 * np.cumprod(1 + r), "BBB": 100 * np.cumprod(1 + rng.normal(0, 0.01, 300))}, index=idx)
    vol = pd.DataFrame({"AAA": 1000.0, "BBB": 1000.0}, index=idx)
    vol.iloc[-1, 0] = 9000.0
    opn = close.shift(1)
    ret = close.pct_change(fill_method=None)
    out = sg.compute(close, ret, vol, opn, {"AAA": idx[-1], "BBB": idx[-4]}, idx[-1])
    assert out["AAA"]["z1"] > 5 and out["AAA"]["rvol"] == 9.0 and out["AAA"]["hi"] == 1
    assert abs(out["BBB"]["z1"]) < 5 and out["BBB"]["stale"] == (idx[-1] - idx[-4]).days and out["AAA"]["stale"] == 0


def test_the_published_model_is_strict_json_and_complete():
    idx, mkt, fx, bars, rows, truth, _ = world(T=800)
    body = desk_build.build(cfg_get, bars=bars, rows=rows, bench=mkt, usdpkr=fx, now_iso="2026-01-01T00:00:00Z")
    text = json.dumps(body, allow_nan=False)  # a NaN would make the file unreadable in the browser
    assert body["ready"] and body["model"]["n_shares"] == 40 and body["model"]["n_factors"] == 2 + len(SECTORS)
    sh = body["shares"][0]
    assert {"id", "sym", "sec", "px", "adv", "b", "sf", "iv", "vol", "sm", "sx", "jm", "jx", "rv", "rs", "ret", "sig", "bw"} <= set(sh)
    assert len(sh["ret"]) == len(md.WIN_ORDER) and sum(s["bw"] for s in body["shares"]) == pytest.approx(100, abs=0.2)
    assert len(body["series"]["dates"]) == 504 and all(len(col) == 504 for col in body["series"]["f"]) and len(body["series"]["f"]) == body["model"]["n_factors"]
    assert set(body["fwin"]) == set(md.WIN_ORDER) and set(body["bench"]["w"]) == set(SECTORS)
    assert body["scen"]["replays"] and body["scen"]["presets"] and body["defaults"]["rules"]["max_position_pct"] == 10
    assert len(text) < 600_000
    assert body["model"]["quality"]["model_vs_realised_vol"] == pytest.approx(1.0, abs=0.2)


def test_the_model_says_so_when_it_cannot_be_built():
    idx, mkt, fx, bars, rows, truth, _ = world(T=800)
    assert not desk_build.build(cfg_get, bars=bars, rows=rows, bench=None, usdpkr=fx, now_iso="x")["ready"]
    assert "USD/PKR" in desk_build.build(cfg_get, bars=bars, rows=rows, bench=mkt, usdpkr=None, now_iso="x")["note"]
    assert not desk_build.build(cfg_get, bars=bars, rows=rows[:5], bench=mkt, usdpkr=fx, now_iso="x")["ready"]
    assert desk_build.summary(None) is None and desk_build.summary({"ready": False, "note": "n"}) == {"ready": False, "note": "n"}


def test_window_returns_use_trading_day_offsets_and_the_previous_year_for_ytd():
    idx = pd.bdate_range("2025-11-03", periods=300)
    close = pd.Series(np.arange(300, dtype=float) + 100.0, index=idx)
    out = md.window_returns(close, idx[-1])
    assert out["1d"] == pytest.approx((399 / 398 - 1) * 100) and out["1w"] == pytest.approx((399 / 394 - 1) * 100) and out["1y"] == pytest.approx((399 / 149 - 1) * 100)
    last_prev = close[close.index.year < idx[-1].year].iloc[-1]
    assert out["ytd"] == pytest.approx((399 / last_prev - 1) * 100)
    daily = close.pct_change().fillna(0).to_numpy()
    cr = md.cum_returns(daily, idx, idx[-1])
    assert cr["1m"] == pytest.approx(out["1m"], rel=1e-6) and cr["ytd"] == pytest.approx(out["ytd"], rel=1e-6)
