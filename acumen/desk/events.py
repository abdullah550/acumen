"""Which company filings matter to a shareholder, and what they are.

Two lists from the PSX data portal reach this module (see ``fetch.psx_events``).

* **Announcements**, the filings of every listed company. Two kinds matter, because each calls for a look at the position:
  ``results`` (the financial results are out: price-sensitive, so check how the share took them) and ``board`` (a board meeting is called;
  results and dividends are decided at one, so it is the early warning). A title is matched by wording, and wording differs between
  companies, so a title that matches nothing is dropped rather than guessed at.
* **Payouts**: dividends, bonus and right shares, each with the days the share transfer books close. A share goes ex (it trades without the
  payout) about two trading days before the books close, and its price falls by about the payout, which is not a loss of value.

``build`` turns both into the one list of rows the Radar reads.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Any

import pandas as pd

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

_BOARD = re.compile(r"\b(?:board|directors?)(?: of directors)?(?:'s|s')?\s+(?:meeting|mtg)|\bmeeting of (?:the )?(?:board|directors)|\bbod meeting", re.I)
# A board meeting that is not the one that decides results and dividends, or that changes one already called
_BOARD_OTHER = re.compile(r"other\s+than|emergent|in\s+progress|postpone|\bre-?sc\w*dul|cancel|adjourn|outcome|decisions?\b", re.I)  # "RESCEDULE" is how some companies spell it
# A board meeting about something else (a company plan, a budget, an appointment), unless the title also says it takes up the accounts or a payout
_BOARD_ELSE = re.compile(r"company\s+plan|business\s+plan|budget|strateg|appointment|election\s+of|merger|amalgamation|scheme\s+of|borrowing|sukuk|\btfc|acquisition|restructuring", re.I)
_BOARD_MONEY = re.compile(r"financial|accounts?\b|results?\b|dividend|entitlement|bonus|right\s+(?:shares?|issue)|quarter|half[- ]?year|annual|\bhy\b|\bq[1-4]\b", re.I)
_RESULTS = re.compile(
    r"financial\s+results?"  # "Financial Results for the Quarter Ended ..."
    r"|\bresults?\s+(?:for|of)\s+(?:the\s+)?(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|half|nine|annual|quarter|year|period)\b"  # "Results for the Half Year", not "Result of Poll"
    r"|\bunaudited\s+(?:accounts|results|financial)"
    r"|\b(?:quarterly|half[- ]yearly|annual|nine[- ]months?|interim)\s+(?:financial\s+)?(?:results|accounts)\b", re.I)
# The printed report that follows the results ("Transmission of Quarterly Report", with the typos companies make), and corrections of an earlier filing
_REPORT = re.compile(r"\btr[a-z]*ssion\b|\b(?:annual|quarterly|half[- ]yearly)\s+reports?\b|\breports?\s+for\s+the\s+(?:year|quarter|period|half)", re.I)
_CORRECTION = re.compile(r"correct|corrigend|revised|amended|supplement|addendum", re.I)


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


def event_date(title: str) -> str | None:
    """The date a board meeting is *held*, when the title says so ("... to be held on December 5, 2026")."""
    m = re.search(r"(?:\bheld on|\bon|\bdated|\bdate:?)\s+(.{6,40})", title, re.I)
    return find_date(m.group(1)) if m else None


def classify(title: str) -> dict[str, Any] | None:
    """``{"kind": "results" | "board", "on": date | None}`` for a title that matters to a shareholder, else ``None``.

    "Board Meeting" and "Board meeting to consider the annual accounts" are ``board``; "Board Meeting Other Than Financial Results", an emergent
    meeting, a rescheduled one and the notes of one in progress are not. "Financial Results for the Quarter Ended ..." is ``results``, and the
    "Transmission of Quarterly Report" that comes weeks later is not (the numbers were out already).
    """
    t = " ".join(str(title or "").split())
    if not t or _REPORT.search(t):
        return None
    if _BOARD.search(t):
        if _BOARD_OTHER.search(t) or (_BOARD_ELSE.search(t) and not _BOARD_MONEY.search(t)):
            return None
        return {"kind": "board", "on": event_date(t)}
    if _RESULTS.search(t) and not _CORRECTION.search(t):
        return {"kind": "results", "on": None}
    return None


# ------------------------------------------------------------------ payouts
_MARK = re.compile(r"\(\s*([DBR])\s*\)", re.I)
_STAGE = re.compile(r"\(\s*(F|I{1,3}|IV|V|FINAL|INTERIM)\s*\)\s*$", re.I)
_STAGE_LABEL = {"F": "final", "FINAL": "final", "I": "1st interim", "II": "2nd interim", "III": "3rd interim", "IV": "4th interim", "V": "5th interim", "INTERIM": "interim"}
_KIND = {"D": "dividend", "B": "bonus", "R": "rights"}
_STRIP = " =,;:-"


def parse_payout(text: str) -> list[dict[str, Any]]:
    """The payouts in a portal "Dividend Announcement" cell: ``[{"kind": dividend | bonus | rights, "pct": percent of face value | None, "stage": ..., "note": ...}]``.

    The cell reads ``50% (i) (D)`` (a first interim cash dividend of 50%), ``60% (F) (D)`` (final), ``10% (B)`` (bonus shares), ``0 (R)`` or
    ``= 47% AT A PREMIUM RS. 24/- PER SHARE (R)`` (right shares), and may hold several. A zero dividend or bonus is nothing and is dropped.
    """
    t = " ".join(str(text or "").split())
    out: list[dict[str, Any]] = []
    pos = 0
    marked = False
    for m in _MARK.finditer(t):
        marked = True
        seg = t[pos:m.start()].strip(_STRIP)
        pos = m.end()
        stage = None
        sm = _STAGE.search(seg)
        if sm:
            stage = _STAGE_LABEL.get(sm.group(1).upper())
            seg = seg[:sm.start()].strip(_STRIP)
        pm = re.match(r"([\d,]*\.?\d+)\s*%?", seg)
        pct = float(pm.group(1).replace(",", "")) if pm else None
        kind = _KIND[m.group(1).upper()]
        if pct == 0 and kind != "rights":
            continue
        out.append({"kind": kind, "pct": pct or None, "stage": stage, "note": seg})
    if not marked and t:  # a layout without the (D) (B) (R) marks: read the words
        low = t.lower()
        kind = "bonus" if "bonus" in low else "rights" if "right" in low else "dividend" if ("dividend" in low or "%" in low) else None
        pm = re.search(r"([\d,]*\.?\d+)\s*%", t)
        if kind:
            out.append({"kind": kind, "pct": float(pm.group(1).replace(",", "")) if pm else None, "stage": None, "note": t})
    return out


def payout_title(p: dict[str, Any]) -> str:
    pct = f"{p['pct']:g}%" if p.get("pct") else ""
    if p["kind"] == "dividend":
        return " ".join(x for x in ("Cash dividend", pct, f"({p['stage']})" if p.get("stage") else "") if x)
    if p["kind"] == "bonus":
        return " ".join(x for x in ("Bonus shares", pct, f"({p['stage']})" if p.get("stage") else "") if x)
    note = str(p.get("note") or "").strip()
    note = note.lower() if note.isupper() else note
    return "Right shares" + (f": {note}" if note and note.strip("0. %") else "")


# ------------------------------------------------------------------ how the share took the news
def reaction(close: pd.Series | None, bench: pd.Series | None, date: str) -> dict[str, float] | None:
    """The share's move, in percent, from the last close before ``date`` to the latest close, and the market's over the same days.

    ``None`` when there is no close before ``date`` or none on or after it (the first session after the news has not happened yet).
    """
    if close is None:
        return None
    s = close.dropna()
    d = pd.Timestamp(date)
    before, after = s[s.index < d], s[s.index >= d]
    if before.empty or after.empty or float(before.iloc[-1]) <= 0:
        return None
    base = before.index[-1]
    out = {"since": round((float(s.iloc[-1]) / float(before.iloc[-1]) - 1.0) * 100.0, 2)}
    if bench is not None:
        b = bench.dropna()
        bb = b[b.index <= base]
        if len(bb) and float(bb.iloc[-1]) > 0 and len(b) and b.index[-1] >= after.index[0]:
            out["mkt"] = round((float(b.iloc[-1]) / float(bb.iloc[-1]) - 1.0) * 100.0, 2)
    return out


def build(raw: dict[str, Any] | None, symbols: set[str] | None, today: str, *, prices: dict[str, pd.Series] | None = None, bench: pd.Series | None = None,
          results_days: int = 30, board_days: int = 20, payout_days: int = 30, cap: int = 1500) -> dict[str, Any]:
    """The rows the Radar reads, newest first, for the shares in ``symbols`` (all when ``None``).

    ``raw`` is what ``fetch.psx_events`` kept: ``{"items": announcements, "payouts": payouts, "asof": ..., "payouts_asof": ...}``. ``today`` is ``YYYY-MM-DD``.
    A row is ``{sym, date, kind, title, time?, doc?, on?, end?, pct?, since?, mkt?}``: ``date`` is the day it was announced; ``on`` is the day a board meeting
    is held (when the title says) or the first day the books close, and ``end`` the last; ``since`` and ``mkt`` are how the share and the market moved from the day
    before a results announcement (percent).
    """
    raw = raw or {}
    t = dt.date.fromisoformat(today)
    iso = lambda n: (t - dt.timedelta(days=n)).isoformat()  # noqa: E731
    cut_results, cut_board, cut_payout = iso(results_days), iso(board_days), iso(payout_days)
    out: list[dict[str, Any]] = []
    for x in raw.get("items", []):
        if not isinstance(x, dict):
            continue
        sym = str(x.get("symbol", "")).upper()
        date = str(x.get("date", ""))
        if not sym or not date or (symbols is not None and sym not in symbols):
            continue
        c = classify(x.get("title", ""))
        if c is None or date < (cut_results if c["kind"] == "results" else cut_board):
            continue
        row: dict[str, Any] = {"sym": sym, "date": date, "kind": c["kind"], "title": " ".join(str(x["title"]).split())[:160]}
        if c["on"]:
            row["on"] = c["on"]
        if x.get("time"):
            row["time"] = x["time"]
        if x.get("doc"):
            row["doc"] = x["doc"]
        if c["kind"] == "results" and prices and sym in prices:
            r = reaction(prices[sym], bench, date)
            if r:
                row.update(r)
        out.append(row)
    for p in raw.get("payouts", []):
        if not isinstance(p, dict):
            continue
        sym = str(p.get("symbol", "")).upper()
        date = str(p.get("date", ""))
        if not sym or not date or (symbols is not None and sym not in symbols):
            continue
        if date < cut_payout and str(p.get("to") or "") < cut_payout:  # announced a while ago and the books closed a while ago: history, not news
            continue
        for part in parse_payout(p.get("text", "")):
            row = {"sym": sym, "date": date, "kind": part["kind"], "title": payout_title(part)}
            if p.get("from"):
                row["on"] = p["from"]
                if p.get("to") and p["to"] != p["from"]:
                    row["end"] = p["to"]
            if part.get("pct"):
                row["pct"] = part["pct"]
            if p.get("time"):
                row["time"] = p["time"]
            out.append(row)
    out.sort(key=lambda e: (e["date"], e.get("time", ""), e["sym"], e["kind"]), reverse=True)
    return {"items": out[:cap], "asof": raw.get("asof"), "payouts_asof": raw.get("payouts_asof")}
