"""The Risk Desk's report on the command line: holdings measured against the risk model Acumen publishes, as text or as JSON.

``analyse`` does the measuring with the functions of :mod:`acumen.desk.portfolio` (the website's arithmetic, held to it by a golden-file test) and
returns plain data; ``render`` turns that into a plain-text report for a terminal or a file. Nothing here touches the network or the disk.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

from . import portfolio as P
from .holdings import Holdings

REVERSE_LOSSES = (10.0, 25.0)  # the portfolio losses the reverse stress test is asked about, percent
VERSION = 1


class ReportError(Exception):
    """The report cannot be made. ``str(error)`` says why; ``fixable`` is true when the person can put it right (a symbol that is not a share)."""

    def __init__(self, message: str, *, fixable: bool = False):
        super().__init__(message)
        self.fixable = fixable


def _json_safe(x: Any) -> Any:
    """Strict JSON has no Infinity or NaN: they become ``None``; tuples become lists."""
    if isinstance(x, float):
        return x if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: _json_safe(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_json_safe(v) for v in x]
    return x


def instrument_rows(instruments: Mapping[str, Any] | None) -> dict[str, Mapping[str, Any]]:
    """Rows of ``instruments.json`` by symbol, PSX shares only: what stands in for a share the risk model does not cover."""
    return {r["sym"]: r for r in (instruments or {}).get("rows") or [] if str(r.get("id") or "").startswith("PSX:") and r.get("sym")}


def quotes_of(prices: Mapping[str, Any] | None) -> dict[str, float]:
    """The latest price of each instrument in ``prices.json`` (``{"quotes": {id: [price, change, time]}}``)."""
    out: dict[str, float] = {}
    for iid, q in ((prices or {}).get("quotes") or {}).items():
        if isinstance(q, (list, tuple)) and q and isinstance(q[0], (int, float)) and not isinstance(q[0], bool) and math.isfinite(q[0]) and q[0] > 0:
            out[iid] = float(q[0])
    return out


def _share(x: float | None) -> float | None:
    return None if x is None else x * 100


# ---------------------------------------------------------------------------------------------- measuring
def analyse(R: Mapping[str, Any], h: Holdings, *, rows: Mapping[str, Mapping[str, Any]] | None = None, prices: Mapping[str, float] | None = None) -> dict[str, Any]:
    """Everything the report says, as plain data. ``rows`` maps a symbol to its row of ``instruments.json`` (for a share the model does not cover) and
    ``prices`` maps an id to a newer price than the model's; both are optional."""
    if not isinstance(R, Mapping) or ("ready" not in R and "factors" not in R):
        raise ReportError("that is not a risk model: expected the risk.json that Acumen publishes", fixable=True)
    model = P.index_model(R)
    if model is None:
        note = R.get("note")
        raise ReportError("the risk model is not ready" + (f": {note}" if note else " (risk.json says ready: false)") + ", so there is nothing to measure the portfolio against")
    defaults = R.get("defaults") or {}
    rules = P.resolve_limits(defaults.get("rules"), h.rules)
    participation = h.settings.get("participation") or (defaults.get("liquidity") or {}).get("participation_pct") or 20
    horizon = h.settings.get("horizon") or 21
    pf = P.build_portfolio(h.lots, h.cash, model, price_of=(prices or {}).get, row_of=(rows or {}).get)
    if not pf["positions"]:
        left = ", ".join(u["sym"] for u in pf["unknown"])
        raise ReportError("none of the holdings is a share the risk model or the instrument list knows" + (f" ({left})" if left else "") + ", so there is nothing to measure", fixable=True)
    risk = P.portfolio_risk(model, pf, 1)
    liq = P.liquidity(pf, participation)
    ev = P.evaluate(model, pf, rules, participation, risk=risk)
    td, nav = model["td"], pf["nav"]
    sqrt_td = math.sqrt(td)

    positions = []
    for i, p in enumerate(pf["positions"]):
        positions.append({
            "symbol": p["sym"], "name": p["name"], "sector": p["sec"], "in_model": not p["s"].get("synthetic"), "quantity": p["qty"], "price": p["px"], "value": p["value"],
            "weight_pct": p["w"] * 100, "average_cost": p["cost"], "gain": p["pl"], "gain_pct": p["pl_pct"], "first_bought": p["first"],
            "volatility_pct": risk["vols"][i] * sqrt_td, "beta": P.loadings(p["s"])[0][1], "risk_share_pct": risk["rc"][i] * 100, "days_to_sell": liq["rows"][i]["days"],
        })
    with_cost = [p for p in pf["positions"] if p["cost"] is not None]
    cost_basis = sum(p["cost_value"] for p in with_cost)
    gain = sum(p["pl"] for p in with_cost)
    counts: dict[str, int] = {}
    for p in pf["positions"]:
        counts[p["sec"]] = counts.get(p["sec"], 0) + 1

    hist = risk["hist"]
    split = risk["split"]
    stress = []
    for pr in R["scen"].get("presets") or []:
        st = P.stress_test(model, pf, {"mkt": pr.get("mkt"), "fx": pr.get("fx"), "rate": pr.get("rate") or 0}, horizon)
        worst = sorted(st["rows"], key=lambda r: r["pnl"])[:3]
        stress.append({"id": pr.get("id"), "label": pr.get("label"), "description": pr.get("desc"), "market_pct": pr.get("mkt"), "usdpkr_pct": pr.get("fx"), "rate_points": pr.get("rate") or 0,
                       "pnl": st["pnl"], "pct": st["pct"], "after": st["after"], "own_risk_band_pct": st["band"], "horizon_days": horizon,
                       "worst": [{"symbol": r["sym"], "pnl": r["pnl"], "move_pct": r["move"]} for r in worst]})
    replays = []
    for rp in R["scen"].get("replays") or []:
        rt = P.replay_test(model, pf, rp)
        replays.append({"id": rp.get("id"), "kind": rp.get("kind"), "label": rp.get("label"), "from": rp.get("from"), "to": rp.get("to"), "days": rp.get("days"),
                        "market_pct": rp.get("mkt"), "usdpkr_pct": rp.get("fx"), "pct": rt["pct"], "pnl": rt["pnl"]})
    reverse = []
    for loss in REVERSE_LOSSES:
        rv = P.reverse_stress(model, pf, loss)
        reverse.append({"loss_pct": loss, "market_move_pct": rv["market"], "usdpkr_move_pct": rv["fx"], "rate_move_points": rv["rate"],
                        "market_vs_worst_month": rv["market_vs_worst"], "usdpkr_vs_worst_slide": rv["fx_vs_worst"], "sensitivity": rv["sens"]})
    worst_month = ((R.get("market") or {}).get("worst") or {}).get("21d")
    slowest = sorted(liq["rows"], key=lambda r: -r["days"])[:5]

    report = {
        "app": "acumen", "kind": "desk-report", "version": VERSION,
        "meta": {"asof": R.get("asof"), "model_generated_at": R.get("generated_at"), "shares_in_model": len(R["shares"]), "factors": model["K"],
                 "model_window": {"from": (R.get("model") or {}).get("from"), "to": (R.get("model") or {}).get("to")}, "holdings_file": h.source,
                 "prices": "the latest quotes in the published data" if prices else "the risk model's last closing prices",
                 "stress_horizon_days": horizon, "participation_pct": participation, "worst_market_month_pct": worst_month},
        "portfolio": {"value": nav, "invested": pf["invested"], "cash": pf["cash"], "cash_pct": pf["cash_w"] * 100, "holdings": len(pf["positions"]), "sectors": len(counts),
                      "cost_basis": cost_basis if with_cost else None, "gain": gain if with_cost else None, "gain_pct": gain / cost_basis * 100 if cost_basis > 0 else None,
                      "positions_without_cost": len(pf["positions"]) - len(with_cost), "not_covered": pf["unknown"],
                      "estimated_positions": [p["sym"] for p in pf["positions"] if p["s"].get("synthetic")]},
        "positions": positions,
        "sectors": [{"sector": s["sec"], "weight_pct": s["w"] * 100, "holdings": counts[s["sec"]]} for s in P.sector_weights(pf)],
        "risk": {"volatility_pct": risk["vol"], "daily_volatility_pct": risk["sd"], "var95_pct": risk["var95"], "var95_amount": risk["var95"] / 100 * nav, "es95_pct": risk["es95"],
                 "es95_amount": risk["es95"] / 100 * nav, "beta": risk["beta"], "systematic_pct": _share(risk["systematic"]),
                 "source_pct": {"market": split["market"] * 100, "usdpkr": split["fx"] * 100, "sector": split["sector"] * 100, "own": split["own"] * 100},
                 "history": None if hist is None else {"days": hist["days"], "var95_pct": hist["var95"], "worst_day_pct": hist["worst"]},
                 "diversification_ratio": risk["div_ratio"], "effective_positions": risk["eff_n"],
                 "most_alike": [{"a": r["a"], "b": r["b"], "correlation": r["rho"], "weight_a_pct": r["wa"] * 100, "weight_b_pct": r["wb"] * 100} for r in risk["pairs"][:5]]},
        "contributors": sorted(({"symbol": p["symbol"], "risk_share_pct": p["risk_share_pct"], "weight_pct": p["weight_pct"]} for p in positions), key=lambda r: -r["risk_share_pct"])[:5],
        "stress": stress, "replays": replays, "reverse": reverse,
        "liquidity": {"participation_pct": participation, "worst_days": liq["worst"], "within": [{"days": b["d"], "pct": b["pct"]} for b in liq["buckets"]],
                      "slowest": [{"symbol": r["sym"], "days": r["days"], "value": r["value"]} for r in slowest]},
        "limits": {"summary": ev["summary"], "rules": [{"id": r["id"], "label": r["label"], "group": r["group"], "kind": r["kind"], "unit": r["unit"], "limit": r["limit"], "value": r["value"],
                                                        "status": r["status"], "headroom": r["headroom"], "at": r.get("at"), "items": r["items"]} for r in ev["results"]]},
    }
    return _json_safe(report)


# ---------------------------------------------------------------------------------------------- writing
def _money(x: float | None) -> str:
    if x is None:
        return "n/a"
    s = f"{x:,.0f}"
    return "0" if s == "-0" else s


def _pct(x: float | None, d: int = 1, sign: bool = False) -> str:
    if x is None:
        return "n/a"
    s = f"{x:.{d}f}"
    if float(s) == 0:
        return f"{abs(float(s)):.{d}f}%"  # never "-0.0%"
    return ("+" if sign and float(s) > 0 else "") + s + "%"


def _days(x: float | None) -> str:
    if x is None:
        return "never"
    return "<0.1" if x < 0.05 else f"{x:.1f}" if x < 100 else f"{x:,.0f}"


def _short(text: str | None, n: int) -> str:
    t = str(text or "")
    return t if len(t) <= n else t[: n - 2] + ".."


def _table(head: Sequence[str], rows: Sequence[Sequence[str]], align: str, indent: int = 2) -> list[str]:
    """Columns as wide as their widest cell; ``align`` has one letter per column, ``l`` or ``r``."""
    widths = [max(len(head[i]), *(len(r[i]) for r in rows)) if rows else len(head[i]) for i in range(len(head))]

    def line(cells: Sequence[str]) -> str:
        return " " * indent + "  ".join(c.ljust(w) if a == "l" else c.rjust(w) for c, w, a in zip(cells, widths, align)).rstrip()

    return [line(head), " " * indent + "  ".join("-" * w for w in widths)] + [line(r) for r in rows]


def _ascii(text: str) -> str:
    """A terminal on an older Windows code page cannot print every typographic character."""
    return text.translate({0x2019: "'", 0x2018: "'", 0x201C: '"', 0x201D: '"', 0x2013: "-", 0x2014: "-", 0x2212: "-", 0x00A0: " "})


def _limit_value(r: Mapping[str, Any], v: float | None) -> str:
    if v is None:
        return "n/a"
    unit = r["unit"]
    if unit == " PKR":
        return f"{v:,.0f}"
    if unit == " days":
        return "never" if v >= 1e8 else _days(v)
    if unit == "%":
        return f"{v:.1f}%"
    return f"{v:.2f}" if r["id"] == "max_beta" else f"{v:g}"


def render(rep: Mapping[str, Any]) -> str:
    """The plain-text report."""
    m, pt, rk = rep["meta"], rep["portfolio"], rep["risk"]
    out: list[str] = []
    add = out.append
    win = m["model_window"]
    add("ACUMEN RISK DESK REPORT")
    add(f"As of {m['asof']}, valued at {m['prices']}.")
    add(f"Risk model: {m['shares_in_model']} shares, {m['factors']} risk factors, built from prices {win['from']} to {win['to']}. Holdings: {m['holdings_file'] or 'as given'}." + (f" Data: {m['data_from']}." if m.get("data_from") else ""))

    add("\n1. PORTFOLIO")
    add(f"  Value              PKR {_money(pt['value'])}  (invested {_money(pt['invested'])}, cash {_money(pt['cash'])} = {_pct(pt['cash_pct'])})")
    if pt["gain"] is not None:
        add(f"  Gain on cost       PKR {_money(pt['gain'])} ({_pct(pt['gain_pct'], 1, True)}) on PKR {_money(pt['cost_basis'])} paid" + (f"; {pt['positions_without_cost']} holding(s) have no cost and are left out" if pt["positions_without_cost"] else ""))
    add(f"  Holdings           {pt['holdings']} shares in {pt['sectors']} sector(s); independent bets about {rk['effective_positions']:.1f}" if rk["effective_positions"] else f"  Holdings           {pt['holdings']} shares in {pt['sectors']} sector(s)")
    for u in pt["not_covered"]:
        add(f"  NOT COVERED        {u['sym']} x {u['qty']:,.0f}: unknown to the risk model and the instrument list; left out of every figure below")
    if pt["estimated_positions"]:
        add(f"  Estimated          {', '.join(pt['estimated_positions'])}: too thinly traded for the model, treated like the market with a generous allowance for their own risk")

    add("\n2. HOLDINGS (largest first)")
    head = ["Symbol", "Sector", "Quantity", "Price", "Value", "Weight", "Gain", "Vol/yr", "Risk", "Days to sell"]
    body = [[p["symbol"], _short(p["sector"], 24), f"{p['quantity']:,.0f}", f"{p['price']:,.2f}", _money(p["value"]), _pct(p["weight_pct"]), _pct(p["gain_pct"], 1, True) if p["gain_pct"] is not None else "-",
             _pct(p["volatility_pct"], 0), _pct(p["risk_share_pct"], 0), _days(p["days_to_sell"])] for p in rep["positions"]]
    out += _table(head, body, "llrrrrrrrr")
    add("  Risk = this holding's share of the portfolio's total risk. Days to sell = at " + f"{m['participation_pct']:g}% of its daily trading value.")

    add("\n3. SECTORS")
    out += _table(["Sector", "Weight", "Holdings"], [[_short(s["sector"], 40), _pct(s["weight_pct"]), str(s["holdings"])] for s in rep["sectors"]], "lrr")

    add("\n4. RISK (measured by the risk model, over the next trading day unless said)")
    add(f"  Volatility         {_pct(rk['volatility_pct'])} a year ({_pct(rk['daily_volatility_pct'], 2)} a day)")
    add(f"  One-day loss       on 1 day in 20 you lose at least {_pct(rk['var95_pct'], 2)} (PKR {_money(rk['var95_amount'])}); on those days the average loss is {_pct(rk['es95_pct'], 2)} (PKR {_money(rk['es95_amount'])})")
    if rk["history"]:
        hi = rk["history"]
        add(f"  Replayed           the same exposure over the last {hi['days']} days of market, rupee and sector moves: 1 day in 20 lost {_pct(hi['var95_pct'], 2)}, the worst day {_pct(hi['worst_day_pct'], 2)} (the shares' own moves are not in this)")
    s = rk["source_pct"]
    add(f"  Beta               {rk['beta']:.2f}: the portfolio moves about {rk['beta']:.2f}% for each 1% move of the KSE-100" if rk["beta"] is not None else "  Beta               n/a")
    add(f"  Comes from         market {_pct(s['market'], 0)}, rupee {_pct(s['usdpkr'], 0)}, sectors {_pct(s['sector'], 0)}, the shares' own {_pct(s['own'], 0)}")
    if rk["diversification_ratio"]:
        add(f"  Diversification    {rk['diversification_ratio']:.2f} (1.00 means everything moves together; higher is better)")
    if rk["most_alike"]:
        add("  Move most alike    " + "; ".join(f"{r['a']}/{r['b']} {r['correlation']:.2f}" for r in rep["risk"]["most_alike"][:3]) + " (correlation)")
    add("  Biggest risk       " + ", ".join(f"{c['symbol']} {_pct(c['risk_share_pct'], 0)} of the risk for {_pct(c['weight_pct'], 0)} of the money" for c in rep["contributors"][:3]))

    add(f"\n5. STRESS TESTS (what a scenario would do to this portfolio; the band is one standard deviation of the shares' own moves over {m['stress_horizon_days']:g} days)")
    body = [[x["label"], _pct(x["market_pct"], 0, True) if x["market_pct"] is not None else "-", _pct(x["usdpkr_pct"], 0, True) if x["usdpkr_pct"] is not None else "-",
             f"{x['rate_points']:+g}" if x["rate_points"] else "-", _pct(x["pct"], 1, True), _money(x["pnl"]), "+/-" + _pct(x["own_risk_band_pct"], 1),
             ", ".join(f"{w['symbol']} {_pct(w['move_pct'], 0, True)}" for w in x["worst"][:2])] for x in rep["stress"]]
    out += _table(["Scenario", "Market", "USD/PKR", "Rates", "Portfolio", "PKR", "Band", "Hit hardest"], body, "lrrrrrrl")
    add("  Market = KSE-100 move; USD/PKR = move of the dollar against the rupee (up is a weaker rupee); Rates = change of the policy rate in points. The rate effect is an assumption (set in config.yml).")

    if rep["replays"]:
        add("\n6. HISTORY REPLAYED (the same holdings through the worst stretches of the last years)")
        body = [[x["label"] or x["id"], f"{x['from']} to {x['to']}", _pct(x["market_pct"], 1, True), _pct(x["usdpkr_pct"], 1, True), _pct(x["pct"], 1, True), _money(x["pnl"])] for x in rep["replays"]]
        out += _table(["Episode", "Dates", "Market", "USD/PKR", "Portfolio", "PKR"], body, "llrrrr")

    add("\n7. HOW BIG A SHOCK WOULD IT TAKE (reverse stress test)")
    for r in rep["reverse"]:
        parts = []
        mv = r["market_move_pct"]
        parts.append(f"the market falls {_pct(abs(mv), 0)}" + (f" ({r['market_vs_worst_month']:.1f}x the worst month on record)" if r["market_vs_worst_month"] else "") if mv is not None else "no market fall alone would do it")
        fx = r["usdpkr_move_pct"]
        parts.append(f"the dollar rises {_pct(fx, 0)} against the rupee" if fx is not None else "no rupee move alone would do it")
        rt = r["rate_move_points"]
        parts.append(f"rates rise {rt:.1f} points" if rt is not None else "no rate move alone would do it")
        add(f"  To lose {r['loss_pct']:g}%: " + "; or ".join(parts) + ".")

    lq = rep["liquidity"]
    add(f"\n8. LIQUIDITY (selling at {lq['participation_pct']:g}% of each share's daily trading value)")
    add("  Sold within " + ", ".join(f"{b['days']} day(s): {_pct(b['pct'], 0)}" for b in lq["within"]) + ".")
    add("  Slowest to sell: " + ", ".join(f"{x['symbol']} {_days(x['days'])} days" for x in lq["slowest"][:5]) + ".")

    sm = rep["limits"]["summary"]
    add(f"\n9. LIMITS ({sm['breach']} broken, {sm['warn']} close, {sm['ok']} fine)")
    marks = {"breach": "BREACH", "warn": "close", "ok": "ok", "off": "off"}
    body = []
    for r in rep["limits"]["rules"]:
        kind = "at most" if r["kind"] == "max" else "at least"
        who = ", ".join(i["label"] for i in r["items"][:4])
        body.append([marks[r["status"]], r["label"], _limit_value(r, r["value"]), f"{kind} {_limit_value(r, r['limit'])}" if r["id"] != "blocked" else "none held", _short(who, 40)])
    out += _table(["Status", "Rule", "Now", "Limit", "Over the limit"], body, "llrll")
    add("\nThis is a measurement from a statistical model of past prices, not advice. It cannot see news, and tomorrow is not obliged to look like the last five years.")
    return _ascii("\n".join(out)) + "\n"
