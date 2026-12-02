"""ONE-OFF (round 2): reads the PSX announcements and calendar pages so the parser, the classifier and a calendar source can be checked
against the real portal. Not part of the app; removed once the feed is verified."""
import collections
import datetime as dt
import re
import sys
import time
import traceback

from bs4 import BeautifulSoup

from acumen.config import load_config
from acumen.desk import events as ev
from acumen.fetch import psx_dps as d
from acumen.fetch.http import Client


def main() -> int:
    cfg = load_config()
    http = Client(cfg.user_agent, timeout=30)
    dps = d.Dps(http, interval=1.0, log=print)
    print("node ok:", dps.ensure_node(), "| token:", bool(dps.token), "|", dps.token_note)
    today = dt.date.today()

    print("\n=== A. first page, last 10 days: which rows are skipped and why")
    try:
        rows, total, on_page, skipped = dps.announcements_page(today - dt.timedelta(days=10), today, kind="C", count=100, offset=0)
        print(f"total {total} | on page {on_page} | parsed {len(rows)} | skipped {len(skipped)}")
        for s in skipped[:20]:
            print("  skipped:", s)
        # the raw HTML of the first few skipped rows
        r = dps._call("POST", "/announcements", data={"type": "C", "symbol": "", "query": "", "count": 100, "offset": 0, "date_from": (today - dt.timedelta(days=10)).isoformat(), "date_to": today.isoformat(), "page": "annc"})
        soup = BeautifulSoup(r.text, "lxml")
        shown = 0
        for tr in soup.find("tbody").find_all("tr"):
            tds = tr.find_all("td", recursive=False)
            sym = tds[2].get_text(" ", strip=True).upper() if len(tds) > 2 else ""
            if not d.SYMBOL_RX.match(sym) and shown < 3:
                shown += 1
                print("  RAW ROW:", re.sub(r"\s+", " ", str(tr))[:900])
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== B. survey: last 45 days, paged by the portal's own counts")
    kinds = collections.Counter()
    samples = collections.defaultdict(list)
    unclassified = collections.Counter()
    seen = skipped_n = 0
    start = today - dt.timedelta(days=45)
    try:
        for page in range(30):
            rows, total, on_page, skipped = dps.announcements_page(start, today, kind="C", count=100, offset=page * 100)
            seen += on_page
            skipped_n += len(skipped)
            for x in rows:
                c = ev.classify(x["title"])
                if c:
                    kinds[c["kind"]] += 1
                    if len(samples[c["kind"]]) < 14:
                        samples[c["kind"]].append(f"{x['date']} {x['symbol']:7s} on={c['on']} | {x['title'][:120]}")
                else:
                    unclassified[" ".join(x["title"].split())[:100]] += 1
            if on_page < 100 or (total is not None and (page + 1) * 100 >= total):
                break
        print(f"pages {page + 1} | total {total} | rows seen {seen} | unreadable {skipped_n} | kinds {dict(kinds)}")
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    for k, lst in samples.items():
        print(f"--- samples: {k}")
        for line in lst:
            print("  ", line)
    kw = re.compile(r"result|board|dividend|bonus|right|closure|entitle|payout|book|earning|profit|financial|interim|final", re.I)
    print("--- unclassified titles that mention a keyword")
    n = 0
    for t, c in unclassified.most_common():
        if kw.search(t):
            print(f"{c:4d}  {t}")
            n += 1
            if n >= 60:
                break

    print("\n=== C. calendar page")
    try:
        r = dps._call("GET", "/calendar")
        print("status", r.status, "| bytes", len(r.content))
        txt = r.text
        print(txt[:2500])
        soup = BeautifulSoup(txt, "lxml")
        srcs = [s["src"] for s in soup.find_all("script", src=True)]
        print("--- scripts:", srcs)
        hits = 0
        for src in srcs[:8]:
            if src.startswith("//") or src.startswith("http") and "psx.com.pk" not in src:
                continue
            try:
                js = dps._call("GET", src if src.startswith("/") else "/" + src).text
            except Exception as exc:  # noqa: BLE001
                print("  could not read", src, exc)
                continue
            for m in re.finditer(r"calendar", js, re.I):
                a = max(0, m.start() - 160)
                print(f"  [{src}] ...{re.sub(chr(10), ' ', js[a:m.end() + 240])}")
                hits += 1
                if hits >= 14:
                    break
            if hits >= 14:
                break
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== D. calendar data requests")
    for method, path, body in (("POST", "/calendar", {"type": "board", "date": today.isoformat()}), ("POST", "/calendar", {}), ("GET", "/calendar/board", None), ("POST", "/calendar/data", {})):
        try:
            r = dps._call(method, path, data=body) if method == "POST" else dps._call(method, path)
            print(f"{method} {path} {body} -> {r.status}, {len(r.content)} bytes: {re.sub(r'\\s+', ' ', r.text[:400])}")
        except Exception as exc:  # noqa: BLE001
            print(f"{method} {path} {body} -> FAILED {str(exc)[:200]}")

    print("\nrequests to the portal:", http.requests_to(d.HOST))
    return 0


if __name__ == "__main__":
    t = time.time()
    code = main()
    print(f"done in {time.time() - t:.0f}s")
    sys.exit(code)
