"""Company announcements and payouts from the PSX data portal, kept for the Risk Desk's Radar.

Two lists are read, both from the portal's own pages:

* **Announcements** (``POST /announcements``, type C): every filing a listed company makes. Only the ones that matter to the Radar are
  kept (financial results and board-meeting notices; ``acumen.desk.events`` says which), merged into a rolling copy so that a failed run costs
  nothing and every run only asks for the days since the last good one.
* **Payouts** (``POST /payouts``): dividends, bonus and right shares with the days the share transfer books close. The portal ignores the
  dates it is asked for and lists its latest entries newest first, so a run reads pages until it reaches announcements older than it needs.

It is context for the Radar, never a reason to lose the prices: any failure here leaves the copy from the last good run in place and says so
on the data health line.
"""

from __future__ import annotations

import datetime as dt
import time
from typing import Any, Callable

from ..config import Config
from ..desk.events import classify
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


def payout_key(x: dict[str, Any]) -> tuple[str, str, str, str]:
    return (x["date"], x.get("time") or "", x["symbol"], x["text"])


def valid_payout(x: Any) -> bool:
    return isinstance(x, dict) and all(isinstance(x.get(k), str) and x.get(k) for k in ("date", "symbol", "text"))


def merge(old: list[dict[str, Any]], new: list[dict[str, Any]], today: dt.date, keep_days: int) -> list[dict[str, Any]]:
    """The saved announcements plus the new ones (a new row replaces its saved twin), only those that matter to the Radar and no older than ``keep_days``, newest first."""
    rows: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for x in [*old, *new]:
        if valid(x) and classify(x["title"]) is not None:
            rows[item_key(x)] = {k: x.get(k) for k in ("date", "time", "symbol", "name", "title", "doc")}
    cutoff = (today - dt.timedelta(days=keep_days)).isoformat()
    kept = [x for x in rows.values() if x["date"] >= cutoff]
    kept.sort(key=lambda x: (x["date"], x.get("time") or "", x["symbol"], x["title"]), reverse=True)
    return kept


def merge_payouts(old: list[dict[str, Any]], new: list[dict[str, Any]], today: dt.date, keep_days: int) -> list[dict[str, Any]]:
    """The saved payouts plus the new ones: announced within ``keep_days``, or with a book closure that has not ended more than ten days ago."""
    rows: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for x in [*old, *new]:
        if valid_payout(x):
            rows[payout_key(x)] = {k: x.get(k) for k in ("date", "time", "symbol", "text", "from", "to")}
    cutoff = (today - dt.timedelta(days=keep_days)).isoformat()
    closed = (today - dt.timedelta(days=10)).isoformat()
    kept = [x for x in rows.values() if x["date"] >= cutoff or str(x.get("to") or "") >= closed]
    kept.sort(key=lambda x: (x["date"], x.get("time") or "", x["symbol"], x["text"]), reverse=True)
    return kept


def _window_start(saved_asof: str | None, have_rows: bool, today: dt.date, ecfg: dict[str, Any]) -> dt.date:
    """From when to ask for announcements: the first run reaches back ``first_lookback_days``; later ones start a few days before the last good run."""
    first = int(ecfg.get("first_lookback_days", 35))
    overlap = int(ecfg.get("overlap_days", 3))
    if saved_asof and have_rows:
        try:
            back = (today - dt.date.fromisoformat(saved_asof)).days + overlap
        except ValueError:
            back = first
        return today - dt.timedelta(days=min(max(back, overlap), first))
    return today - dt.timedelta(days=first)


def _read_announcements(dps: dps_mod.Dps, start: dt.date, today: dt.date, page_size: int, max_pages: int, into: list[dict[str, Any]]) -> tuple[bool, int]:
    """Appends the rows to ``into`` page by page and returns ``(complete, rows that could not be read)``. A ``FetchError`` leaves the pages already read in ``into``."""
    unreadable = 0
    for page in range(max_pages):
        rows, total, on_page, skipped = dps.announcements_page(start, today, kind="C", count=page_size, offset=page * page_size)
        into.extend(rows)
        unreadable += len(skipped)
        # the last page is the one that is short, or that reaches the portal's own count (rows that cannot be read still count)
        if on_page < page_size or (total is not None and (page + 1) * page_size >= total):
            return True, unreadable
    return False, unreadable


def _read_payouts(dps: dps_mod.Dps, today: dt.date, lookback_days: int, page_size: int, max_pages: int, into: list[dict[str, Any]]) -> bool:
    """Appends the rows to ``into``, newest announcement first, until a page reaches announcements older than ``lookback_days``. Returns whether the list was read far enough."""
    cut = (today - dt.timedelta(days=lookback_days)).isoformat()
    start, end = today - dt.timedelta(days=lookback_days), today + dt.timedelta(days=120)
    for page in range(max_pages):
        rows, total, on_page, _skipped = dps.payouts_page(start, end, count=page_size, offset=page * page_size)
        into.extend(rows)
        dates = [r["date"] for r in rows]
        if on_page < page_size or (total is not None and (page + 1) * page_size >= total):
            return True
        if dates == sorted(dates, reverse=True) and dates and min(dates) < cut:  # reached the days that are no longer needed (a list in another order is read to the end instead)
            return True
    return False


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
    """``({"items": [...], "payouts": [...], "asof": "YYYY-MM-DD" | None, "payouts_asof": ...}, health lines)``. With ``network=False`` only the saved copy is read."""
    ecfg = cfg.get_path("data.psx.events", {}) or {}
    saved = store.load_json(STORE_NAME, {}) or {}
    old = [x for x in saved.get("items", []) if valid(x)]
    old_pay = [x for x in saved.get("payouts", []) if valid_payout(x)]
    asof = saved.get("asof") if isinstance(saved.get("asof"), str) else None
    pasof = saved.get("payouts_asof") if isinstance(saved.get("payouts_asof"), str) else None
    result: dict[str, Any] = {"items": old, "payouts": old_pay, "asof": asof, "payouts_asof": pasof}
    if not ecfg.get("enabled", True) or not network:
        return result, []

    t0 = time.time()
    now = now or dt.datetime.now(dt.timezone.utc)
    today = pkt_now(now).date()
    keep_days = int(ecfg.get("keep_days", 100))
    page_size, max_pages = int(ecfg.get("page_size", 100)), int(ecfg.get("max_pages", 60))
    pay_days, pay_pages = int(ecfg.get("payout_lookback_days", 90)), int(ecfg.get("payout_max_pages", 8))
    start = _window_start(asof, bool(old), today, ecfg)

    if dps is None:
        pcfg = cfg.get_path("data.psx", {}) or {}
        dps = dps_mod.Dps(http, interval=float(pcfg.get("min_interval_s", 1.2)), state=store.load_json(NODES, {}) or {}, log=log)
    problems: list[str] = []
    notes: list[str] = []
    got: list[dict[str, Any]] = []
    got_pay: list[dict[str, Any]] = []
    complete = pay_complete = False
    try:
        if not dps.ensure_node():
            raise FetchError("no node of the portal served data" + (f" ({dps.token_note})" if dps.token_note else ""))
        try:
            complete, unreadable = _read_announcements(dps, start, today, page_size, max_pages, got)
            notes.append(f"{len(got)} announcement{'' if len(got) == 1 else 's'} since {start.isoformat()}" + (f" ({unreadable} without a share symbol skipped)" if unreadable else ""))
            if not complete:
                problems.append(f"more than {max_pages * page_size} announcements since {start.isoformat()}; the oldest are not in this copy")
        except StoreLocked:
            raise
        except FetchError as exc:
            problems.append(f"announcements: {exc}")
        try:
            pay_complete = _read_payouts(dps, today, pay_days, page_size, pay_pages, got_pay)
            notes.append(f"{len(got_pay)} payout{'' if len(got_pay) == 1 else 's'} read")
            if not pay_complete:
                problems.append(f"payouts: the list is longer than {pay_pages * page_size} entries; the oldest are not in this copy")
        except StoreLocked:
            raise
        except FetchError as exc:
            problems.append(f"payouts: {exc}")
    except StoreLocked:
        raise
    except FetchError as exc:
        problems.append(str(exc))

    items = merge(old, got, today, keep_days)
    payouts = merge_payouts(old_pay, got_pay, today, keep_days)
    # a read that failed part way still brought rows worth keeping, but a copy is only complete to today when its last page was reached
    if complete:
        asof = today.isoformat()
    if pay_complete:
        pasof = today.isoformat()
    result = {"items": items, "payouts": payouts, "asof": asof, "payouts_asof": pasof}
    if got or got_pay or complete or pay_complete:
        store.save_json(STORE_NAME, {**result, "fetched_at": now.strftime("%Y-%m-%dT%H:%M:%SZ")})
    kept = f"{len(items)} announcements and {len(payouts)} payouts kept"
    if not problems:
        msg = f"{'; '.join(notes)}; {kept}"
        log(f"  psx events: {msg}")
        return result, [status("psx_events", True, msg, items=len(items) + len(payouts), started=t0, now=now)]
    shown = f"showing the copy saved on {asof or pasof}" if (asof or pasof) else "none saved yet"
    msg = f"{'; '.join(problems)}; {shown}"
    log(f"  psx events: {msg}")
    return result, [status("psx_events", False, msg, items=len(items) + len(payouts), started=t0, now=now)]
