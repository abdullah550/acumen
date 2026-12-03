"""A small simulated PSX data portal + TradingView + Yahoo, served through ``FakeSession``.

``World`` owns the truth (raw, unadjusted prices with optional bonus issues and holidays) and answers the same routes
the real portal does, using the real page structure (``data-order`` attributes, ``data-name`` headers).
"""

from __future__ import annotations

import datetime as dt
import json
from html import escape

import numpy as np

from tests.fakenet import FakeResponse, FakeSession, ok

SECTORS = ["COMMERCIAL BANKS", "CEMENT", "FERTILIZER", "OIL & GAS EXPLORATION COMPANIES"]


def _fmt(v: float) -> str:
    return f"{v:,.2f}"


def day_html(rows: list[dict]) -> str:
    head = "".join(f'<th data-name="{n}">{n.upper()}</th>' for n in ("symbol", "ldcp", "open", "high", "low", "close", "change", "percentChange", "volume"))
    body = []
    for r in rows:
        chg = r["close"] - r["ldcp"]
        cells = [f'<td data-search="{r["symbol"]}" data-order="{r["symbol"]}"><a class="tbl__symbol"><strong>{r["symbol"]}</strong></a></td>']
        for k in ("ldcp", "open", "high", "low", "close"):
            cells.append(f'<td class="right" data-order="{r[k]}">{_fmt(r[k])}</td>')
        cells.append(f'<td class="right" data-order="{chg}">{chg:.2f}</td>')
        cells.append(f'<td class="right" data-order="{chg / r["ldcp"] * 100 if r["ldcp"] else 0}">{chg / r["ldcp"] * 100 if r["ldcp"] else 0:.2f}%</td>')
        cells.append(f'<td class="right" data-order="{int(r["volume"])}">{int(r["volume"]):,}</td>')
        body.append("<tr>" + "".join(cells) + "</tr>")
    return f'<table class="tbl" id="historicalTable"><thead class="tbl__head"><tr>{head}</tr></thead><tbody>{"".join(body)}</tbody></table>'


def watch_html(rows: list[dict]) -> str:
    names = ("symbol", "sector", "listed", "ldcp", "open", "high", "low", "close", "change", "percentChange", "volume")
    head = "".join(f'<th data-name="{n}">{n.upper()}</th>' for n in names)
    body = []
    for r in rows:
        chg = r["close"] - r["ldcp"]
        cells = [f'<td data-search="{r["symbol"]}" data-order="{r["symbol"]}"><a class="tbl__symbol"><strong>{r["symbol"]}</strong></a></td>',
                 f'<td>{r.get("sector", "0801")}</td>', f'<td>{escape("ALLSHR,KSE100")}</td>']
        for k in ("ldcp", "open", "high", "low", "close"):
            cells.append(f'<td class="right" data-order="{r[k]}">{_fmt(r[k])}</td>')
        cells.append(f'<td class="right" data-order="{chg}">{chg:.2f}</td>')
        cells.append(f'<td class="right" data-order="{chg / r["ldcp"] * 100 if r["ldcp"] else 0}">x</td>')
        cells.append(f'<td class="right" data-order="{int(r["volume"])}">{int(r["volume"]):,}</td>')
        body.append("<tr>" + "".join(cells) + "</tr>")
    return f'<table class="tbl"><thead class="tbl__head"><tr>{head}</tr></thead><tbody class="tbl__body">{"".join(body)}</tbody></table>'


def _paging(count: int, offset: int, total: int, shown: int) -> str:
    first = offset + 1 if shown else 0
    return (f'<div class="announcementsResults__header"><div>Showing  {first} to {offset + shown} of {total} entries</div><div>'
            f'<button class="form__button prev disabled" data-offset="{offset}" data-total="{total}">Prev</button>'
            f'<button class="form__button next" data-offset="{offset}" data-total="{total}">Next</button></div></div>')


def annc_html(rows: list[dict], total: int, offset: int = 0, count: int = 100) -> str:
    """The announcements table as the portal writes it: ``rows`` are ``{date, time, symbol, name, title, doc}`` (dates as ``YYYY-MM-DD``)."""
    out = []
    for r in rows:
        d = dt.date.fromisoformat(r["date"])
        day = f"{d.strftime('%b')} {d.day}, {d.year}"
        pdf = f'<i class="icon-file-pdf"></i><a href="/download/document/{r["doc"]}.pdf" target="_blank">PDF</a>' if r.get("doc") else ""
        out.append(f'<tr><td>{day}</td><td>{r["time"]}</td><td><a class="tbl__symbol" href="/company/{r["symbol"]}"><strong>{r["symbol"]}</strong></a></td>'
                   f'<td><a class="tbl__symbol" href="/company/{r["symbol"]}"><strong>{escape(r["name"])}</strong></a></td><td>{escape(r["title"])} </td>'
                   f'<td> <i class="icon-file-image"></i><a href="javascript:" data-images="{r.get("doc", 0)}-1.gif">View</a>&nbsp;&nbsp;&nbsp;{pdf}</td></tr>')
    head = ('<thead class="tbl__head"><tr><th style="width: 110px;">DATE</th><th style="width: 70px;">TIME</th><th style="width: 100px;">SYMBOL</th>'
            '<th style="width: 200px;">NAME</th><th>TITLE</th><th style="width: 130px;"> </th></tr></thead>')
    return f'{_paging(count, offset, total, len(rows))}<div class="tbl__wrapper"><table class="tbl" id="announcementsTable">{head}<tbody class="tbl__body">{"".join(out)}</tbody></table></div>'


def payouts_html(rows: list[dict], total: int, offset: int = 0, count: int = 100) -> str:
    """The payouts table as the portal writes it: ``rows`` are ``{symbol, name, sector, text, date, time, closure}``; ``closure`` is the cell's text as the portal shows it."""
    out = []
    for r in rows:
        d = dt.date.fromisoformat(r["date"])
        when = f"{d.strftime('%B')} {d.day}, {d.year} {r['time']}"
        out.append(f'<tr><td><a class="tbl__symbol" href="/company/{r["symbol"]}"><strong>{r["symbol"]}</strong></a></td><td>{escape(r["name"])}</td><td>{escape(r["sector"])}</td>'
                   f'<td> {escape(r["text"])} </td><td>{when}</td><td>{escape(r["closure"])} </td></tr>')
    head = ('<thead class="tbl__head"><tr><th style="width: 100px;">Symbol</th><th>Company</th><th>Sector</th><th>Dividend Announcement</th>'
            '<th>Date / Time of Announcement</th><th>Book Closure Date</th></tr></thead>')
    return f'{_paging(count, offset, total, len(rows))}<div class="tbl__wrapper"><table class="tbl" id="announcementsTable">{head}<tbody class="tbl__body">{"".join(out)}</tbody></table></div>'


class World:
    """Raw market history for ``n`` fake symbols over the weekdays ending ``end``."""

    def __init__(self, n: int = 26, days: int = 80, end: dt.date = dt.date(2026, 10, 2), seed: int = 3, holidays: tuple[dt.date, ...] = (), bonus: dict | None = None):
        self.rng = np.random.default_rng(seed)
        self.end = end
        self.holidays = set(holidays)
        self.symbols = [f"TST{i:02d}" for i in range(n)]
        self.dates = [d for d in (end - dt.timedelta(days=k) for k in range(int(days * 7 / 5) + 10)) if d.weekday() < 5 and d not in self.holidays][:days][::-1]
        self.bonus = bonus or {}  # {(symbol, date): factor}  e.g. 1/1.2 for a 20% bonus issue
        self.rows: dict[dt.date, dict[str, dict]] = {}
        # What the portal lists about companies, with days counted from "today" (the cutoff, or the last day of prices), newest first as the portal lists them
        self.filings: list[dict] = [
            {"day": 0, "time": "4:10 PM", "symbol": "TST01", "name": "Test Company TST01", "title": "Board Meeting", "doc": 300010},
            {"day": -1, "time": "5:25 PM", "symbol": "TST00", "name": "Test Company TST00", "title": "Financial Results for the Quarter Ended September 30, 2026", "doc": 300009},
            {"day": -1, "time": "12:21 PM", "symbol": "TST02", "name": "Test Company TST02", "title": "Board Meeting Other Than Financial Results", "doc": 300008},
            {"day": -2, "time": "11:02 AM", "symbol": "TST03", "name": "Test Company TST03", "title": "Transmission of Quarterly Report for the Period Ended September 30, 2026", "doc": 300007},
            {"day": -3, "time": "3:28 PM", "symbol": "MCBIM-FUNDS", "name": "MCBIM-FUNDS", "title": "PAKISTAN CASH MANAGEMENT FUND (PCF) Daily Dividend Distribution for 30-NOV-26", "doc": 300006},
        ]
        self.payouts: list[dict] = [  # "close": the book closure from and to, in days from today; "iso": whether the portal writes it as 2026-11-20 or as 20/11/2026
            {"day": -3, "time": "11:54 AM", "symbol": "TST00", "name": "Test Company TST00", "sector": "COMMERCIAL BANKS", "text": "50% (i) (D)", "close": (5, 6), "iso": True},
            {"day": -20, "time": "3:40 PM", "symbol": "TST01", "name": "Test Company TST01", "sector": "CEMENT", "text": "10% (B)", "close": (-2, -1), "iso": False},
            {"day": -60, "time": "1:05 PM", "symbol": "TST02", "name": "Test Company TST02", "sector": "FERTILIZER", "text": "0 (R)", "close": None, "iso": True},
        ]
        self.missing_days: set[dt.date] = set()  # days the history route wrongly returns empty (outage-like)
        self.lagging: set[dt.date] = set()  # days the history route has not published yet although the live market watch has them
        self.cutoff: dt.date | None = None  # the portal does not know days after this one (lets a test reveal data day by day)
        self.token: str | None = None  # when set, the data routes want this as X-Req-Id (403 otherwise) and every page embeds it, as the real portal does
        px = {s: float(self.rng.uniform(20, 400)) for s in self.symbols}
        for d in self.dates:
            day = {}
            for s in self.symbols:
                prev = px[s]
                f = self.bonus.get((s, d), 1.0)
                ldcp = round(prev * f, 2)
                o = round(ldcp * (1 + self.rng.normal(0, 0.004)), 2)
                c = round(ldcp * (1 + float(np.clip(self.rng.normal(0, 0.015), -0.07, 0.07))), 2)
                h = round(max(o, c) * (1 + abs(self.rng.normal(0, 0.004))), 2)
                lo = round(min(o, c) * (1 - abs(self.rng.normal(0, 0.004))), 2)
                v = float(self.rng.uniform(5e4, 5e6))
                day[s] = {"symbol": s, "ldcp": ldcp, "open": o, "high": h, "low": lo, "close": c, "volume": v}
                px[s] = c
            self.rows[d] = day

    def visible(self) -> list[dt.date]:
        return [d for d in self.dates if self.cutoff is None or d <= self.cutoff]

    def day_rows(self, d: dt.date) -> list[dict]:
        if d in self.missing_days or d in self.lagging or d not in self.rows or (self.cutoff is not None and d > self.cutoff):
            return []
        return list(self.rows[d].values())

    def watch_rows(self) -> list[dict]:
        """The live market watch: the newest visible session, whatever the history route says about it."""
        return list(self.rows[self.visible()[-1]].values())

    def symbols_json(self) -> list[dict]:
        out = [{"symbol": s, "name": f"Test Company {s}", "sectorName": SECTORS[i % len(SECTORS)], "isETF": False, "isDebt": False} for i, s in enumerate(self.symbols)]
        out.append({"symbol": "TSTSUKUK", "name": "A Sukuk", "sectorName": "SUKUK", "isETF": False, "isDebt": True})
        out.append({"symbol": "TST00-OCT", "name": "A future", "sectorName": "FUTURES", "isETF": False, "isDebt": False})
        return out

    def eod_json(self, code: str) -> dict:
        data = [[int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp()), 100000 + i * 10.0, 1000, 100000 + i * 10.0 - 5] for i, d in enumerate(self.visible())]
        return {"status": 1, "message": "", "data": data[::-1]}

    def tv_json(self, columns: list[str]) -> dict:
        data = []
        last = self.rows[self.visible()[-1]]
        for s in self.symbols:
            r = last[s]
            vals = {"name": s, "description": f"Test Company {s}", "close": r["close"], "change": (r["close"] / r["ldcp"] - 1) * 100, "volume": r["volume"],
                    "market_cap_basic": r["close"] * 1e8, "price_earnings_ttm": 8.5, "earnings_per_share_diluted_ttm": r["close"] / 8.5, "dividends_yield": 4.2,
                    "price_book_fq": 1.3, "return_on_equity": 16.0, "book_value_per_share_fq": r["close"] / 1.3, "total_shares_outstanding_fundamental": 1e8,
                    "float_shares_outstanding": 4e7, "sector": "Finance", "type": "stock"}
            data.append({"s": f"PSX:{s}", "d": [vals.get(c) for c in columns]})
        return {"totalCount": len(data), "data": data}

    # ------------------------------------------------------------------ wiring
    def session(self, *, node_ok: bool = True, tv: bool = True, good_ip: str | None = None, http=None) -> FakeSession:
        """``good_ip``: only requests pinned to this address are served (unpinned ones get the bad node's 404)."""
        s = FakeSession()

        def served() -> bool:
            if not node_ok:
                return False
            if good_ip:
                return bool(http is not None and http.pins.get("dps.psx.com.pk") == good_ip)
            return True

        def guard(make):
            def f(call):
                if not served():
                    return FakeResponse(404, b"<html>not found</html>")
                if self.token is not None and (call.get("headers") or {}).get("X-Req-Id") != self.token:
                    return FakeResponse(403, b"")
                return make(call)
            return f

        def front(call):  # every node serves the pages, whether or not it serves the data routes
            block = '<script>window.__ps = {"_k": "%s", "lc": "en", "rv": 3, "tz": "Asia/Karachi"};</script>' % self.token if self.token else ""
            return ok(f"<!DOCTYPE html><html><head>{block}</head><body>data portal</body></html>")

        s.get(r"dps\.psx\.com\.pk/$", front)

        s.get(r"dps\.psx\.com\.pk/data/symbol-position", guard(lambda c: ok([{"name": "ADV", "value": 0.4}, {"name": "DEC", "value": 0.5}])))
        s.get(r"dps\.psx\.com\.pk/symbols", guard(lambda c: ok(self.symbols_json())))
        s.get(r"dps\.psx\.com\.pk/market-watch", guard(lambda c: ok(watch_html(self.watch_rows()))))
        s.get(r"dps\.psx\.com\.pk/timeseries/eod/", guard(lambda c: ok(self.eod_json(c["url"].rsplit("/", 1)[1]))))

        def hist(call):
            d = dt.date.fromisoformat(call["data"]["date"])
            rows = self.day_rows(d)
            return ok(day_html(rows) if rows else "<table class='tbl'><thead></thead><tbody></tbody></table>")

        s.post(r"dps\.psx\.com\.pk/historical", guard(hist))

        def today() -> dt.date:
            return self.cutoff or self.end

        def annc(call):
            q = call["data"]
            lo, hi = q["date_from"], q["date_to"]
            rows = [{**r, "date": (today() + dt.timedelta(days=r["day"])).isoformat()} for r in self.filings]
            rows = [r for r in rows if lo <= r["date"] <= hi and (not q.get("symbol") or r["symbol"] == q["symbol"]) and q.get("type", "C") == "C"]
            n, off = int(q.get("count", 25)), int(q.get("offset", 0))
            return ok(annc_html(rows[off:off + n], len(rows), off, n))

        def pays(call):
            q = call["data"]
            rows = []
            for r in self.payouts:  # the real portal ignores from and to
                if q.get("symbol") and r["symbol"] != q["symbol"]:
                    continue
                if r["close"]:
                    a, b = (today() + dt.timedelta(days=k) for k in r["close"])
                    cell = f"{a.isoformat()} - {b.isoformat()}" if r["iso"] else f"{a.strftime('%d/%m/%Y')} - {b.strftime('%d/%m/%Y')}"
                else:
                    cell = "-"
                rows.append({**r, "date": (today() + dt.timedelta(days=r["day"])).isoformat(), "closure": cell})
            n, off = int(q.get("count", 50)), int(q.get("offset", 0))
            return ok(payouts_html(rows[off:off + n], len(rows), off, n))

        s.post(r"dps\.psx\.com\.pk/announcements", guard(annc))
        s.post(r"dps\.psx\.com\.pk/payouts", guard(pays))
        if tv:
            s.post(r"scanner\.tradingview\.com/pakistan/scan", lambda c: ok(self.tv_json(c["json"]["columns"])))
        else:
            s.post(r"scanner\.tradingview\.com", FakeResponse(403, b"forbidden"))
        return s


def yahoo_json(dates: list[dt.date], closes: list[float]) -> dict:
    ts = [int(dt.datetime(d.year, d.month, d.day, 5, 0, tzinfo=dt.timezone.utc).timestamp()) for d in dates]
    return {"chart": {"result": [{"meta": {"gmtoffset": 18000, "symbol": "X"}, "timestamp": ts, "indicators": {"quote": [{
        "open": [c * 0.999 for c in closes], "high": [c * 1.01 for c in closes], "low": [c * 0.99 for c in closes], "close": closes, "volume": [1000] * len(closes)}]}}], "error": None}}


def no_route(session: FakeSession) -> FakeSession:
    return session
