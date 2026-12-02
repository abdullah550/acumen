"""ONE-OFF (round 3): reads the PSX corporate calendar page and its data endpoint. Not part of the app; removed once the feed is verified."""
import datetime as dt
import json
import re
import sys
import time
import traceback

from bs4 import BeautifulSoup

from acumen.config import load_config
from acumen.fetch import psx_dps as d
from acumen.fetch.http import Client


def squash(s, n=600):
    return re.sub(r"\s+", " ", s)[:n]


def main() -> int:
    cfg = load_config()
    http = Client(cfg.user_agent, timeout=30)
    dps = d.Dps(http, interval=1.0, log=print)
    print("node ok:", dps.ensure_node(), "| token:", bool(dps.token), "|", dps.token_note)
    today = dt.date.today()

    print("\n=== A. the calendar page: forms, selects, inputs, buttons")
    try:
        txt = dps._call("GET", "/calendar").text
        soup = BeautifulSoup(txt, "lxml")
        main_el = soup.find("main") or soup.body
        for f in soup.find_all("form"):
            print("FORM:", squash(str(f), 1800))
        for sel in soup.find_all("select"):
            print("SELECT:", squash(str(sel), 900))
        for inp in soup.find_all("input"):
            print("INPUT:", squash(str(inp), 300))
        i = txt.lower().find("calendar")
        for m in re.finditer(r'class="[^"]*calendar[^"]*"', txt):
            print("CLASS:", m.group(0))
        body_text = soup.get_text(" ", strip=True)
        j = body_text.lower().find("corporate calendar")
        print("TEXT near 'calendar':", squash(body_text[max(0, j - 200): j + 1200], 1400))
        for sc in soup.find_all("script"):
            if not sc.get("src") and sc.string and "calendar" in sc.string.lower():
                print("INLINE SCRIPT:", squash(sc.string, 2500))
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== B. script.js: calls that mention the calendar endpoint")
    try:
        js = dps._call("GET", "/static/script.js?v=1.81").text
        n = 0
        for m in re.finditer(r"""["']/calendar|calendar/|["']calendar["']\s*[,)]|type\s*:\s*["'](?:board|agm|book|brief|dividend)""", js, re.I):
            a = max(0, m.start() - 300)
            print(f"  ...{squash(js[a:m.end() + 500], 900)}")
            n += 1
            if n >= 10:
                break
        print("matches shown:", n)
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== C. trying the data endpoint")
    month = today.replace(day=1)
    tries = []
    for typ in ("board", "boards", "BM", "bm", "agm", "bookclosure", "book_closure", "book", "briefing", "all", ""):
        for dte in (today.isoformat(), month.isoformat()):
            tries.append({"type": typ, "date": dte})
    for body in tries:
        try:
            r = dps._call("POST", "/calendar", data=body)
            t = r.text
            try:
                j = json.loads(t)
                data = j.get("data")
                print(f"{body} -> status {j.get('status')} msg {j.get('message')!r} data[{len(data) if isinstance(data, list) else type(data).__name__}] {squash(json.dumps(data[:2]) if isinstance(data, list) else str(data), 400)}")
            except ValueError:
                print(f"{body} -> {r.status}: {squash(t, 300)}")
        except Exception as exc:  # noqa: BLE001
            print(f"{body} -> FAILED {str(exc)[:160]}")

    print("\n=== D. the announcement search box: does `query` filter?")
    for q in ("", "financial results", "board meeting", "book closure"):
        try:
            rows, total, on_page, skipped = dps.announcements_page(today - dt.timedelta(days=45), today, kind="C", count=100, offset=0) if not q else (None, None, None, None)
            if q:
                r = dps._call("POST", "/announcements", data={"type": "C", "symbol": "", "query": q, "count": 100, "offset": 0, "date_from": (today - dt.timedelta(days=45)).isoformat(), "date_to": today.isoformat(), "page": "annc"})
                rows, total, on_page, skipped = d.parse_announcement_page(r.text)
            print(f"query {q!r}: total {total}, on page {on_page}, first titles: {[x['title'][:50] for x in (rows or [])[:3]]}")
        except Exception as exc:  # noqa: BLE001
            print(f"query {q!r}: FAILED {str(exc)[:160]}")

    print("\nrequests to the portal:", http.requests_to(d.HOST))
    return 0


if __name__ == "__main__":
    t = time.time()
    code = main()
    print(f"done in {time.time() - t:.0f}s")
    sys.exit(code)
