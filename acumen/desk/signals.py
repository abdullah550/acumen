"""Market-wide alert signals for every share in the risk model: unusual moves, volume, volatility, price extremes and stale quotes.

The app picks out the ones that concern the person's holdings. Everything here is a plain statistic of the stored bars, so the same
reading is available for every share, held or not.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

from .model import ewma_weights


def volumes_on(index: pd.DatetimeIndex, bars: dict[str, pd.DataFrame], ids: list[str]) -> pd.DataFrame:
    """Traded volume per day; a day without a bar is a day without trading (zero), never a carried-forward number."""
    cols = {}
    for i in ids:
        b = bars.get(i)
        if b is None or "volume" not in b:
            continue
        s = b["volume"].astype(float)
        s = s[~s.index.duplicated(keep="last")]
        cols[i] = s.reindex(index).fillna(0.0)
    return pd.DataFrame(cols, index=index)


def compute(px: pd.DataFrame, ret: pd.DataFrame, vol: pd.DataFrame, opn: pd.DataFrame, last_bar: dict[str, pd.Timestamp], asof: pd.Timestamp, half_life: float = 30.0) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for i in px.columns:
        s = px[i].dropna()
        r = ret[i].dropna()
        sig: dict[str, Any] = {}
        if len(r) >= 40:
            hist = r.iloc[-121:-1].to_numpy()
            w = ewma_weights(len(hist), half_life)
            mu = float(w @ hist)
            sd = math.sqrt(float((w * (hist - mu) ** 2).sum()))
            sig["z1"] = round(float(r.iloc[-1]) / sd, 2) if sd > 1e-9 else None
            r20, r250 = r.iloc[-20:], r.iloc[-250:]
            sd250 = float(r250.std(ddof=1)) if len(r250) > 60 else None
            sig["vr"] = round(float(r20.std(ddof=1)) / sd250, 2) if sd250 and sd250 > 1e-9 else None
        if len(s) > 6:
            sig["r5"] = round((float(s.iloc[-1]) / float(s.iloc[-6]) - 1.0) * 100.0, 2)
        if len(s) >= 60:
            win = s.iloc[-252:]
            hi, lo = float(win.max()), float(win.min())
            last = float(s.iloc[-1])
            sig["dd"] = round((last / hi - 1.0) * 100.0, 1) if hi > 0 else None
            sig["hi"] = int(last >= hi * 0.995)
            sig["lo"] = int(last <= lo * 1.005)
        v = vol[i] if i in vol else None
        if v is not None and len(v) > 25:
            last_v = float(v.iloc[-1])
            base = v.iloc[-21:-1]
            med = float(base.median())
            sig["rvol"] = round(last_v / med, 2) if med > 0 else None
            sig["z0"] = int((v.iloc[-20:] <= 0).sum())
        o = opn[i] if i in opn else None
        if o is not None and len(s) > 2:
            o_last, c_prev = o.iloc[-1], float(s.iloc[-2])
            if pd.notna(o_last) and o_last > 0 and c_prev > 0:
                sig["gap"] = round((float(o_last) / c_prev - 1.0) * 100.0, 2)
        lb = last_bar.get(i)
        sig["stale"] = int((asof - lb).days) if lb is not None else None
        out[i] = sig
    return out
