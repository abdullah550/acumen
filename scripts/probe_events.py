"""ONE-OFF (round 5): which dates does POST /payouts filter on, and how many rows does a window hold? Not part of the app; removed once the feed is verified."""
import datetime as dt
import re
import sys
import time
import traceback

from bs4 import BeautifulSoup

from acumen.config import load_config
from acumen.fetch import psx_dps as d
from acumen.fetch.http import Client

TOTAL = re.compile(r"Showing\s+([\d,]+)\s+to\s+([\d,]+)\s+of\s+([\d,]+)\s+entries", re.I)
LONG = re.compile(r"([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})")
CLOSE = re.compile(r"\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}")


def when(text):
    m = LONG.search(text)
    if not m:
        return None
    for fmt in ("%B %d %Y", "%b %d %Y"):
        try:
            return dt.datetime.strptime(f"{m.group(1)} {m.group(2)} {m.group(3)}", fmt).date()
        except ValueError:
            pass
    return None


def closure(text):
    out = []
    for s in CLOSE.findall(text):
        try:
            out.append(dt.datetime.strptime(s, "%Y-%m-%d" if "-" in s else "%d/%m/%Y").date())
        except ValueError:
            pass
    return out


def rows(html):
    soup = BeautifulSoup(html, "lxml")
    out = []
    for tr in soup.find_all("tr"):
        tds = tr.find_all("td", recursive=False)
        if len(tds) >= 6:
            t = [" ".join(td.get_text(" ", strip=True).split()) for td in tds]
            out.append((t[0], t[3], when(t[4]), closure(t[5]), t[4], t[5]))
    m = TOTAL.search(soup.get_text(" ", strip=True))
    return out, (int(m.group(3).replace(",", "")) if m else None)


def show(dps, label, body, n=4):
    try:
        html = dps._call("POST", "/payouts", data=body).text
    except Exception as exc:  # noqa: BLE001
        print(f"{label} {body} -> FAILED {str(exc)[:200]}")
        return
    rs, total = rows(html)
    ann = [r[2] for r in rs if r[2]]
    cl = [r[3][0] for r in rs if r[3]]
    print(f"{label} {body}: total {total}, rows {len(rs)}")
    print(f"   announced {min(ann) if ann else None} .. {max(ann) if ann else None} | book closure starts {min(cl) if cl else None} .. {max(cl) if cl else None} | no closure date on {sum(1 for r in rs if not r[3])}")
    for r in rs[:n]:
        print(f"   {r[0]:8} {r[1]:22} announced {r[4]} | closure {r[5]}")


def main() -> int:
    cfg = load_config()
    http = Client(cfg.user_agent, timeout=30)
    dps = d.Dps(http, interval=1.0, log=print)
    print("node ok:", dps.ensure_node(), "| token:", bool(dps.token), "|", dps.token_note)
    t = dt.date.today()
    iso = lambda n: (t + dt.timedelta(days=n)).isoformat()  # noqa: E731
    print("today", t)
    try:
        show(dps, "A last 3 days", {"from": iso(-3), "to": iso(0), "count": 100, "offset": 0})
        show(dps, "B days +20..+50", {"from": iso(20), "to": iso(50), "count": 100, "offset": 0})
        show(dps, "C days -45..-30", {"from": iso(-45), "to": iso(-30), "count": 100, "offset": 0})
        show(dps, "D days -45..+90, page 1", {"from": iso(-45), "to": iso(90), "count": 100, "offset": 0})
        show(dps, "D days -45..+90, page 2", {"from": iso(-45), "to": iso(90), "count": 100, "offset": 100}, n=2)
        show(dps, "E calendar 2026", {"from": "2026-01-01", "to": "2026-12-31", "count": 100, "offset": 0}, n=2)
        show(dps, "F a single day (today)", {"from": iso(0), "to": iso(0), "count": 100, "offset": 0})
        show(dps, "G symbol OGDC with a window", {"from": iso(-5), "to": iso(0), "symbol": "OGDC", "count": 100, "offset": 0})
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    print("requests to the portal:", http.requests_to(d.HOST))
    return 0


if __name__ == "__main__":
    t0 = time.time()
    code = main()
    print(f"done in {time.time() - t0:.0f}s")
    sys.exit(code)
