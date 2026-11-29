"""What the factor model says happens to every share in a stress scenario, and which past windows to replay.

* **Market and rupee shocks** move factors. The other factors do not stay still: the model moves each of them to the value its
  covariance with the shocked factor implies (the conditional expectation, "based on current correlations"). The covariance used here
  is the one over the whole stored history, not the recent, calmer stretch: the rupee barely moved in the last two years, so a
  covariance measured only on them would divide a small number by a tiny one and read nothing into a rupee crisis. Three sets of
  responses are published, for a shocked market alone, a shocked rupee alone and both together; a share's move in any mix is then a sum.
* **Interest-rate shocks** are not estimated: Pakistan has no clean policy-rate history to estimate them on. They are an assumption
  made visible: a valuation effect (higher-multiple shares lose more when discount rates rise) and a sector earnings effect, both
  from the configuration, which the app labels as assumptions.
* **Historical replays** take the worst stretches of the stored market history (and the sharpest rupee falls), apply the factor
  returns of those days to *today's* exposures and show what the portfolio would have done. Each share's own stock-specific move is
  left out, as in any factor replay.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd


def responses(B: np.ndarray, F: np.ndarray) -> dict[str, np.ndarray]:
    """Per share: percent move for a 1% move of the market alone (sm), of the rupee alone (sx), and of both pinned together (jm, jx)."""
    gm = F[:, 0] / F[0, 0]
    gx = F[:, 1] / F[1, 1]
    S = F[np.ix_([0, 1], [0, 1])]
    G2 = F[:, [0, 1]] @ np.linalg.inv(S)
    return {"sm": B @ gm, "sx": B @ gx, "jm": B @ G2[:, 0], "jx": B @ G2[:, 1], "gm": gm, "gx": gx}


def rate_terms(rows: list[dict[str, Any]], sector_pp: dict[str, float], clip: tuple[float, float] = (0.5, 2.0)) -> dict[str, tuple[float, float]]:
    """id -> (valuation scalar, sector earnings effect in percent per +1 point on the policy rate)."""
    pes = [r["pe"] for r in rows if isinstance(r.get("pe"), (int, float)) and 0 < r["pe"] < 60]
    med = float(np.median(pes)) if pes else None
    out = {}
    for r in rows:
        pe = r.get("pe")
        scalar = 1.0
        if med and isinstance(pe, (int, float)) and 0 < pe < 200:
            scalar = min(max(pe / med, clip[0]), clip[1])
        out[r["id"]] = (scalar, float(sector_pp.get(r.get("sector") or "", 0.0)))
    return out


def _picks(L: np.ndarray, h: int, k: int, descending: bool) -> list[tuple[int, int, float]]:
    """The ``k`` most extreme non-overlapping windows of ``h`` days: (first day, last day, return). ``L`` is the level series with L[0] = 1."""
    T = len(L) - 1
    if T < h + 5:
        return []
    ends = np.arange(h - 1, T)
    win = L[ends + 1] / L[ends + 1 - h] - 1.0
    order = np.argsort(-win if descending else win)
    used = np.zeros(T, dtype=bool)
    out = []
    for j in order:
        b = int(ends[j])
        a = b - h + 1
        if used[a:b + 1].any():
            continue
        used[a:b + 1] = True
        out.append((a, b, float(win[j])))
        if len(out) >= k:
            break
    return out


def _cum(x: np.ndarray, a: int, b: int) -> float:
    return float(np.prod(1.0 + x[a:b + 1])) - 1.0


def replays(dates: pd.DatetimeIndex, m_d: np.ndarray, x_d: np.ndarray, sec_d: dict[str, np.ndarray], factor_sectors: list[str], p: dict[str, Any]) -> list[dict[str, Any]]:
    """The worst stretches of the stored history, with the cumulative factor returns of each (percent)."""
    spec = p.get("replays") or {}
    mk = spec.get("market") or {5: 1, 21: 2, 63: 1}
    fxs = spec.get("fx") or {21: 1, 63: 1}
    L = np.concatenate([[1.0], np.cumprod(1.0 + m_d)])
    Lx = np.concatenate([[1.0], np.cumprod(1.0 + x_d)])
    out: list[dict[str, Any]] = []

    def record(kind: str, rank: int, h: int, a: int, b: int) -> dict[str, Any]:
        m = _cum(m_d, a, b)
        return {
            "id": f"{kind}{h}-{rank}", "kind": kind, "days": h, "from": dates[a].strftime("%Y-%m-%d"), "to": dates[b].strftime("%Y-%m-%d"),
            "mkt": round(m * 100.0, 2), "fx": round(_cum(x_d, a, b) * 100.0, 2),
            "sec": {s: round((_cum(sec_d[s], a, b) - m) * 100.0, 2) for s in factor_sectors if s in sec_d},
        }

    for h, k in sorted((int(h), int(k)) for h, k in mk.items()):
        for r, (a, b, _) in enumerate(_picks(L, h, k, False), start=1):
            rec = record("market", r, h, a, b)
            span = {5: "week", 21: "month", 63: "quarter"}.get(h, f"{h} days")
            rec["label"] = f"{'Worst' if r == 1 else 'Next-worst'} {span} for the market" if k > 1 else f"Worst {span} for the market"
            out.append(rec)
    for h, k in sorted((int(h), int(k)) for h, k in fxs.items()):
        for r, (a, b, _) in enumerate(_picks(Lx, h, k, True), start=1):
            rec = record("fx", r, h, a, b)
            span = {5: "week", 21: "month", 63: "quarter"}.get(h, f"{h} days")
            rec["label"] = f"Sharpest rupee {span}"
            out.append(rec)
    return out


def ewma_vol(x: np.ndarray, half_life: float) -> float:
    lam = 0.5 ** (1.0 / half_life)
    w = lam ** np.arange(len(x) - 1, -1, -1, dtype=float)
    w /= w.sum()
    mu = float(w @ x)
    return math.sqrt(float((w * (x - mu) ** 2).sum()))


def market_context(m_d: np.ndarray, dates: pd.DatetimeIndex, half_life: float = 30.0, trading_days: int = 250) -> dict[str, Any]:
    """How violent the stored market history has been: the numbers a shock size is read against."""
    T = len(m_d)
    L = np.concatenate([[1.0], np.cumprod(1.0 + m_d)])

    def worst(h: int) -> float | None:
        if T <= h:
            return None
        win = L[h:] / L[:-h] - 1.0
        return round(float(win.min()) * 100.0, 1)

    def freq(h: int, drop: float) -> float | None:
        if T <= h:
            return None
        win = L[h:] / L[:-h] - 1.0
        return round(float((win <= -drop / 100.0).mean()) * 100.0, 1)

    tail = m_d[-250:]
    ew = ewma_vol(m_d, half_life) * math.sqrt(trading_days) * 100.0
    long = float(np.std(tail, ddof=1)) * math.sqrt(trading_days) * 100.0 if len(tail) > 30 else None
    peak = float(L.max())
    hi = float(L[-250:].max()) if T > 250 else peak
    return {
        "years": round(T / trading_days, 1), "vol_now": round(ew, 1), "vol_year": None if long is None else round(long, 1),
        "vol_ratio": None if not long else round(ew / long, 2),
        "worst": {"1d": round(float(m_d.min()) * 100.0, 1), "5d": worst(5), "21d": worst(21), "63d": worst(63)},
        "drop_freq": {"10_in_21d": freq(21, 10), "20_in_63d": freq(63, 20), "30_in_250d": freq(250, 30)},
        "dd_pct": round((float(L[-1]) / hi - 1.0) * 100.0, 1),
        "from": dates[0].strftime("%Y-%m-%d"), "to": dates[-1].strftime("%Y-%m-%d"),
    }


PRESETS = [
    {"id": "crash10", "label": "Sharp sell-off", "mkt": -10, "fx": None, "rate": 0, "desc": "The KSE-100 falls 10%."},
    {"id": "crash20", "label": "Bear market", "mkt": -20, "fx": None, "rate": 0, "desc": "The KSE-100 falls 20%."},
    {"id": "crash35", "label": "Crash", "mkt": -35, "fx": None, "rate": 0, "desc": "The KSE-100 falls 35%."},
    {"id": "rate3", "label": "Rate shock", "mkt": None, "fx": None, "rate": 3, "desc": "The policy rate rises 3 points."},
    {"id": "rate-3", "label": "Rate cuts", "mkt": None, "fx": None, "rate": -3, "desc": "The policy rate falls 3 points."},
    {"id": "pkr10", "label": "Rupee slide", "mkt": None, "fx": 10, "rate": 0, "desc": "USD/PKR rises 10% (the rupee loses about 9% of its value)."},
    {"id": "pkr25", "label": "Currency crisis", "mkt": None, "fx": 25, "rate": 0, "desc": "USD/PKR rises 25%."},
    {"id": "stag", "label": "Stagflation", "mkt": -15, "fx": 15, "rate": 3, "desc": "Market -15%, USD/PKR +15% and the policy rate +3 points together."},
    {"id": "rally", "label": "Relief rally", "mkt": 15, "fx": None, "rate": 0, "desc": "The KSE-100 rises 15%."},
]
