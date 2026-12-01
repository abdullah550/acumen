"""Which company announcements matter to a shareholder, and what they are.

The portal lists every filing. The Radar needs five kinds, because each calls for a look at the position:

* ``results``: the financial results are out (price-sensitive; check how the share took them);
* ``board``: a board meeting is to be held (results and dividends are usually decided at one, so this is the early warning);
* ``dividend``, ``bonus``, ``rights``: a corporate action (the price drops by about the payout on the day the share goes ex it);
* plus two kinds that are kept for the table but raise no alert: ``agm`` (a general meeting) and ``report`` (the printed accounts).

A title is matched by wording, in the order above, so "Board meeting to consider the financial results" is a board meeting, not
results. Wording differs between companies, so a title that matches nothing is dropped rather than guessed at.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Any

MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_MON = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_DAY = r"(\d{1,2})(?:st|nd|rd|th)?"
# "December 5, 2026", "5 December 2026", "05-12-2026", "2026-12-05"
_DATES = [
    (re.compile(rf"\b({_MON})\.?\s+{_DAY},?\s+(\d{{4}})\b", re.I), lambda m: (m.group(3), m.group(1), m.group(2))),
    (re.compile(rf"\b{_DAY}\s+({_MON})\.?,?\s+(\d{{4}})\b", re.I), lambda m: (m.group(3), m.group(2), m.group(1))),
    (re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b"), lambda m: (m.group(1), m.group(2), m.group(3))),
    (re.compile(r"\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b"), lambda m: (m.group(3), m.group(2), m.group(1))),
]

_BOARD = re.compile(r"\b(?:board|directors?)(?: of directors)?(?:'s|s')?\s+(?:meeting|mtg)|\bmeeting of (?:the )?(?:board|directors)|\bbod meeting|\bboard meeting", re.I)
_RESULTS = re.compile(r"financial results?|\bresults? (?:for|of)\b|\bunaudited (?:accounts|results|financial)|\b(?:quarterly|half[- ]yearly|annual|nine[- ]months?|interim) (?:financial )?(?:results|accounts)\b", re.I)
_REPORT = re.compile(r"transmission of|annual report|quarterly report|half[- ]yearly report|report for the (?:year|quarter|period|half)", re.I)
_RIGHTS = re.compile(r"\bright(?:s)?[- ]?(?:shares?|issue|offering|entitlement)|\bright shares?\b", re.I)
_BONUS = re.compile(r"\bbonus\b|stock dividend", re.I)
_DIVIDEND = re.compile(r"dividend|entitlement|pay-?out|book[- ]?closure|closure of (?:the )?(?:share )?transfer books|transfer books", re.I)
_AGM = re.compile(r"general meeting|\bagm\b|\begm\b|\beogm\b", re.I)


def find_date(text: str) -> str | None:
    """The first calendar date written in ``text`` (several layouts), as ``YYYY-MM-DD``; ``None`` when there is none or it is not a real date."""
    best: tuple[int, str] | None = None
    for rx, pick in _DATES:
        m = rx.search(text)
        if not m:
            continue
        year, month, day = pick(m)
        try:
            mon = int(month) if str(month).isdigit() else MONTHS[str(month)[:3].lower()]
            d = dt.date(int(year), mon, int(day)).isoformat()
        except (KeyError, ValueError):
            continue
        if best is None or m.start() < best[0]:
            best = (m.start(), d)
    return best[1] if best else None


def event_date(title: str, kind: str) -> str | None:
    """The date an event is *held* or *takes effect*, when the title says so ("... on December 5, 2026", "book closure from ... to ...").

    Results titles give the end of the period they cover, which is not an event date, so they get none.
    """
    if kind not in ("board", "dividend", "bonus", "rights", "agm"):
        return None
    m = re.search(r"(?:\bheld on|\bon|\bdated|\bfrom|\bdate:?)\s+(.{6,40})", title, re.I)
    return find_date(m.group(1)) if m else None


def classify(title: str) -> dict[str, Any] | None:
    """``{"kind": ..., "on": date | None}`` for a title that matters to a shareholder, else ``None``."""
    t = " ".join(str(title or "").split())
    if not t:
        return None
    if _BOARD.search(t):
        kind = "board"
    elif _RIGHTS.search(t):
        kind = "rights"
    elif _BONUS.search(t):
        kind = "bonus"
    elif _DIVIDEND.search(t) and not _RESULTS.search(t):
        kind = "dividend"
    elif _RESULTS.search(t) and not _REPORT.search(t):
        kind = "results"
    elif _AGM.search(t):
        kind = "agm"
    elif _REPORT.search(t):
        kind = "report"
    elif _DIVIDEND.search(t):
        kind = "dividend"
    else:
        return None
    return {"kind": kind, "on": event_date(t, kind)}


def build(raw: dict[str, Any] | None, symbols: set[str] | None, today: str, *, days: int = 75, cap: int = 2500) -> dict[str, Any]:
    """The rows the Radar reads: recent announcements of the kinds above for known symbols, newest first.

    ``raw`` is what ``fetch.psx_events`` kept (``{"items": [...], "asof": ...}``). ``today`` is ``YYYY-MM-DD``.
    """
    raw = raw or {}
    cutoff = (dt.date.fromisoformat(today) - dt.timedelta(days=days)).isoformat()
    out: list[dict[str, Any]] = []
    for x in raw.get("items", []):
        if not isinstance(x, dict) or str(x.get("date", "")) < cutoff:
            continue
        sym = str(x.get("symbol", "")).upper()
        if not sym or (symbols and sym not in symbols):
            continue
        c = classify(x.get("title", ""))
        if c is None:
            continue
        row: dict[str, Any] = {"sym": sym, "date": x["date"], "kind": c["kind"], "title": " ".join(str(x["title"]).split())[:160]}
        if c["on"]:
            row["on"] = c["on"]
        if x.get("time"):
            row["time"] = x["time"]
        if x.get("doc"):
            row["doc"] = x["doc"]
        out.append(row)
    out.sort(key=lambda e: (e["date"], e.get("time", ""), e["sym"]), reverse=True)
    return {"items": out[:cap], "asof": raw.get("asof")}
