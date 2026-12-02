"""ONE-OFF (round 4): reads the PSX payouts page and its data endpoint, and the AGM calendar. Not part of the app; removed once the feed is verified."""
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

    print("\n=== A. script.js: the payouts page and its request")
    try:
        js = dps._call("GET", "/static/script.js?v=1.81").text
        for pat in (r"""addRoute\("\^/payouts[^)]*\)[^)]*\)""", r"psx\.page\.Payouts\s*=", r"""\$\.(?:post|get|ajax)\(\s*["']/payouts"""):
            for m in list(re.finditer(pat, js))[:3]:
                a = max(0, m.start() - 100)
                print(f"  [{pat[:30]}] ...{squash(js[a:m.end() + 1400], 1700)}")
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== B. the payouts page")
    try:
        r = dps._call("GET", "/payouts")
        txt = r.text
        print("status", r.status, "| bytes", len(txt))
        soup = BeautifulSoup(txt, "lxml")
        for t in soup.find_all("table"):
            print("TABLE:", squash(str(t), 1500))
        for sel in soup.find_all("select"):
            print("SELECT:", squash(str(sel), 500))
        for inp in soup.find_all("input"):
            if inp.get("id") or inp.get("name") in ("from", "to", "date"):
                print("INPUT:", squash(str(inp), 250))
        body = soup.get_text(" ", strip=True)
        j = body.find("Payouts")
        print("TEXT:", squash(body[j: j + 900], 1000))
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\n=== C. data requests")
    start = (today - dt.timedelta(days=30)).isoformat()
    end = (today + dt.timedelta(days=30)).isoformat()
    tries = [
        ("POST", "/payouts", {"from": start, "to": end}),
        ("POST", "/payouts", {"date_from": start, "date_to": end}),
        ("POST", "/payouts", {"from": start, "to": end, "count": 100, "offset": 0}),
        ("POST", "/payouts", {"symbol": "OGDC"}),
        ("POST", "/payouts", {}),
        ("POST", "/company/payouts", {"symbol": "OGDC"}),
        ("GET", "/payouts?from=" + start + "&to=" + end, None),
    ]
    for method, path, body in tries:
        try:
            r = dps._call(method, path, data=body) if method == "POST" else dps._call(method, path)
            t = r.text
            print(f"{method} {path} {body} -> {r.status}, {len(t)} bytes: {squash(t, 1100)}")
        except Exception as exc:  # noqa: BLE001
            print(f"{method} {path} {body} -> FAILED {str(exc)[:160]}")

    print("\n=== D. AGM/EOGM calendar: the next 30 days")
    try:
        r = dps._call("POST", "/calendar", data={"from": today.isoformat(), "to": end})
        j = json.loads(r.text)
        data = j.get("data") or []
        print(len(data), "events; first 6:")
        for e in data[:6]:
            print("  ", json.dumps(e)[:400])
    except Exception:  # noqa: BLE001
        traceback.print_exc()

    print("\nrequests to the portal:", http.requests_to(d.HOST))
    return 0


if __name__ == "__main__":
    t = time.time()
    code = main()
    print(f"done in {time.time() - t:.0f}s")
    sys.exit(code)
