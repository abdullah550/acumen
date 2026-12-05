"""Company announcements and payouts for the Risk Desk's Radar: reading the portal's pages (real markup), deciding which filings matter
(real titles), keeping a rolling copy that survives failures, and the rows the Radar gets."""

from __future__ import annotations

import datetime as dt

import pandas as pd
import pytest

from acumen.config import load_config
from acumen.desk import events as ev
from acumen.fetch import psx_dps as D
from acumen.fetch import psx_events as E
from acumen.fetch.http import Client, FetchError, ParseError
from acumen.store import HistoryStore
from tests.fake_psx import World, annc_html, payouts_html
from tests.fakenet import FakeClock, FakeSession

TODAY = dt.date(2026, 12, 2)
NOW = dt.datetime(2026, 12, 2, 5, 30, tzinfo=dt.timezone.utc)  # 10:30 in Pakistan


def day(n: int) -> str:
    return (TODAY + dt.timedelta(days=n)).isoformat()


# ------------------------------------------------------------------------------------------------ the pages
REAL_PAYOUTS = (
    '<div class="announcementsResults__header"><div>Showing 1 to 4 of 765 entries</div><div><button class="form__button prev disabled" data-offset="0" data-total="765">Prev</button>'
    '<button class="form__button next" data-offset="0" data-total="765">Next</button></div></div><div class="tbl__wrapper"><table class="tbl" id="announcementsTable"><thead class="tbl__head"><tr>'
    '<th style="width: 100px;">Symbol</th><th>Company</th><th>Sector</th><th>Dividend Announcement</th><th>Date / Time of Announcement</th><th>Book Closure Date</th></tr></thead><tbody class="tbl__body">'
    '<tr><td><a class="tbl__symbol" href="/company/CHBL"><strong>CHBL</strong></a></td><td>Chenab Limited</td><td>TEXTILE COMPOSITE</td><td> 0 (R) </td><td>November 27, 2026 5:25 PM</td><td>2026-11-20 - 2026-11-27 </td></tr>'
    '<tr><td><a class="tbl__symbol" href="/company/SNGP"><strong>SNGP</strong></a></td><td>Sui Northern Gas Pipelines Limited</td><td>OIL &amp; GAS MARKETING COMPANIES</td><td> 30%(F) (D) </td><td>November 6, 2026 11:54 AM</td><td>20/11/2026 - 27/11/2026 </td></tr>'
    '<tr><td><a class="tbl__symbol" href="/company/ZAL"><strong>ZAL</strong></a></td><td>Zarea Limited</td><td>INSURANCE</td><td> = 47% AT A PREMIUM RS. 24/- PER SHARE (R) </td><td>November 2, 2026 3:40 PM</td><td>- </td></tr>'
    '<tr><td><a class="tbl__symbol" href="/company/OGDC"><strong>OGDC</strong></a></td><td>Oil &amp; Gas Development Company Limited</td><td>OIL &amp; GAS EXPLORATION COMPANIES</td><td> 50% (i) (D) </td><td>October 30, 2026 12:30 PM</td><td>11/11/2026 - 12/11/2026 </td></tr>'
    "</tbody></table></div>"
)

REAL_ANNOUNCEMENTS = (
    '<div class="announcementsResults__header"><div>Showing  1 to 4 of 666 entries</div><div></div></div><div class="tbl__wrapper"><table class="tbl" id="announcementsTable"><thead class="tbl__head"><tr>'
    '<th style="width: 110px;">DATE</th><th style="width: 70px;">TIME</th><th style="width: 100px;">SYMBOL</th><th style="width: 200px;">NAME</th><th>TITLE</th><th style="width: 130px;"> </th></tr></thead><tbody class="tbl__body">'
    '<tr><td>Dec 1, 2026</td><td>12:21 PM</td><td><a class="tbl__symbol" href="/company/MCBIM-FUNDS"><strong>MCBIM-FUNDS</strong></a></td><td><a class="tbl__symbol" href="/company/MCBIM-FUNDS"><strong>MCBIM-FUNDS</strong></a></td>'
    '<td>ALHAMRA ISLAMIC MONEY MARKET FUND (ALHIMMF) Daily Dividend Distribution for 30-NOV-26 </td><td> <i class="icon-file-image"></i><a data-images="290438-1.gif" href="javascript:">View</a> <i class="icon-file-pdf"></i><a href="/download/document/290438.pdf" target="_blank">PDF</a></td></tr>'
    '<tr><td>Dec 1, 2026</td><td>3:28 PM</td><td><a class="tbl__symbol" href="/company/MQTM"><strong>MQTM</strong></a></td><td><a class="tbl__symbol" href="/company/MQTM"><strong>Maqbool Textile Mills Limited</strong></a></td>'
    '<td>FINANCIAL RESULTS FOR THE YEAR ENDED JUNE 30, 2026 </td><td> <i class="icon-file-image"></i><a href="javascript:" data-images="290465-1.gif">View</a>&nbsp;&nbsp;&nbsp;<i class="icon-file-pdf"></i><a href="/download/document/290465.pdf" target="_blank">PDF</a></td></tr>'
    '<tr><td>Nov 27, 2026</td><td>9:05 AM</td><td><a class="tbl__symbol" href="/company/PIAHCLA"><strong>PIAHCLA</strong></a></td><td><a class="tbl__symbol" href="/company/PIAHCLA"><strong>PIA Holding Company Limited</strong></a></td><td>Board Meeting </td><td> </td></tr>'
    '<tr><td>Nov 27, 2026</td><td></td><td><a class="tbl__symbol" href="/company/SNGP"><strong>SNGP</strong></a></td><td><a class="tbl__symbol" href="/company/SNGP"><strong>Sui Northern</strong></a></td><td>62ND ANNUAL GENERAL MEETING </td><td></td></tr>'
    "</tbody></table></div>"
)


def test_the_announcements_page_is_read_with_its_total_documents_and_unreadable_rows():
    rows, total, on_page, skipped = D.parse_announcement_page(REAL_ANNOUNCEMENTS)
    assert (total, on_page) == (666, 4)
    assert [r["symbol"] for r in rows] == ["MQTM", "PIAHCLA", "SNGP"]  # a fund's notice has no share symbol: counted, skipped, explained
    assert len(skipped) == 1 and "MCBIM-FUNDS" in skipped[0]
    first = rows[0]
    assert first["date"] == "2026-12-01" and first["time"] == "15:28" and first["doc"] == "290465" and first["name"] == "Maqbool Textile Mills Limited"
    assert first["title"] == "FINANCIAL RESULTS FOR THE YEAR ENDED JUNE 30, 2026"
    assert rows[1]["time"] == "09:05" and rows[1]["doc"] is None and rows[2]["time"] is None


def test_an_announcements_page_whose_rows_cannot_be_read_is_a_changed_layout_not_a_quiet_day():
    with pytest.raises(ParseError, match="none could be read"):
        D.parse_announcement_page('<table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td>x</td><td>y</td><td>z</td></tr></tbody></table>')
    assert D.parse_announcement_page("<div>Showing 0 to 0 of 0 entries</div>")[:3] == ([], 0, 0)  # a period with no announcements
    assert D.parse_announcement_page("")[:3] == ([], None, 0)


def test_the_payouts_page_is_read_in_both_book_closure_layouts():
    rows, total, on_page, skipped = D.parse_payout_page(REAL_PAYOUTS)
    assert (total, on_page, skipped) == (765, 4, [])
    by = {r["symbol"]: r for r in rows}
    assert by["CHBL"] == {"symbol": "CHBL", "name": "Chenab Limited", "sector": "TEXTILE COMPOSITE", "text": "0 (R)", "date": "2026-11-27", "time": "17:25", "from": "2026-11-20", "to": "2026-11-27"}
    assert (by["SNGP"]["from"], by["SNGP"]["to"], by["SNGP"]["text"], by["SNGP"]["time"]) == ("2026-11-20", "2026-11-27", "30%(F) (D)", "11:54")  # day first: 20/11/2026 is 20 November
    assert by["ZAL"]["from"] is None and by["ZAL"]["to"] is None and by["ZAL"]["text"].endswith("(R)")  # no closure announced yet
    assert (by["OGDC"]["from"], by["OGDC"]["to"], by["OGDC"]["sector"]) == ("2026-11-11", "2026-11-12", "OIL & GAS EXPLORATION COMPANIES")


def test_a_payouts_page_that_cannot_be_read_is_an_error():
    with pytest.raises(ParseError, match="payout rows"):
        D.parse_payout_page('<table><thead><tr><th>Symbol</th><th>Company</th><th>Sector</th><th>Dividend Announcement</th></tr></thead><tbody><tr><td>??</td><td>x</td><td>y</td><td>z</td></tr></tbody></table>')
    assert D.parse_payout_page("<div>no table</div>")[:3] == ([], None, 0)


def test_closure_dates_that_are_not_dates_are_ignored():
    assert D._closure_dates("31/02/2026 - 05/03/2026") == ("2026-03-05", "2026-03-05")
    assert D._closure_dates("-") == (None, None) and D._closure_dates("") == (None, None)
    assert D._closure_dates("12/05/2026") == ("2026-05-12", "2026-05-12")
    assert D._closure_dates("2026-11-27 - 2026-11-20") == ("2026-11-27", "2026-11-27")  # an end before the start is not a range


# ------------------------------------------------------------------------------------------------ which filings matter (real titles)
REAL_TITLES = [
    # (title, kind or None)
    ("FINANCIAL RESULTS FOR THE YEAR ENDED JUNE 30, 2026", "results"),
    ("Financial Results for the Quarter Ended Sept 30. 2026", "results"),
    ("Financial Results for the 1st Quarter Accounts for the period ended September 30, 2026", "results"),
    ("Financial Results For the Year Ended 2026-09-30", "results"),
    ("Half Yearly Results for the period ended December 31, 2025", "results"),
    ("FINANCIAL RESULTS FOR THE YEAR ENDED 30.06.2026 - CORRECTION IN AGM DATE, TIME AND VENUE", None),  # a correction of an earlier filing
    ("Trnasmission of Quarterly accounts for the period Ended Sep 30th, 2026", None),  # the printed report, typo and all
    ("Transmission of Annual Report for the Year Ended 30 June 2026", None),
    ("TRANSMISSION OF QUARTERLY REPORTS FOR THE PERIOD ENDED SEPTEMBER 30, 2026 ON COMPANY WEBSITE", None),
    ("Board Meeting", "board"),
    ("PNSC BOARD MEETING", "board"),
    ("Notice of Board Meeting to be held on December 5, 2026 to consider the financial results", "board"),
    ("Board Meeting Other Than Financial Results", None),
    ("BOARD MEETING (Other than Financials)", None),
    ("Board of Directors Meeting other than Financial Results of Faysal Bank Limited", None),
    ("Emergent Board Meeting", None),
    ("Emergent Board Meeting Postponed", None),
    ("Rescheduling of Board Meeting of the Bank of Khyber(Other Than Financial Results)", None),
    ("Board Meeting Rescheduled (without the entitlement)", None),
    ("Board Meeting In Progress", None),
    ("BOARD MEETING RESCEDULE", None),  # spelling as filed
    ("Board Meeting - Company Plan 2027", None),  # a plan, not the accounts
    ("Board Meeting to consider the Company Plan and the financial results for the year", "board"),
    ("Board Meeting for the Half Year Ended September 2026", "board"),
    ("Notice of Board Meeting to approve Q1 Financials (July 2026 to Sep 2026)", "board"),
    ("Board Meeting - HY", "board"),
    ("Result of Poll on Election of Directors", None),
    ("Results of Postal Ballot", None),
    ("Disclosure of Interest by a Director CEO, or Executive of a listed company and their Spouses", None),
    ("Notice of Extraordinary General Meeting", None),  # a general meeting is not a board meeting
    ("Credit of Final Dividend for the Year Ended June 30, 2026", None),  # dividends come from the payouts list
    ("Notice of Closure of Share Transfer Books For Right Issue", None),
    ("", None),
]


@pytest.mark.parametrize("title,kind", REAL_TITLES)
def test_classify_real_titles(title, kind):
    got = ev.classify(title)
    assert (got["kind"] if got else None) == kind, title


def test_a_board_meeting_notice_gives_its_date_when_the_title_does():
    assert ev.classify("Notice of Board Meeting to be held on December 5, 2026 to consider the financial results")["on"] == "2026-12-05"
    assert ev.classify("Board Meeting")["on"] is None
    assert ev.find_date("meeting on 5th December 2026 at 10:00") == "2026-12-05"
    assert ev.find_date("on 05-12-2026") == "2026-12-05" and ev.find_date("on 2026-12-05") == "2026-12-05"
    assert ev.find_date("on 31 February 2026") is None and ev.find_date("no date here") is None


# ------------------------------------------------------------------------------------------------ payouts
@pytest.mark.parametrize("text,expect", [
    (" 50% (i) (D) ", [("dividend", 50.0, "1st interim")]),
    ("60% (F) (D)", [("dividend", 60.0, "final")]),
    ("30%(F) (D)", [("dividend", 30.0, "final")]),
    ("32.50%(iii) (D)", [("dividend", 32.5, "3rd interim")]),
    ("40.50% (D)", [("dividend", 40.5, None)]),
    ("10% (B)", [("bonus", 10.0, None)]),
    ("0 (R)", [("rights", None, None)]),
    (" = 47% AT A PREMIUM RS. 24/- PER SHARE (R) ", [("rights", 47.0, None)]),
    ("25% (ii) (D) 10% (B)", [("dividend", 25.0, "2nd interim"), ("bonus", 10.0, None)]),
    ("0% (D)", []),  # a nil dividend is not a payout
    ("Interim dividend 20%", [("dividend", 20.0, None)]),  # a layout without the marks is read from its words
    ("", []),
])
def test_payout_text(text, expect):
    assert [(p["kind"], p["pct"], p["stage"]) for p in ev.parse_payout(text)] == expect


def test_payout_titles_read_like_the_announcement():
    t = {x["text"]: ev.payout_title(ev.parse_payout(x["text"])[0]) for x in [{"text": "50% (i) (D)"}, {"text": "60% (F) (D)"}, {"text": "10% (B)"}, {"text": "0 (R)"}, {"text": "= 47% AT A PREMIUM RS. 24/- PER SHARE (R)"}]}
    assert t["50% (i) (D)"] == "Cash dividend 50% (1st interim)" and t["60% (F) (D)"] == "Cash dividend 60% (final)"
    assert t["10% (B)"] == "Bonus shares 10%" and t["0 (R)"] == "Right shares"
    assert t["= 47% AT A PREMIUM RS. 24/- PER SHARE (R)"] == "Right shares: 47% at a premium rs. 24/- per share"  # shouting is brought down to a sentence


# ------------------------------------------------------------------------------------------------ how the share took the news
def series(vals: list[float], end: str = "2026-12-02") -> pd.Series:
    idx = pd.bdate_range(end=end, periods=len(vals))
    return pd.Series(vals, index=idx, dtype=float)


def test_reaction_is_measured_from_the_close_before_the_announcement():
    # sessions: ... Mon 11-30 (close 100), Tue 12-01 (announced after the close; 103), Wed 12-02 (106)
    close = series([98, 99, 100, 103, 106])
    mkt = series([1000, 1000, 1000, 1005, 1010])
    r = ev.reaction(close, mkt, "2026-12-01")
    assert r == {"since": 6.0, "mkt": 1.0}
    assert ev.reaction(close, None, "2026-12-01") == {"since": 6.0}


def test_no_reaction_before_there_is_a_session_after_the_news_or_a_close_before_it():
    close = series([98, 99, 100])
    assert ev.reaction(close, None, "2026-12-03") is None  # announced after the last bar: nothing to measure yet
    assert ev.reaction(close, None, "2026-01-01") is None  # no close before it
    assert ev.reaction(None, None, "2026-12-01") is None


# ------------------------------------------------------------------------------------------------ the rows the Radar gets
RAW = {
    "items": [
        {"date": day(-1), "time": "17:25", "symbol": "AAA", "name": "A", "title": "Financial Results for the Quarter Ended September 30, 2026", "doc": "11"},
        {"date": day(-1), "time": "10:00", "symbol": "AAA", "name": "A", "title": "Transmission of Quarterly Report for the Period Ended September 30, 2026", "doc": "12"},
        {"date": day(-3), "time": "09:00", "symbol": "BBB", "name": "B", "title": "Board Meeting", "doc": "13"},
        {"date": day(-3), "time": "09:30", "symbol": "BBB", "name": "B", "title": "Board Meeting Other Than Financial Results", "doc": "14"},
        {"date": day(-45), "time": "09:30", "symbol": "AAA", "name": "A", "title": "Financial Results for the Quarter Ended June 30, 2026", "doc": "15"},  # older than the Radar looks
        {"date": day(-2), "time": "09:30", "symbol": "ZZZ", "name": "Z", "title": "Board Meeting", "doc": "16"},  # not a share the Desk models
    ],
    "payouts": [
        {"date": day(-3), "time": "11:54", "symbol": "AAA", "text": "50% (i) (D)", "from": day(10), "to": day(11)},
        {"date": day(-30), "time": "11:54", "symbol": "BBB", "text": "10% (B)", "from": day(-5), "to": day(-4)},
        {"date": day(-80), "time": "11:54", "symbol": "BBB", "text": "20% (F) (D)", "from": day(-60), "to": day(-59)},  # paid long ago
        {"date": day(-100), "time": "11:54", "symbol": "AAA", "text": "5% (F) (D)", "from": day(3), "to": day(4)},  # announced long ago, books close soon
        {"date": day(-1), "time": "11:54", "symbol": "AAA", "text": "0 (R)", "from": None, "to": None},
    ],
    "asof": day(0),
    "payouts_asof": day(0),
}


def test_build_keeps_what_the_radar_reads_and_nothing_else():
    close = {"AAA": series([100, 100, 100, 103, 106], end="2026-12-02")}
    out = ev.build(RAW, {"AAA", "BBB"}, TODAY.isoformat(), prices=close, bench=series([1000, 1000, 1000, 1010, 1020]))
    rows = out["items"]
    by = {(r["sym"], r["title"]): r for r in rows}
    assert out["asof"] == day(0) and out["payouts_asof"] == day(0)
    res = by[("AAA", "Financial Results for the Quarter Ended September 30, 2026")]
    assert res["date"] == day(-1) and res["doc"] == "11" and res["time"] == "17:25" and res["since"] == 6.0 and res["mkt"] == 2.0
    assert not [r for r in rows if "Transmission" in r["title"] or "Other Than" in r["title"]]
    assert not [r for r in rows if r["sym"] == "ZZZ"] and not [r for r in rows if r["date"] == day(-45)]
    div = by[("AAA", "Cash dividend 50% (1st interim)")]
    assert div["kind"] == "dividend" and div["on"] == day(10) and div["end"] == day(11) and div["pct"] == 50.0
    assert by[("BBB", "Bonus shares 10%")]["on"] == day(-5)  # went ex a few days ago: kept, so the drop is not mistaken for a loss
    assert not [r for r in rows if r["sym"] == "BBB" and r["kind"] == "dividend"]  # paid long ago
    assert by[("AAA", "Cash dividend 5% (final)")]["on"] == day(3)  # announced long ago but the books close in three days
    rights = by[("AAA", "Right shares")]
    assert rights["kind"] == "rights" and "on" not in rights and "pct" not in rights
    assert [r["date"] for r in rows] == sorted((r["date"] for r in rows), reverse=True)


def test_build_with_nothing_saved_is_empty_and_says_so():
    assert ev.build(None, {"AAA"}, TODAY.isoformat()) == {"items": [], "asof": None, "payouts_asof": None}
    assert ev.build({"items": [{"bad": 1}, "x"], "payouts": [None]}, None, TODAY.isoformat())["items"] == []


# ------------------------------------------------------------------------------------------------ the rolling copy
def item(date: str, sym: str = "AAA", title: str = "Financial Results for the Quarter Ended September 30, 2026", **kw):
    return {"date": date, "time": kw.pop("time", "10:00"), "symbol": sym, "name": "x", "title": title, "doc": kw.pop("doc", "1"), **kw}


def test_merge_keeps_only_what_matters_replaces_twins_and_drops_the_old():
    old = [item(day(-10)), item(day(-200)), item(day(-5), title="Transmission of Quarterly Report"), {"date": day(-1)}]
    new = [item(day(-10), doc="2"), item(day(-1), sym="BBB", title="Board Meeting")]
    out = E.merge(old, new, TODAY, 100)
    assert [(x["date"], x["symbol"], x["doc"]) for x in out] == [(day(-1), "BBB", "1"), (day(-10), "AAA", "2")]  # the newer twin won; reports, old and broken rows are gone


def test_merge_payouts_keeps_the_announced_recently_and_the_still_open():
    row = lambda d, to, t="50% (D)", sym="AAA": {"date": d, "time": "10:00", "symbol": sym, "text": t, "from": to, "to": to}  # noqa: E731
    old = [
        row(day(-150), day(-100)),  # announced long ago, closed long ago: gone
        row(day(-120), day(3)),  # announced long ago but the books are still to close: kept
        row(day(-10), day(-9)),  # recent: kept (and replaced by its twin from the new run)
        row(day(-101), day(-8), "20% (B)"),  # past the days kept, but the books closed only eight days ago: kept
        row(day(-101), day(-12), "10% (B)"),  # past the days kept, closed twelve days ago: gone
    ]
    out = E.merge_payouts(old, [row(day(-10), day(-9))], TODAY, 100)
    assert sorted((x["date"], x["text"]) for x in out) == sorted([(day(-120), "50% (D)"), (day(-10), "50% (D)"), (day(-101), "20% (B)")])


# ------------------------------------------------------------------------------------------------ fetching
def rig(tmp_path, **ecfg):
    w = World(n=6, days=40, end=TODAY)
    w.cutoff = TODAY
    cfg = load_config("/nonexistent.yml")
    cfg["data"]["psx"]["events"].update(ecfg)
    clock = FakeClock()
    http = Client("TestAgent/1.0", session=w.session(), sleep=clock.sleep, clock=clock, default_interval=0.0)
    return w, cfg, HistoryStore(tmp_path), http


def test_the_first_run_reads_both_lists_and_keeps_what_matters(tmp_path):
    w, cfg, store, http = rig(tmp_path)
    got, status = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    assert [s.ok for s in status] == [True] and "payout" in status[0].message
    assert [(x["symbol"], x["title"]) for x in got["items"]] == [("TST01", "Board Meeting"), ("TST00", "Financial Results for the Quarter Ended September 30, 2026")]
    assert [(x["symbol"], x["text"], x["from"], x["to"]) for x in got["payouts"][:2]] == [("TST00", "50% (i) (D)", day(5), day(6)), ("TST01", "10% (B)", day(-2), day(-1))]
    assert got["asof"] == TODAY.isoformat() and got["payouts_asof"] == TODAY.isoformat()
    again, status2 = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW, network=False)  # `build` reads the saved copy and says nothing
    assert again["items"] == got["items"] and again["payouts"] == got["payouts"] and status2 == []


def test_later_runs_ask_only_for_the_days_since_the_last_good_one(tmp_path):
    w, cfg, store, http = rig(tmp_path)
    E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    w.cutoff = TODAY + dt.timedelta(days=2)
    for r in [*w.filings, *w.payouts]:  # the portal's days are counted from "today": keep every saved row on the date it had
        r["day"] -= 2
    w.filings.insert(0, {"day": 0, "time": "9:00 AM", "symbol": "TST04", "name": "Test Company TST04", "title": "Financial Results for the Half Year Ended December 31, 2026", "doc": 300011})
    sess = http.session
    before = len(sess.calls)
    got, status = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW + dt.timedelta(days=2))
    asks = [c["data"] for c in sess.calls[before:] if c["url"].endswith("/announcements")]
    assert len(asks) == 1 and asks[0]["date_from"] == day(2 - 5)  # the last good run was two days ago, with three days of overlap
    assert any(x["symbol"] == "TST04" for x in got["items"]) and len(got["items"]) == 3  # the new row joined the saved ones; the overlap did not duplicate any


def test_a_failed_run_keeps_the_copy_from_the_last_good_one_and_says_so(tmp_path):
    w, cfg, store, http = rig(tmp_path)
    E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    clock = FakeClock()
    down = Client("TestAgent/1.0", session=w.session(node_ok=False), sleep=clock.sleep, clock=clock, default_interval=0.0)
    got, status = E.fetch_events(cfg, store, down, log=lambda m: None, now=NOW + dt.timedelta(days=1))
    assert not status[0].ok and "showing the copy saved on" in status[0].message
    assert len(got["items"]) == 2 and len(got["payouts"]) == 3 and got["asof"] == TODAY.isoformat()


def test_one_list_failing_does_not_cost_the_other(tmp_path):
    w, cfg, store, http = rig(tmp_path)
    sess = http.session
    sess.routes = [r for r in sess.routes if "payouts" not in r[1].pattern] + [("POST", __import__("re").compile(r"dps\.psx\.com\.pk/payouts"), __import__("tests.fakenet", fromlist=["FakeResponse"]).FakeResponse(500, b"boom"))]
    sess.routes.sort(key=lambda r: 0 if "payouts" in r[1].pattern else 1)
    got, status = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    assert not status[0].ok and "payouts:" in status[0].message
    assert len(got["items"]) == 2 and got["asof"] == TODAY.isoformat() and got["payouts"] == [] and got["payouts_asof"] is None


def test_announcements_are_paged_by_the_portals_own_count(tmp_path):
    w, cfg, store, http = rig(tmp_path, page_size=2, max_pages=5)
    for i in range(7):  # plenty of results on one day: four pages of two
        w.filings.append({"day": -4, "time": f"{i + 1}:00 PM", "symbol": f"TST0{i % 6}", "name": "n", "title": f"Financial Results for the Year Ended June 30, 2026 ({i})", "doc": 400000 + i})
    got, status = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    asks = [c["data"] for c in http.session.calls if c["url"].endswith("/announcements")]
    assert [a["offset"] for a in asks] == [0, 2, 4, 6, 8]
    assert status[0].ok is False and "oldest are not in this copy" in status[0].message  # 12 rows, five pages of two read: said plainly
    assert got["asof"] is None  # the copy is not complete to today until a run reaches the last page


def test_payouts_stop_at_the_days_that_are_no_longer_needed(tmp_path):
    w, cfg, store, http = rig(tmp_path, page_size=2, payout_max_pages=6)
    w.payouts += [{"day": -100 - i, "time": "1:00 PM", "symbol": "TST05", "name": "n", "sector": "CEMENT", "text": "5% (D)", "close": (-90 - i, -89 - i), "iso": True} for i in range(10)]
    E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    asks = [c["data"] for c in http.session.calls if c["url"].endswith("/payouts")]
    assert len(asks) == 2  # page one reaches announcements from 60 days ago (still wanted), page two reaches 101 days ago (older than the 90 days kept): no more


def test_disabled_does_nothing(tmp_path):
    w, cfg, store, http = rig(tmp_path, enabled=False)
    got, status = E.fetch_events(cfg, store, http, log=lambda m: None, now=NOW)
    assert status == [] and got["items"] == [] and not http.session.calls
