"""Assemble ``risk.json``: the Risk Desk's model of the market, which the app combines with the person's own holdings."""

from __future__ import annotations

import math
from typing import Any, Callable

import numpy as np
import pandas as pd

from . import model as md
from . import scenarios as sc
from . import signals as sg

VERSION = 1


def _r(x: Any, nd: int = 2) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return round(v, nd) if math.isfinite(v) else None


def _raw(index: pd.DatetimeIndex, bars: dict[str, pd.DataFrame], ids: list[str], col: str) -> pd.DataFrame:
    cols = {}
    for i in ids:
        b = bars.get(i)
        if b is not None and col in b:
            s = b[col].astype(float)
            cols[i] = s[~s.index.duplicated(keep="last")].reindex(index)
    return pd.DataFrame(cols, index=index)


def _not_ready(note: str, now_iso: str) -> dict[str, Any]:
    return {"version": VERSION, "ready": False, "generated_at": now_iso, "note": note}


def build(cfg_get: Callable[..., Any], *, bars: dict[str, pd.DataFrame], rows: list[dict[str, Any]], bench: pd.Series | None, usdpkr: pd.Series | None,
          now_iso: str, events: dict[str, Any] | None = None) -> dict[str, Any]:
    """``rows``: one dict per PSX share with ``id sym name sector adv px mcap ff pe pb dy roe``. Returns the file body."""
    p = dict(cfg_get("desk", {}) or {})
    if bench is None or len(bench.dropna()) < 300:
        return _not_ready("The risk model needs at least 300 days of KSE-100 history.", now_iso)
    if usdpkr is None or len(usdpkr.dropna()) < 100:
        return _not_ready("The risk model needs USD/PKR history for the currency factor.", now_iso)
    min_adv, min_bars = float(p.get("min_adv_value", 1e6)), int(p.get("min_bars", 120))
    cand = [r for r in rows if (r.get("adv") or 0.0) >= min_adv and bars.get(r["id"]) is not None and len(bars[r["id"]]) >= min_bars]
    if len(cand) < 20:
        return _not_ready(f"Only {len(cand)} shares are liquid enough for the risk model.", now_iso)
    mkt = bench.dropna()
    mkt = mkt[~mkt.index.duplicated(keep="last")]
    index = mkt.index
    fx = usdpkr.dropna()
    fx = fx[~fx.index.duplicated(keep="last")].reindex(index.union(fx.index)).sort_index().ffill().reindex(index).bfill()
    ids = [r["id"] for r in cand]
    px = md.prices_on(index, bars, ids)
    sector_of = {r["id"]: r.get("sector") or "Other" for r in cand}
    weight_raw = pd.Series({r["id"]: float(r.get("mcap") or 0.0) * ((float(r["ff"]) / 100.0) if r.get("ff") else 1.0) for r in cand})
    f = md.fit(px, mkt, fx, sector_of, weight_raw, p)
    asof = pd.Timestamp(index[-1])
    td = int(p.get("trading_days", 250))
    mv = md.model_vol(f)
    resp = sc.responses(f.B, f.F_stress)
    rates = p.get("rates") or {}
    terms = sc.rate_terms(cand, rates.get("sector_pp") or {})
    ret = f.ret
    vol = sg.volumes_on(index, bars, ids)
    opn = _raw(index, bars, ids, "open")
    last_bar = {i: pd.Timestamp(bars[i].index.max()) for i in ids}
    sig = sg.compute(px, ret, vol, opn, last_bar, asof)
    realized = []
    window = int(p.get("window_days", 504))
    shares: list[dict[str, Any]] = []
    by_id = {r["id"]: r for r in cand}
    win_ret: dict[str, dict[str, float | None]] = {}
    for k, i in enumerate(ids):
        r = by_id[i]
        wr = md.window_returns(px[i], asof)
        win_ret[i] = wr
        s = sector_of[i]
        sf = f.factor_sector.get(s, -1)
        rr = ret[i].dropna().iloc[-window:]
        if len(rr) > 60:
            w = md.ewma_weights(len(rr), float(p.get("half_life_days", 90)))
            d = rr.to_numpy() - float(w @ rr.to_numpy())
            v = float((w * d * d).sum())
            realized.append(mv[k] / (math.sqrt(v) * 100.0) if v > 0 else np.nan)
        rv, rs = terms[i]
        shares.append({
            "id": i, "sym": r["sym"], "name": r["name"], "sec": s, "px": _r(r.get("px") if r.get("px") else px[i].dropna().iloc[-1], 2), "adv": int(r.get("adv") or 0),
            "mcap": _r(r.get("mcap"), 0), "pe": _r(r.get("pe"), 1), "pb": _r(r.get("pb"), 2), "dy": _r(r.get("dy"), 2), "roe": _r(r.get("roe"), 1),
            "b": [_r(f.B[k, 0], 3), _r(f.B[k, 1], 3), _r(f.B[k, sf], 3) if sf >= 0 else None], "sf": sf, "iv": _r(f.iv[k], 2), "vol": _r(mv[k] * math.sqrt(td), 1),
            "r2": _r(f.r2[k], 2), "obs": int(f.obs[k]), "bw": _r(float(f.weights[i]) * 100.0, 3),
            "sm": _r(resp["sm"][k], 3), "sx": _r(resp["sx"][k], 3), "jm": _r(resp["jm"][k], 3), "jx": _r(resp["jx"][k], 3), "rv": _r(rv, 2), "rs": _r(rs, 2),
            "ret": [_r(wr[w_], 2) for w_ in md.WIN_ORDER], "sig": {a: b for a, b in sig.get(i, {}).items() if b is not None},
        })

    # Factor returns over the same windows
    m_d = f.daily[md.MARKET].to_numpy()
    x_d = f.daily[md.FX].to_numpy()
    sec_abs = {s: f.sector_ret[s].to_numpy() for s in f.sector_ret.columns}
    fwin: dict[str, Any] = {}
    cm, cx = md.cum_returns(m_d, index, asof), md.cum_returns(x_d, index, asof)
    cs = {s: md.cum_returns(v, index, asof) for s, v in sec_abs.items()}
    dates_of: dict[str, list[str | None]] = {}
    for key, n in md.WINDOWS:
        dates_of[key] = [index[-1 - n].strftime("%Y-%m-%d") if len(index) > n else None, index[-1].strftime("%Y-%m-%d")]
    prev = index[index.year < asof.year]
    dates_of["ytd"] = [prev[-1].strftime("%Y-%m-%d") if len(prev) else None, index[-1].strftime("%Y-%m-%d")]
    for key in md.WIN_ORDER:
        mk = cm.get(key)
        fwin[key] = {
            "mkt": _r(mk, 2), "fx": _r(cx.get(key), 2),
            "sec": {s: _r((cs[s][key] - mk), 2) for s in f.factor_sector if s in cs and cs[s].get(key) is not None and mk is not None},
        }

    # The market proxy used for sector allocation and selection: every share in the model, weighted by free-float value (capped)
    wts = f.weights
    sec_names = sorted(set(sector_of.values()))
    bw = {s: float(sum(wts[i] for i in ids if sector_of[i] == s)) * 100.0 for s in sec_names}
    bret: dict[str, dict[str, float | None]] = {}
    btot: dict[str, float | None] = {}
    for key in md.WIN_ORDER:
        have = {i: win_ret[i][key] for i in ids if win_ret[i].get(key) is not None}
        tot_w = sum(float(wts[i]) for i in have) or 1.0
        bret[key] = {}
        for s in sec_names:
            mem = [i for i in have if sector_of[i] == s]
            ws = sum(float(wts[i]) for i in mem)
            bret[key][s] = _r(sum(float(wts[i]) * have[i] for i in mem) / ws, 2) if ws > 0 else None
        btot[key] = _r(sum(float(wts[i]) * have[i] for i in have) / tot_w, 2) if have else None

    # History sent to the app: the last `window` days of daily factor returns in basis points (hundredths of a percent)
    tail = f.daily.iloc[-window:]
    series = {"dates": [d.strftime("%Y-%m-%d") for d in tail.index], "f": [[int(round(v * 10000.0)) for v in tail[c].to_numpy()] for c in f.names]}

    mctx = sc.market_context(m_d, index, trading_days=td)
    mctx.update({"px": _r(mkt.iloc[-1], 2), "ret": [_r(cm.get(w_), 2) for w_ in md.WIN_ORDER]})
    gm, gx = resp["gm"], resp["gx"]
    reps = sc.replays(index, m_d, x_d, sec_abs, list(f.factor_sector), p)
    d = p.get("defaults") or {}
    fvol = [_r(math.sqrt(max(f.F[k, k], 0.0) * td), 1) for k in range(len(f.names))]
    quality = {
        "median_r2": _r(float(np.median(f.r2[f.obs >= 40])), 2) if (f.obs >= 40).any() else None,
        "model_vs_realised_vol": _r(float(np.nanmedian(realized)), 2) if realized else None,
        "shares_full_history": int((f.obs >= 250).sum()),
    }
    body: dict[str, Any] = {
        "version": VERSION, "ready": True, "generated_at": now_iso, "asof": asof.strftime("%Y-%m-%d"),
        "model": {
            "n_shares": len(ids), "n_factors": len(f.names), "from": index[0].strftime("%Y-%m-%d"), "to": asof.strftime("%Y-%m-%d"), "trading_days": td,
            "half_life_days": float(p.get("half_life_days", 90)), "horizon_days": int(p.get("beta_horizon_days", 5)), "min_adv_value": min_adv, "quality": quality,
            "benchmark": "KSE-100",
        },
        "factors": {"names": f.names, "kinds": f.kinds, "vol_ann": fvol, "cov": [[_r(v, 5) for v in row] for row in f.F], "cov_stress": [[_r(v, 5) for v in row] for row in f.F_stress]},
        "market": mctx,
        "shares": shares,
        "windows": {"keys": list(md.WIN_ORDER), "labels": md.WIN_LABEL, "dates": dates_of},
        "fwin": fwin,
        "bench": {"label": "Market proxy: every share in the model, weighted by free-float value (no share above "
                  f"{float(p.get('weight_cap', 0.05)) * 100:.0f}%)", "w": {s: _r(v, 2) for s, v in bw.items()}, "ret": bret, "total": btot},
        "scen": {
            "presets": sc.PRESETS, "replays": reps,
            "rate": {"valuation_pct_per_pp": float(rates.get("valuation_pct_per_pp", 2.0)), "sector_pp": rates.get("sector_pp") or {}},
            "prop": {"mkt_to_fx": _r(gm[1], 3), "fx_to_mkt": _r(gx[0], 3)},
            "ranges": {"mkt": [-50, 30], "fx": [-10, 50], "rate": [-6, 8]},
        },
        "series": series,
        "defaults": {"liquidity": d.get("liquidity") or {}, "costs": d.get("costs") or {}, "rules": d.get("rules") or {}},
        "events": (events or {}).get("items", []), "events_asof": (events or {}).get("asof"), "events_payouts_asof": (events or {}).get("payouts_asof"),
    }
    return body


def summary(body: dict[str, Any] | None) -> dict[str, Any] | None:
    """The short form the home page keeps."""
    if not body:
        return None
    if not body.get("ready"):
        return {"ready": False, "note": body.get("note")}
    m = body.get("market") or {}
    return {"ready": True, "asof": body.get("asof"), "shares": body["model"]["n_shares"], "factors": body["model"]["n_factors"],
            "vol_now": m.get("vol_now"), "vol_ratio": m.get("vol_ratio"), "dd_pct": m.get("dd_pct")}
