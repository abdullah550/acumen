"""A factor model of Pakistani shares: the market (KSE-100), the rupee (USD/PKR) and one factor per sector.

Every share's return is explained as

    r  =  a  +  beta * market  +  gamma * usdpkr  +  delta * (own sector - market)  +  e

* ``beta``, ``gamma`` and ``delta`` are measured by least squares on overlapping 5-day returns over all the stored history (about five
  years). Five-day returns, not daily ones, because many Pakistani shares trade thinly: a quiet share reacts to the market a day late,
  which daily returns misread as a low beta. Each loading is then pulled part of the way towards a neutral value (shrinkage), because
  a loading measured on noisy data is more extreme than the truth on average.
* The sector factor of a share leaves the share itself out, so that a small sector does not "explain" its own members.
* Factor covariances and each share's own (residual) risk weight recent days more (a half-life of 90 trading days), so the model
  reflects the current market rather than the average of five years. The result is expressed per day.
* A sector with fewer than ``min_sector_members`` shares gets no factor of its own: its shares load on the market and the rupee only,
  which shows up as a larger residual.

What it cannot do: it is a statistical summary of the past. It says nothing about a share's business, it understates how correlations
rise in a real crash, and the rupee loading is mostly estimated from the 2022-23 devaluation because little else moved it.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd

MARKET, FX = "Market", "USD/PKR"
WINDOWS = (("1d", 1), ("1w", 5), ("1m", 21), ("3m", 63), ("6m", 126), ("1y", 250))
WIN_LABEL = {"1d": "1 day", "1w": "1 week", "1m": "1 month", "3m": "3 months", "6m": "6 months", "ytd": "This year", "1y": "1 year"}
WIN_ORDER = ("1d", "1w", "1m", "3m", "6m", "ytd", "1y")
DAILY_CLIP = 0.25  # a daily move beyond this is treated as a data fault
MULTI_CLIP = 0.5


def ewma_weights(n: int, half_life: float) -> np.ndarray:
    """Weights for ``n`` observations, oldest first, summing to one, halving every ``half_life`` observations back."""
    if n <= 0:
        return np.zeros(0)
    lam = 0.5 ** (1.0 / max(half_life, 1e-9))
    w = lam ** np.arange(n - 1, -1, -1, dtype=float)
    return w / w.sum()


def capped_weights(raw: pd.Series, cap: float, iters: int = 25) -> pd.Series:
    """Weights proportional to ``raw`` but no weight above ``cap``; the excess is spread over the rest. Missing or non-positive raw weights become the median."""
    r = raw.astype(float).copy()
    pos = r[(r > 0) & np.isfinite(r)]
    r = r.where((r > 0) & np.isfinite(r), float(pos.median()) if len(pos) else 1.0)
    w = r / r.sum()
    cap = max(cap, 1.0 / max(len(w), 1) + 1e-9)
    for _ in range(iters):
        over = w > cap
        if not over.any():
            break
        excess = float((w[over] - cap).sum())
        w[over] = cap
        under = ~over
        base = float(w[under].sum())
        if base <= 0:
            break
        w[under] = w[under] + excess * w[under] / base
    return w / w.sum()


def prices_on(index: pd.DatetimeIndex, bars: dict[str, pd.DataFrame], ids: list[str], col: str = "close") -> pd.DataFrame:
    """One column per id on the market's trading days. A day without a bar keeps the previous value (no trade, no move); before a share's first bar it is empty."""
    cols = {}
    for i in ids:
        b = bars.get(i)
        if b is None or col not in b:
            continue
        s = b[col].astype(float)
        s = s[~s.index.duplicated(keep="last")]
        cols[i] = s.reindex(index.union(s.index)).sort_index().ffill().reindex(index)
    return pd.DataFrame(cols, index=index)


def _roll(r: np.ndarray, k: int) -> np.ndarray:
    """Compounded k-day returns from daily returns (first k entries empty)."""
    lvl = np.cumprod(1.0 + np.where(np.isfinite(r), r, 0.0))
    out = np.full(len(r), np.nan)
    if len(r) > k:
        out[k:] = lvl[k:] / lvl[:-k] - 1.0
    return out


def _wcov(x: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Weighted covariance of the columns of ``x`` (rows are observations, ``w`` sums to one), with the usual small-sample correction."""
    mu = w @ x
    d = x - mu
    c = (d * w[:, None]).T @ d
    return c / max(1.0 - float((w * w).sum()), 1e-9)


@dataclass
class Fit:
    ids: list[str]
    names: list[str]  # factor names: market, rupee, then sectors
    kinds: list[str]
    factor_sector: dict[str, int]  # sector name -> factor index
    B: np.ndarray  # N x K loadings (decimal per decimal)
    iv: np.ndarray  # N daily residual volatility, percent
    F: np.ndarray  # K x K daily covariance of the factors, percent squared, recent days weighted more
    F_stress: np.ndarray  # the same over the whole history, equally weighted: how the factors moved together in the worst of it, rupee crisis included
    r2: np.ndarray
    obs: np.ndarray
    sector_of: dict[str, str]
    weights: pd.Series  # market-proxy weight of each share
    daily: pd.DataFrame  # daily factor returns (decimal), T x K, columns = names (sectors relative to the market)
    ret: pd.DataFrame  # daily share returns (decimal)
    sector_ret: pd.DataFrame  # daily cap-weighted return of every sector (absolute, not relative), for every sector with a member
    diag: dict[str, Any] = field(default_factory=dict)


def fit(px: pd.DataFrame, mkt: pd.Series, fx: pd.Series, sector_of: dict[str, str], weight_raw: pd.Series, p: dict[str, Any]) -> Fit:
    ids = list(px.columns)
    hz = int(p.get("beta_horizon_days", 5))
    half_life = float(p.get("half_life_days", 90))
    window = int(p.get("window_days", 504))
    min_members = int(p.get("min_sector_members", 4))
    shrink = {"market": 0.25, "sector": 0.25, "fx": 0.5, **(p.get("shrink") or {})}
    floor = float(p.get("idio_floor_pct", 0.6))
    index = px.index
    T, N = px.shape

    ret = px.pct_change(fill_method=None).clip(-DAILY_CLIP, DAILY_CLIP)
    m_d = mkt.reindex(index).ffill().pct_change(fill_method=None).clip(-DAILY_CLIP, DAILY_CLIP).fillna(0.0).to_numpy()
    x_d = fx.reindex(index).ffill().pct_change(fill_method=None).clip(-DAILY_CLIP, DAILY_CLIP).fillna(0.0).to_numpy()
    R = ret.to_numpy()
    Mk = np.isfinite(R)
    R0 = np.where(Mk, R, 0.0)
    w = capped_weights(weight_raw.reindex(ids), float(p.get("weight_cap", 0.05)))
    wv = w.to_numpy()

    sectors = sorted({sector_of.get(i) or "Other" for i in ids})
    members = {s: [k for k, i in enumerate(ids) if (sector_of.get(i) or "Other") == s] for s in sectors}
    factor_secs = [s for s in sectors if len(members[s]) >= min_members and s != "Other"]
    # Cap-weighted daily return of every sector (all members), and with each member left out in turn
    num, den, sec_d = {}, {}, {}
    for s in sectors:
        idx = members[s]
        num[s] = (R0[:, idx] * wv[idx]).sum(axis=1)
        den[s] = (Mk[:, idx] * wv[idx]).sum(axis=1)
        sec_d[s] = np.where(den[s] > 0, num[s] / np.where(den[s] > 0, den[s], 1.0), 0.0)

    m5 = _roll(m_d, hz)
    x5 = _roll(x_d, hz)
    sec5 = {s: _roll(sec_d[s], hz) for s in sectors}
    rel_d = {s: sec_d[s] - m_d for s in factor_secs}
    rel5 = {s: sec5[s] - m5 for s in factor_secs}
    Y5 = (px / px.shift(hz) - 1.0).clip(-MULTI_CLIP, MULTI_CLIP).to_numpy()

    names = [MARKET, FX] + factor_secs
    kinds = ["market", "fx"] + ["sector"] * len(factor_secs)
    K = len(names)
    fidx = {s: 2 + k for k, s in enumerate(factor_secs)}

    # Factor covariance on the last `window` rows (recent days weighted more) and over the whole history (equal weights, for stress propagation)
    lo = max(hz, T - window)
    FR = np.column_stack([m5, x5] + [rel5[s] for s in factor_secs])[lo:]
    FR = FR[np.isfinite(FR).all(axis=1)]
    wf = ewma_weights(len(FR), half_life)
    F = _wcov(FR * 100.0, wf) / hz if len(FR) > 20 else np.eye(K)
    FRfull = np.column_stack([m5, x5] + [rel5[s] for s in factor_secs])
    FRfull = FRfull[np.isfinite(FRfull).all(axis=1)] * 100.0
    F_stress = np.cov(FRfull, rowvar=False) / hz if len(FRfull) > 60 else F.copy()

    B = np.zeros((N, K))
    r2 = np.zeros(N)
    obs = np.zeros(N, dtype=int)
    raw = np.full((N, 3), np.nan)
    for k, i in enumerate(ids):
        s = sector_of.get(i) or "Other"
        cols = [m5, x5]
        has_sec = s in fidx
        if has_sec:
            ni = den[s] - wv[k] * Mk[:, k]
            si = np.where(ni > 1e-12, (num[s] - wv[k] * R0[:, k]) / np.where(ni > 1e-12, ni, 1.0), 0.0)
            cols.append(_roll(si, hz) - m5)
        X = np.column_stack(cols)
        y = Y5[:, k]
        ok = np.isfinite(y) & np.isfinite(X).all(axis=1)
        n = int(ok.sum())
        obs[k] = n
        if n < 40:
            B[k, 0] = 1.0
            continue
        A = np.column_stack([np.ones(n), X[ok]])
        coef, *_ = np.linalg.lstsq(A, y[ok], rcond=None)
        res = y[ok] - A @ coef
        sst = float(((y[ok] - y[ok].mean()) ** 2).sum())
        r2[k] = 1.0 - float((res * res).sum()) / sst if sst > 0 else 0.0
        raw[k, 0], raw[k, 1] = coef[1], coef[2]
        if has_sec:
            raw[k, 2] = coef[3]
    # Shrinkage: market towards 1, rupee and sector towards the median of the share's own sector
    for s in sectors:
        idx = members[s]
        med_x = np.nanmedian(raw[idx, 1]) if np.isfinite(raw[idx, 1]).any() else 0.0
        med_s = np.nanmedian(raw[idx, 2]) if s in fidx and np.isfinite(raw[idx, 2]).any() else 0.0
        for k in idx:
            if not np.isfinite(raw[k, 0]):
                continue
            B[k, 0] = (1 - shrink["market"]) * raw[k, 0] + shrink["market"] * 1.0
            B[k, 1] = (1 - shrink["fx"]) * raw[k, 1] + shrink["fx"] * med_x
            if s in fidx:
                B[k, fidx[s]] = (1 - shrink["sector"]) * raw[k, 2] + shrink["sector"] * med_s

    # Each share's own risk: what the factors leave unexplained, recent days weighted more
    iv = np.full(N, floor)
    FRall = np.column_stack([m5, x5] + [rel5[s] for s in factor_secs])
    for k in range(N):
        y = Y5[:, k]
        e = y - FRall @ B[k]
        ok = np.isfinite(e)
        e = e[ok][-window:]
        if len(e) < 40:
            continue
        we = ewma_weights(len(e), half_life)
        d = e - float(we @ e)
        var5 = float((we * d * d).sum()) / max(1.0 - float((we * we).sum()), 1e-9)
        iv[k] = max(math.sqrt(max(var5, 0.0) / hz) * 100.0, floor)

    daily = pd.DataFrame(np.column_stack([m_d, x_d] + [rel_d[s] for s in factor_secs]), index=index, columns=names)
    sector_ret = pd.DataFrame({s: sec_d[s] for s in sectors if den[s].any()}, index=index)
    return Fit(ids=ids, names=names, kinds=kinds, factor_sector=fidx, B=B, iv=iv, F=F, F_stress=F_stress, r2=r2, obs=obs, sector_of=sector_of, weights=w, daily=daily, ret=ret,
               sector_ret=sector_ret, diag={"observations": int(len(FR)), "factor_sectors": len(factor_secs)})


def model_vol(f: Fit) -> np.ndarray:
    """Each share's daily volatility (percent) implied by the model."""
    sys_var = np.einsum("nk,kl,nl->n", f.B, f.F, f.B)
    return np.sqrt(np.maximum(sys_var, 0.0) + f.iv ** 2)


def window_returns(close: pd.Series, asof: pd.Timestamp) -> dict[str, float | None]:
    """Percent return over each standard window ending on the last bar, by trading days; ``ytd`` from the last close of the previous year."""
    s = close.dropna()
    out: dict[str, float | None] = {k: None for k in WIN_ORDER}
    if len(s) < 2:
        return out
    last = float(s.iloc[-1])
    for key, n in WINDOWS:
        if len(s) > n:
            out[key] = (last / float(s.iloc[-1 - n]) - 1.0) * 100.0
    prev = s[s.index.year < asof.year]
    if len(prev):
        out["ytd"] = (last / float(prev.iloc[-1]) - 1.0) * 100.0
    return out


def cum_returns(daily: np.ndarray, index: pd.DatetimeIndex, asof: pd.Timestamp) -> dict[str, float | None]:
    """Same windows as ``window_returns`` from a series of daily returns (decimal)."""
    out: dict[str, float | None] = {k: None for k in WIN_ORDER}
    T = len(daily)
    for key, n in WINDOWS:
        if T > n:
            out[key] = (float(np.prod(1.0 + daily[T - n:])) - 1.0) * 100.0
    mask = index.year < asof.year
    if mask.any():
        first = int(np.argmax(~mask))
        out["ytd"] = (float(np.prod(1.0 + daily[first:])) - 1.0) * 100.0
    return out
