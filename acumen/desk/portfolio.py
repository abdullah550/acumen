"""The Risk Desk's portfolio calculations in Python: the same arithmetic as ``web/src/lib/desk/engine.js`` and ``rules.js``.

Holdings in, numbers out, from the risk model that the pipeline publishes as ``risk.json``. Pure functions on plain dicts and lists, standard
library only, so the results are the browser's results: ``tests/fixtures/desk_golden.json`` holds figures produced by the JavaScript engine and
``tests/test_desk_portfolio.py`` requires these functions to reproduce them (``web/test/desk-golden.test.mjs`` requires the JavaScript engine to
still produce them too, so neither side can drift alone).

Units: a weight is a fraction of the portfolio's value (cash included); returns, volatilities and losses are percent; variances are percent
squared per day.
"""

from __future__ import annotations

import math
from typing import Any, Callable, Iterable, Mapping, Sequence

Z95 = 1.6449
ES95 = 2.0627  # expected loss on the worst 5% of days for a normal distribution, in standard deviations
INF = math.inf
NAN = math.nan


def finite(x: Any) -> bool:
    """JavaScript's ``Number.isFinite``: a real number, not a string, not ``None``, not NaN or infinite."""
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _num(x: Any) -> float:
    """JavaScript's ``Number(x)`` for the values lots carry: ``None`` and empty text are 0, anything unreadable is NaN."""
    if x is None:
        return 0.0
    if isinstance(x, bool):
        return float(x)
    if isinstance(x, (int, float)):
        return float(x)
    try:
        text = str(x).strip()
        return 0.0 if text == "" else float(text)
    except ValueError:
        return NAN


def _or(x: Any, default: float) -> float:
    """JavaScript's ``x ?? default``."""
    return default if x is None else x


def _dot(row: Sequence[float], vec: Sequence[float]) -> float:
    """A plain left-to-right dot product. Not ``sum()``: Python 3.12 sums floats with compensation, JavaScript does not, and the two must agree."""
    a = 0.0
    for j, v in enumerate(row):
        a += v * vec[j]
    return a


def _sf(s: Mapping[str, Any]) -> int:
    """The index of a share's sector factor, -1 when it has none."""
    v = s.get("sf")
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else -1


# ---------------------------------------------------------------------------------------------- the model
def index_model(R: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """The risk model with the lookups the calculations use; ``None`` when the model is not ready."""
    if not R or not R.get("ready"):
        return None
    shares = R["shares"]

    def med(key: str) -> float:
        values = sorted(s[key] for s in shares if finite(s.get(key)))
        return values[len(values) // 2] if values else 0

    return {
        "R": R, "K": len(R["factors"]["names"]), "F": R["factors"]["cov"], "Fs": R["factors"].get("cov_stress"),
        "by_id": {s["id"]: s for s in shares}, "by_sym": {s["sym"]: s for s in shares},
        "td": (R.get("model") or {}).get("trading_days") or 250, "med": {"sx": med("sx"), "jx": med("jx")},
    }


def loadings(s: Mapping[str, Any]) -> list[tuple[int, float]]:
    """Which factors a share loads on, and how much: the market and the rupee always, its sector when it has one."""
    b = list(s["b"]) + [None, None, None]
    out = [(0, b[0] if finite(b[0]) else 1), (1, b[1] if finite(b[1]) else 0)]
    if _sf(s) >= 0 and finite(b[2]):
        out.append((int(s["sf"]), b[2]))
    return out


def synthetic_share(row: Mapping[str, Any], model: Mapping[str, Any]) -> dict[str, Any]:
    """A share the risk model does not cover (too thinly traded): market-like, with a generous allowance for its own risk."""
    return {"id": row["id"], "sym": row["sym"], "name": row.get("name"), "sec": row.get("sec") or "Other", "px": row["px"], "adv": row.get("adv") or 0,
            "b": [1, 0, None], "sf": -1, "iv": 3.0, "sm": 1, "sx": model["med"]["sx"], "jm": 1, "jx": model["med"]["jx"], "rv": 1, "rs": 0, "ret": [], "sig": {}, "synthetic": True}


# ---------------------------------------------------------------------------------------------- the portfolio
def build_portfolio(lots: Iterable[Mapping[str, Any]] | None, cash: Any, model: Mapping[str, Any], price_of: Callable[[str], float | None] | None = None,
                    row_of: Callable[[str], Mapping[str, Any] | None] | None = None) -> dict[str, Any]:
    """Group lots by share, value them, and weight them. ``price_of(id)`` is a newer price than the model's, or ``None``."""
    by: dict[str, dict[str, Any]] = {}
    for lot in lots or []:
        sym = str(lot.get("sym") or "").upper()
        q, c = _num(lot.get("qty")), _num(lot.get("cost"))
        if not sym or not q > 0:
            continue
        g = by.setdefault(sym, {"sym": sym, "qty": 0.0, "cost_value": 0.0, "lots": [], "first": None})
        g["qty"] += q
        g["cost_value"] += q * (c if finite(c) and c > 0 else 0)
        g["lots"].append(lot)
        d = lot.get("date")
        if d and (not g["first"] or d < g["first"]):
            g["first"] = d
    positions: list[dict[str, Any]] = []
    unknown: list[dict[str, Any]] = []
    for g in by.values():
        s = model["by_sym"].get(g["sym"])
        if s is None and row_of:
            row = row_of(g["sym"])
            if row:
                s = synthetic_share(row, model)
        if s is None:
            unknown.append({"sym": g["sym"], "qty": g["qty"]})
            continue
        live = price_of(s["id"]) if price_of else None
        px = live if finite(live) and live > 0 else s["px"]
        value = g["qty"] * px
        cost = g["cost_value"] / g["qty"] if g["cost_value"] > 0 else None
        positions.append({"sym": g["sym"], "id": s["id"], "name": s.get("name"), "sec": s["sec"], "qty": g["qty"], "cost": cost, "px": px, "value": value,
                          "cost_value": g["cost_value"], "pl": None if cost is None else value - g["cost_value"], "pl_pct": None if cost is None else (px / cost - 1) * 100,
                          "first": g["first"], "lots": g["lots"], "s": s, "w": 0.0})
    invested = 0.0
    for p in positions:
        invested += p["value"]
    c = float(cash) if finite(cash) and cash > 0 else 0.0
    nav = invested + c
    for p in positions:
        p["w"] = p["value"] / nav if nav > 0 else 0.0
    positions.sort(key=lambda p: -p["value"])
    return {"nav": nav, "cash": c, "invested": invested, "cash_w": c / nav if nav > 0 else 0.0, "positions": positions, "unknown": unknown}


def quantile(sorted_values: Sequence[float], q: float) -> float | None:
    if not len(sorted_values):
        return None
    i = (len(sorted_values) - 1) * q
    lo, hi = math.floor(i), math.ceil(i)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (i - lo)


def share_vol(model: Mapping[str, Any], s: Mapping[str, Any]) -> float:
    """Daily volatility of one share implied by the model, percent."""
    L = loadings(s)
    v = s["iv"] * s["iv"]
    for a, ba in L:
        for b, bb in L:
            v += ba * bb * model["F"][a][b]
    return math.sqrt(max(v, 0))


def exposure(model: Mapping[str, Any], positions: Sequence[Mapping[str, Any]]) -> list[float]:
    e = [0.0] * model["K"]
    for p in positions:
        for k, b in loadings(p["s"]):
            e[k] += p["w"] * b
    return e


def portfolio_risk(model: Mapping[str, Any], pf: Mapping[str, Any], horizon: float = 1) -> dict[str, Any]:
    """Risk of the whole portfolio: volatility, value at risk, beta, where the risk comes from, and which holdings move together."""
    P = pf["positions"]
    K, F = model["K"], model["F"]
    e = exposure(model, P)
    Fe = [_dot(row, e) for row in F]
    fac_var = 0.0
    for k in range(K):
        fac_var += e[k] * Fe[k]
    idio_var = 0.0
    for p in P:
        idio_var += (p["w"] * p["s"]["iv"]) ** 2
    tot_var = max(fac_var + idio_var, 0)
    sd = math.sqrt(tot_var)  # percent of the portfolio, per day
    contrib = []
    for p in P:
        c = 0.0
        for k, b in loadings(p["s"]):
            c += b * Fe[k]
        contrib.append(p["w"] * (c + p["w"] * p["s"]["iv"] * p["s"]["iv"]))
    rc = [c / tot_var if tot_var > 0 else 0 for c in contrib]
    sector_var = 0.0
    for k in range(2, K):
        sector_var += e[k] * Fe[k]
    split = ({"market": e[0] * Fe[0] / tot_var, "fx": e[1] * Fe[1] / tot_var, "sector": sector_var / tot_var, "own": idio_var / tot_var} if tot_var > 0
             else {"market": 0, "fx": 0, "sector": 0, "own": 0})
    vols = [share_vol(model, p["s"]) for p in P]
    wvol = 0.0
    for p, v in zip(P, vols):
        wvol += p["w"] * v
    beta = Fe[0] / F[0][0] if F[0][0] > 0 else None
    sqrt_h = math.sqrt(horizon)
    # The same exposures replayed over the last two years of factor moves: no distribution assumed, but market and sector moves only.
    ser = (model["R"] or {}).get("series")
    hist = None
    if ser and ser.get("f") and ser["f"][0] is not None and P:
        T = len(ser["f"][0])
        sys_ = []
        for t in range(T):
            a = 0.0
            for k in range(K):
                a += e[k] * ser["f"][k][t]
            sys_.append(a / 100)
        srt = sorted(sys_)
        q = quantile(srt, 0.05)
        hist = {"var95": max(-q, 0), "worst": -srt[0], "days": T} if srt else {"var95": 0.0, "worst": NAN, "days": 0}
    pairs = []
    FB = []
    for p in P:
        v = [0.0] * K
        for k, b in loadings(p["s"]):
            for j in range(K):
                v[j] += b * F[k][j]
        FB.append(v)
    for i in range(len(P)):
        for j in range(i + 1, len(P)):
            c = 0.0
            for k, b in loadings(P[j]["s"]):
                c += FB[i][k] * b
            denom = vols[i] * vols[j]
            rho = c / denom if denom != 0 else (NAN if c == 0 else math.copysign(INF, c))
            if math.isfinite(rho):
                pairs.append({"a": P[i]["sym"], "b": P[j]["sym"], "rho": rho, "wa": P[i]["w"], "wb": P[j]["w"]})
    pairs.sort(key=lambda r: -r["rho"])
    sum_w2 = 0.0
    for p in P:
        sum_w2 += p["w"] * p["w"]
    return {
        "e": e, "sd": sd, "vol": sd * math.sqrt(model["td"]), "var95": Z95 * sd * sqrt_h, "es95": ES95 * sd * sqrt_h, "horizon": horizon, "beta": beta, "split": split,
        "rc": rc, "contrib": contrib, "vols": vols, "div_ratio": wvol / sd if sd > 0 else None,
        "hist": {**hist, "var95": hist["var95"] * sqrt_h} if hist else None, "pairs": pairs,
        "eff_n": (pf["invested"] / max(pf["nav"], 1e-9)) ** 2 / sum_w2 if sum_w2 > 0 else None,
        "systematic": fac_var / tot_var if tot_var > 0 else None,
    }


# ---------------------------------------------------------------------------------------------- stress
def share_move(model: Mapping[str, Any], s: Mapping[str, Any], sc: Mapping[str, Any]) -> float:
    m, x = sc.get("mkt"), sc.get("fx")
    r = 0.0
    if m is not None and x is not None:
        r = s["jm"] * m + s["jx"] * x
    elif m is not None:
        r = s["sm"] * m
    elif x is not None:
        r = s["sx"] * x
    rate = sc.get("rate")
    if rate:
        r += rate * (-model["R"]["scen"]["rate"]["valuation_pct_per_pp"] * _or(s.get("rv"), 1) + _or(s.get("rs"), 0))
    return r


def stress_test(model: Mapping[str, Any], pf: Mapping[str, Any], sc: Mapping[str, Any], horizon: float = 21) -> dict[str, Any]:
    """What a scenario does to each holding and to the whole. ``horizon`` is the number of trading days the stock-specific band covers."""
    rows = []
    for p in pf["positions"]:
        move = share_move(model, p["s"], sc)
        rows.append({"sym": p["sym"], "id": p["id"], "sec": p["sec"], "w": p["w"], "move": move, "pnl": p["value"] * move / 100, "contrib": p["w"] * move})
    pnl = 0.0
    for r in rows:
        pnl += r["pnl"]
    pct = pnl / pf["nav"] * 100 if pf["nav"] > 0 else 0
    var = 0.0
    for p in pf["positions"]:
        var += (p["w"] * p["s"]["iv"]) ** 2 * horizon
    by_sector: dict[str, dict[str, Any]] = {}
    for r in rows:
        g = by_sector.setdefault(r["sec"], {"sec": r["sec"], "w": 0.0, "pnl": 0.0, "contrib": 0.0})
        g["w"] += r["w"]
        g["pnl"] += r["pnl"]
        g["contrib"] += r["contrib"]
    return {"rows": rows, "pnl": pnl, "pct": pct, "band": math.sqrt(var), "horizon": horizon, "by_sector": sorted(by_sector.values(), key=lambda g: g["pnl"]), "after": pf["nav"] + pnl}


def replay_move(model: Mapping[str, Any], s: Mapping[str, Any], rp: Mapping[str, Any]) -> float:
    L = loadings(s)
    r = L[0][1] * rp["mkt"] + L[1][1] * rp["fx"]
    b = list(s["b"]) + [None, None, None]
    if _sf(s) >= 0 and finite(b[2]):
        r += b[2] * _or((rp.get("sec") or {}).get(s["sec"]), 0)
    return r


def replay_test(model: Mapping[str, Any], pf: Mapping[str, Any], rp: Mapping[str, Any]) -> dict[str, Any]:
    rows = []
    for p in pf["positions"]:
        move = replay_move(model, p["s"], rp)
        rows.append({"sym": p["sym"], "sec": p["sec"], "w": p["w"], "move": move, "pnl": p["value"] * move / 100})
    pnl = 0.0
    for r in rows:
        pnl += r["pnl"]
    return {"rows": rows, "pnl": pnl, "pct": pnl / pf["nav"] * 100 if pf["nav"] > 0 else 0}


def reverse_stress(model: Mapping[str, Any], pf: Mapping[str, Any], loss_pct: float) -> dict[str, Any]:
    """The size of shock that would cost ``loss_pct`` percent of the portfolio, one driver at a time."""
    sm = sx = sr = 0.0
    vp = model["R"]["scen"]["rate"]["valuation_pct_per_pp"]
    for p in pf["positions"]:
        s = p["s"]
        sm += p["w"] * s["sm"]
        sx += p["w"] * s["sx"]
        sr += p["w"] * (-vp * _or(s.get("rv"), 1) + _or(s.get("rs"), 0))
    worst21 = ((model["R"].get("market") or {}).get("worst") or {}).get("21d")
    fx_worst = max([0] + [r["fx"] for r in (model["R"]["scen"].get("replays") or []) if r.get("kind") == "fx"])
    market = -loss_pct / sm if sm > 1e-9 else None
    return {
        "sens": {"mkt": sm, "fx": sx, "rate": sr},
        "market": market, "fx": -loss_pct / sx if sx < -1e-9 else None, "rate": -loss_pct / sr if sr < -1e-9 else None,
        "market_vs_worst": abs(market) / abs(worst21) if market is not None and worst21 else None,
        "fx_vs_worst": (-loss_pct / sx) / fx_worst if sx < -1e-9 and fx_worst > 0 else None,
        "fx_worst": fx_worst if fx_worst > 0 else None,
    }


def liquidity(pf: Mapping[str, Any], participation: float = 20, adv_factor: float = 1) -> dict[str, Any]:
    """Days to sell each holding at a ``participation`` percent share of its daily traded value, and how much of the portfolio that frees up."""
    rows = []
    for p in pf["positions"]:
        per_day = (p["s"].get("adv") or 0) * adv_factor * participation / 100
        rows.append({"sym": p["sym"], "w": p["w"], "value": p["value"], "per_day": per_day, "days": p["value"] / per_day if per_day > 0 else INF})
    total = 0.0
    for r in rows:
        total += r["value"]

    def within(d: float) -> float:
        if not total > 0:
            return 100
        got = 0.0
        for r in rows:
            got += min(r["value"], r["per_day"] * d)
        return got / total * 100

    worst = 0
    for r in rows:
        worst = max(worst, r["days"])
    return {"rows": rows, "worst": worst, "buckets": [{"d": d, "pct": within(d)} for d in (1, 3, 5, 10, 20)], "participation": participation, "adv_factor": adv_factor}


def sector_weights(pf: Mapping[str, Any]) -> list[dict[str, Any]]:
    m: dict[str, float] = {}
    for p in pf["positions"]:
        m[p["sec"]] = m.get(p["sec"], 0) + p["w"]
    return sorted(({"sec": sec, "w": w} for sec, w in m.items()), key=lambda r: -r["w"])


# ---------------------------------------------------------------------------------------------- the limits
RULES: list[dict[str, str]] = [
    {"id": "max_position_pct", "label": "Largest single position", "kind": "max", "unit": "%", "group": "Concentration", "hint": "No one share may be more than this share of the portfolio."},
    {"id": "max_sector_pct", "label": "Largest sector", "kind": "max", "unit": "%", "group": "Concentration", "hint": "No one sector may be more than this share of the portfolio."},
    {"id": "min_positions", "label": "Number of holdings", "kind": "min", "unit": "", "group": "Concentration", "hint": "At least this many different shares, so no one company decides the result."},
    {"id": "min_cash_pct", "label": "Cash at least", "kind": "min", "unit": "%", "group": "Cash", "hint": "Cash kept back for opportunities and for bad days."},
    {"id": "max_cash_pct", "label": "Cash at most", "kind": "max", "unit": "%", "group": "Cash", "hint": "Cash beyond this is money not working."},
    {"id": "max_vol_pct", "label": "Volatility, per year", "kind": "max", "unit": "%", "group": "Risk", "hint": "How much the portfolio typically swings in a year, from the risk model."},
    {"id": "max_var_pct", "label": "One-day value at risk (95%)", "kind": "max", "unit": "%", "group": "Risk", "hint": "On 1 day in 20 the portfolio would lose at least this much."},
    {"id": "max_beta", "label": "Beta to the KSE-100", "kind": "max", "unit": "", "group": "Risk", "hint": "How much the portfolio moves for each 1% move of the market."},
    {"id": "max_stress_loss_pct", "label": "Loss if the market falls 20%", "kind": "max", "unit": "%", "group": "Risk", "hint": "The stress test on the Stress tests tab, with a 20% market fall."},
    {"id": "max_days_to_sell", "label": "Days to sell the slowest holding", "kind": "max", "unit": " days", "group": "Liquidity", "hint": "Selling no more than the share of a day’s trading set under Liquidity."},
    {"id": "min_adv_value", "label": "Daily trading of each holding", "kind": "min", "unit": " PKR", "group": "Liquidity", "hint": "Every holding should trade at least this much value a day, so it can be sold."},
]
RULE_BY_ID = {r["id"]: r for r in RULES}
FALLBACK = {"max_position_pct": 10, "max_sector_pct": 30, "min_cash_pct": 5, "max_cash_pct": 50, "min_positions": 8, "max_vol_pct": 25, "max_var_pct": 2.5, "max_beta": 1.2,
            "max_stress_loss_pct": 25, "max_days_to_sell": 5, "min_adv_value": 1000000, "warn_at": 0.9}


def resolve_limits(defaults: Mapping[str, Any] | None, mine: Mapping[str, Any] | None) -> dict[str, Any]:
    """The limits in force: the configured defaults with the person's own values on top. ``off`` switches a rule off without losing its value."""
    lim = {**FALLBACK, **(defaults or {})}
    own = (mine or {}).get("limits") or {}
    for k, v in own.items():
        if finite(v):
            lim[k] = v
    return {"limits": lim, "off": dict((mine or {}).get("off") or {}), "blocked": [str(s).upper() for s in ((mine or {}).get("blocked") or [])]}


def status_of(kind: str, value: Any, limit: Any, warn_at: float = 0.9) -> str:
    if not finite(value) or not finite(limit):
        return "off"
    if kind == "max":
        return "breach" if value > limit + 1e-9 else "warn" if value >= limit * warn_at else "ok"
    return "breach" if value < limit - 1e-9 else "warn" if value <= limit / warn_at else "ok"


def evaluate(model: Mapping[str, Any], pf: Mapping[str, Any], rules: Mapping[str, Any], participation: float = 20, risk: Mapping[str, Any] | None = None,
             crash: float | None = None) -> dict[str, Any]:
    """Check every rule against the portfolio."""
    limits, off, blocked = rules["limits"], rules["off"], rules["blocked"]
    P = pf["positions"]
    if not P:
        return {"results": [], "summary": {"breach": 0, "warn": 0, "ok": 0}, "empty": True, "limits": limits}
    rk = risk or portfolio_risk(model, pf, horizon=1)
    loss = crash if crash is not None else -stress_test(model, pf, {"mkt": -20, "fx": None, "rate": 0})["pct"]
    liq = liquidity(pf, participation)
    secs = sector_weights(pf)
    warn_at = limits.get("warn_at") or 0.9
    out: list[dict[str, Any]] = []

    def add(rule_id: str, value: Any, items: list[dict[str, Any]] | None = None, **extra: Any) -> None:
        d = RULE_BY_ID[rule_id]
        limit = limits[rule_id]
        disabled = bool(off.get(rule_id))
        status = "off" if disabled else status_of(d["kind"], value, limit, warn_at)
        headroom = (limit - value if d["kind"] == "max" else value - limit) if finite(value) and finite(limit) else None
        out.append({**d, "limit": limit, "value": value, "status": status, "disabled": disabled, "items": items or [], "headroom": headroom, **extra})

    top = P[0]
    for p in P:
        if p["w"] > top["w"]:
            top = p
    add("max_position_pct", top["w"] * 100, [{"label": p["sym"], "value": p["w"] * 100} for p in P if p["w"] * 100 > limits["max_position_pct"] + 1e-9], at=top["sym"])
    add("max_sector_pct", secs[0]["w"] * 100, [{"label": s["sec"], "value": s["w"] * 100} for s in secs if s["w"] * 100 > limits["max_sector_pct"] + 1e-9], at=secs[0]["sec"])
    add("min_positions", len(P))
    add("min_cash_pct", pf["cash_w"] * 100)
    add("max_cash_pct", pf["cash_w"] * 100)
    add("max_vol_pct", rk["vol"])
    add("max_var_pct", rk["var95"])
    add("max_beta", rk["beta"])
    add("max_stress_loss_pct", loss)
    slow = sorted((r for r in liq["rows"] if r["days"] > limits["max_days_to_sell"]), key=lambda r: -r["days"])
    slowest = liq["rows"][0]
    for r in liq["rows"]:
        if r["days"] > slowest["days"]:
            slowest = r
    add("max_days_to_sell", liq["worst"] if math.isfinite(liq["worst"]) else 1e9, [{"label": r["sym"], "value": r["days"]} for r in slow], at=slowest["sym"])
    thin = sorted((p for p in P if (p["s"].get("adv") or 0) < limits["min_adv_value"]), key=lambda p: p["s"].get("adv") or 0)
    lowest = P[0]
    for p in P:
        if (p["s"].get("adv") or 0) < (lowest["s"].get("adv") or 0):
            lowest = p
    add("min_adv_value", lowest["s"].get("adv") or 0, [{"label": p["sym"], "value": p["s"].get("adv") or 0} for p in thin], at=lowest["sym"])
    hit = [p for p in P if p["sym"] in blocked]
    out.append({"id": "blocked", "label": "Shares you excluded", "kind": "max", "unit": "", "group": "Concentration", "hint": "Shares you listed as not allowed in this portfolio.", "limit": 0,
                "value": len(hit), "status": "breach" if hit else "ok", "disabled": False, "items": [{"label": p["sym"], "value": p["w"] * 100} for p in hit], "headroom": None})
    summary = {"breach": 0, "warn": 0, "ok": 0}
    for r in out:
        if r["status"] in summary:
            summary[r["status"]] += 1
    return {"results": out, "summary": summary, "empty": False, "limits": limits}
