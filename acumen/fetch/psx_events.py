"""Company announcements from the PSX data portal (``POST /announcements``, type C), kept for the Risk Desk's Radar.

The portal lists every filing a listed company makes: financial results, notices of board meetings, dividends, bonus and right
shares, general meetings and much else. This module reads the recent ones, merges them into a rolling copy kept with the price
history (so a failed run costs nothing and every run only asks for the days since the last good one), and returns them as
plain rows. ``acumen.desk.events`` decides which of them matter and what they are.

It is context for the Radar, never a reason to lose the prices: any failure here leaves the copy from the last good run in place
and says so on the data health line.
"""

from __future__ import annotations

import datetime as dt
import time
from typing import Any, Callable

from ..config import Config
from ..model import SourceStatus
from ..store import HistoryStore, StoreLocked
from . import psx_dps as dps_mod
from .common import pkt_now, status
from .http import Client, FetchError

STORE_NAME = "psx_events"
NODES = "psx_nodes"  # the node the main PSX fetch found (shared, so this does not probe again)

Log = Callable[[str], None]


def item_key(x: dict[str, Any]) -> tuple[str, str, str, str]:
    return (x["date"], x.get("time") or "", x["symbol"], x["title"])


def valid(x: Any) -> bool:
    return isinstance(x, dict) and all(isinstance(x.get(k), str) and x.get(k) for k in ("date", "symbol", "title"))


def merge(old: list[dict[str, Any]], new: list[dict[str, Any]], today: dt.date, keep_days: int) -> list[dict[str, Any]]:
    """The saved rows plus the new ones (a new row replaces its saved twin), without anything older than ``keep_days``, newest first."""
    rows: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for x in [*old, *new]:
        if valid(x):
            rows[item_key(x)] = {k: x.get(k) for k in ("date", "time", "symbol", "name", "title", "doc")}
    cutoff = (today - dt.timedelta(days=keep_days)).isoformat()
    kept = [x for x in rows.values() if x["date"] >= cutoff]
    kept.sort(key=lambda x: (x["date"], x.get("time") or "", x["symbol"], x["title"]), reverse=True)
    return kept


def _window_start(saved_asof: str | None, have_rows: bool, today: dt.date, ecfg: dict[str, Any]) -> dt.date:
    """From when to ask: the first run reaches back ``first_lookback_days``; later ones start a few days before the last good run."""
    first = int(ecfg.get("first_lookback_days", 75))
    overlap = int(ecfg.get("overlap_days", 3))
    if saved_asof and have_rows:
        try:
            back = (today - dt.date.fromisoformat(saved_asof)).days + overlap
        except ValueError:
            back = first
        return today - dt.timedelta(days=min(max(back, overlap), first))
    return today - dt.timedelta(days=first)


def fetch_events(
    cfg: Config,
    store: HistoryStore,
    http: Client,
    *,
    log: Log = print,
    now: dt.datetime | None = None,
    network: bool = True,
    dps: dps_mod.Dps | None = None,
) -> tuple[dict[str, Any], list[SourceStatus]]:
    """``({"items": [...], "asof": "YYYY-MM-DD" | None}, health lines)``. With ``network=False`` only the saved copy is read."""
    ecfg = cfg.get_path("data.psx.events", {}) or {}
    saved = store.load_json(STORE_NAME, {}) or {}
    old = [x for x in saved.get("items", []) if valid(x)]
    asof = saved.get("asof") if isinstance(saved.get("asof"), str) else None
    result = {"items": old, "asof": asof}
    if not ecfg.get("enabled", True) or not network:
        return result, []

    t0 = time.time()
    now = now or dt.datetime.now(dt.timezone.utc)
    today = pkt_now(now).date()
    keep_days = int(ecfg.get("keep_days", 120))
    page_size, max_pages = int(ecfg.get("page_size", 100)), int(ecfg.get("max_pages", 12))
    start = _window_start(asof, bool(old), today, ecfg)

    if dps is None:
        pcfg = cfg.get_path("data.psx", {}) or {}
        dps = dps_mod.Dps(http, interval=float(pcfg.get("min_interval_s", 1.2)), state=store.load_json(NODES, {}) or {}, log=log)
    got: list[dict[str, Any]] = []
    complete, problem, unreadable = False, None, 0
    try:
        if not dps.ensure_node():
            raise FetchError("no node of the portal served data" + (f" ({dps.token_note})" if dps.token_note else ""))
        for page in range(max_pages):
            rows, total, on_page, skipped = dps.announcements_page(start, today, kind="C", count=page_size, offset=page * page_size)
            got.extend(rows)
            unreadable += len(skipped)
            # the last page is the one that is short, or that reaches the portal's own count (rows that cannot be read still count)
            if on_page < page_size or (total is not None and (page + 1) * page_size >= total):
                complete = True
                break
    except StoreLocked:
        raise
    except FetchError as exc:
        problem = str(exc)

    items = merge(old, got, today, keep_days)
    if got and not complete and problem is None:
        problem = f"more than {max_pages * page_size} announcements since {start.isoformat()}; the oldest are not in this copy"
    if problem is None or got:
        # a page that failed part way still brought rows worth keeping, but the copy is only complete to today when the last page was short
        asof = today.isoformat() if complete else asof
        result = {"items": items, "asof": asof}
        store.save_json(STORE_NAME, {**result, "fetched_at": now.strftime("%Y-%m-%dT%H:%M:%SZ")})
    if problem is None:
        msg = f"{len(got)} announcement{'' if len(got) == 1 else 's'} since {start.isoformat()}, {len(items)} kept" + (f"; {unreadable} row{'' if unreadable == 1 else 's'} without a share symbol were skipped" if unreadable else "")
        log(f"  psx events: {msg}")
        return result, [status("psx_events", True, msg, items=len(items), started=t0, now=now)]
    log(f"  psx events: {problem}")
    shown = f"showing the copy saved on {asof}" if asof else "none saved yet"
    return result, [status("psx_events", False, f"{problem}; {shown}", items=len(result["items"]), started=t0, now=now)]
