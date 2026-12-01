"""ONE-OFF: asks the PSX portal for company announcements and prints what came back, so the parser and classifier can be checked
against the real thing. Not part of the app; removed once the feed is verified."""
import collections
import datetime as dt
import sys
import time
import traceback

from acumen.config import load_config
from acumen.desk import events as ev
from acumen.fetch import psx_dps as d
from acumen.fetch.http import Client


def raw(dps, body):
    r = dps._call("POST", "/announcements", data=body)
    return r


def main() -> int:
    cfg = load_config()
    http = Client(cfg.user_agent, timeout=30)
    dps = d.Dps(http, interval=1.2, log=print)
    print("node ok:", dps.ensure_node(), "| token:", bool(dps.token), "|", dps.token_note)
    today = dt.date.today()
    start = today - dt.timedelta(days=10)
    body = {"type": "C", "symbol": "", "query": "", "count": 100, "offset": 0, "date_from": start.isoformat(), "date_to": today.isoformat(), "page": "annc"}

    print("\n=== A. raw reply, type C, last 10 days, first page")
    try:
        r = raw(dps, body)
        txt = r.text
        print("status", r.status, "| bytes", len(r.content), "| content-type", r.headers.get("Content-Type") or r.headers.get("content-type"))
        print("--- first 3000 characters")
        print(txt[:3000])
        print("--- last 600 characters")
        print(txt[-600:])
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== B. parsed")
    try:
        rows = d.parse_announcements(txt)
        print(len(rows), "rows parsed")
        for x in rows[:40]:
            c = ev.classify(x["title"])
            print(f"{x['date']} {x['time'] or '--:--'} {x['symbol']:8s} {str(c and c['kind']):9s} {str(c and c['on']):10s} doc={x['doc']} | {x['title'][:130]}")
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== C. paging: second page and a page size of 25")
    for off, cnt in ((100, 100), (0, 25), (25, 25)):
        try:
            rows = dps.announcements(start, today, kind="C", count=cnt, offset=off)
            print(f"offset {off} count {cnt}: {len(rows)} rows; first: {rows[0]['date'] if rows else None} {rows[0]['symbol'] if rows else ''} | last: {rows[-1]['date'] if rows else None} {rows[-1]['symbol'] if rows else ''}")
        except Exception as exc:  # noqa: BLE001
            print(f"offset {off} count {cnt}: FAILED {exc}")

    print("\n=== D. one share, last 120 days (OGDC)")
    try:
        rows = dps.announcements(today - dt.timedelta(days=120), today, kind="C", symbol="OGDC", count=100)
        print(len(rows), "rows")
        for x in rows[:30]:
            c = ev.classify(x["title"])
            print(f"{x['date']} {x['symbol']:6s} {str(c and c['kind']):9s} {str(c and c['on']):10s} | {x['title'][:140]}")
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== E. survey: 30 days, up to 8 pages")
    kinds = collections.Counter()
    unclassified = collections.Counter()
    seen = 0
    try:
        for page in range(8):
            rows = dps.announcements(today - dt.timedelta(days=30), today, kind="C", count=100, offset=page * 100)
            seen += len(rows)
            for x in rows:
                c = ev.classify(x["title"])
                if c:
                    kinds[c["kind"]] += 1
                else:
                    unclassified[" ".join(x["title"].split())[:90]] += 1
            if len(rows) < 100:
                break
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    print("rows seen:", seen, "| kinds:", dict(kinds))
    print("--- most common unclassified titles")
    for t, n in unclassified.most_common(70):
        print(f"{n:4d}  {t}")
    print("\nrequests to the portal:", http.requests_to(d.HOST))
    return 0


if __name__ == "__main__":
    t = time.time()
    code = main()
    print(f"done in {time.time() - t:.0f}s")
    sys.exit(code)
