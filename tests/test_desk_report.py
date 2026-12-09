"""The Risk Desk's report on the command line: reading a holdings file, reading the published data (plain, sealed, or from the website), and the report."""

from __future__ import annotations

import json
import math
import types
from pathlib import Path

import pytest

from acumen import cli
from acumen.desk import holdings as hold
from acumen.desk import report as rep
from acumen.desk.source import DataSource, SourceError, open_source
from acumen.fetch.http import HttpError, Reply
from acumen.outputs import Writer
from tests.test_desk import cfg_get, desk_build, world

GOOD = "a long passphrase for the tests"
STAMP = "2026-01-01T00:00:00Z"


@pytest.fixture(scope="module")
def published(tmp_path_factory):
    """The model of ``tests/test_desk.py`` written the way the pipeline writes its data folder: once plain, once sealed."""
    _idx, mkt, fx, bars, rows, _truth, _raw = world(T=800)
    model = desk_build.build(cfg_get, bars=bars, rows=rows, bench=mkt, usdpkr=fx, now_iso=STAMP)
    instruments = {"rows": [{"id": "PSX:THIN1", "m": "psx", "sym": "THIN1", "name": "Thin Co", "sec": "Food", "px": 50.0, "adv": 2_000_000.0},
                            {"id": "CRYPTO:BTC", "m": "crypto", "sym": "BTC", "px": 1.0, "adv": 1.0}]}
    prices = {"generated_at": STAMP, "quotes": {s["id"]: [s["px"] * 1.01, 1.0, STAMP] for s in model["shares"]} | {"BAD": [None, 0, STAMP], "PSX:THIN1": [51.0, 2.0, STAMP]}}
    made = {}
    for name, secret in (("plain", None), ("sealed", GOOD)):
        root = tmp_path_factory.mktemp(name)
        w = Writer(root, secret)
        w.write_meta({"files": {k: w.write(k, v) for k, v in (("risk", model), ("instruments", instruments), ("prices", prices))}})
        made[name] = root
    return types.SimpleNamespace(model=model, plain=made["plain"], sealed=made["sealed"], prices=prices)


def backup(model, n: int = 5, **extra):
    shares = sorted(model["shares"], key=lambda s: -s["adv"])[:n]
    lots = [{"id": f"l{i}", "sym": s["sym"], "qty": round(1_000_000 / s["px"]), "cost": round(s["px"] * 0.9, 2), "date": "2025-06-01"} for i, s in enumerate(shares)]
    return {"app": "acumen", "kind": "desk-data", "version": 1, "lots": lots, "cash": 500_000, "rules": {"limits": {}, "off": {}, "blocked": []}, "settings": {"participation": 20, "horizon": 21}, **extra}


def csv_of(obj) -> str:
    return "symbol,quantity,average_cost,date,note\n" + "".join(f"{l['sym']},{l['qty']},{l['cost']},{l['date']},\n" for l in obj["lots"])


def write(path: Path, text: str) -> Path:
    path.write_text(text, encoding="utf-8")
    return path


# ------------------------------------------------------------------------------------------------ holdings files
def test_text_rows_are_read_the_way_the_app_reads_them():
    text = "﻿# my broker statement\nSymbol;Quantity;Cost;Date;Note\npsx:ogdc;1,000;250.5;12/03/2025;core holding\nHBL\t500\t300\t2025-3-9\n"
    lots, errors = hold.parse_text(text.lstrip("﻿"))
    assert errors == []
    assert [(l["sym"], l["qty"], l["cost"], l["date"], l["note"]) for l in lots] == [("OGDC", 1000, 250.5, "2025-03-12", "core holding"), ("HBL", 500, 300.0, "2025-03-09", "")]
    # spaces between the columns, a quoted cost with a thousands comma, and a row with no cost at all
    lots, errors = hold.parse_text('MEBL 20,000 "1,050.25"\nLUCK, 15000, ,2025-01-02\nFFC 7')
    assert errors == [] and [(l["sym"], l["qty"], l["cost"]) for l in lots] == [("MEBL", 20000, 1050.25), ("LUCK", 15000, None), ("FFC", 7, None)]


def test_unreadable_rows_are_listed_with_their_line_numbers_and_the_file_is_refused(tmp_path):
    path = write(tmp_path / "bad.csv", "symbol,quantity,cost\nOGDC,abc,10\n??,5,1\nHBL,10,x\nUBL,5.7,20,31/02/2025\n")
    with pytest.raises(hold.HoldingsError) as err:
        hold.load(path)
    p = err.value.problems
    assert len(p) == 4 and p[0].startswith("line 2: Quantity for OGDC") and p[1].startswith('line 3: "??" is not a share symbol') and p[2].startswith("line 4: Cost for HBL")
    assert p[3].startswith("line 5: Date for UBL")  # 5.7 shares is read as 5, but 31 February is not a date


def test_a_backup_of_the_app_is_read_with_its_limits_and_settings(tmp_path, published):
    obj = backup(published.model, 3, cash="1,250,000", rules={"limits": {"max_position_pct": 40}, "off": {"max_beta": True}, "blocked": ["abc"]}, settings={"participation": 10, "horizon": "oops"})
    h = hold.load(write(tmp_path / "b.json", json.dumps(obj)))
    assert len(h.lots) == 3 and h.cash == 1_250_000 and h.rules == {"limits": {"max_position_pct": 40}, "off": {"max_beta": True}, "blocked": ["abc"]}
    assert h.settings == {"participation": 10.0, "horizon": 21.0} and h.source == "b.json"
    assert hold.from_backup({**obj, "cash": -5}).cash == 0 and hold.from_backup({**obj, "cash": None}).cash == 0


def test_files_that_are_not_holdings_are_refused_in_plain_words(tmp_path, published):
    for name, text, words in [("a.json", json.dumps({"hello": 1}), "not an Acumen Risk Desk backup"), ("b.json", "{not json", "not valid JSON"), ("c.csv", "symbol,quantity\n", "holds no positions"),
                              ("d.json", json.dumps({**backup(published.model), "lots": [{"sym": "OGDC", "qty": 0}]}), "lot 1: Quantity for OGDC")]:
        with pytest.raises(hold.HoldingsError, match=words):
            hold.load(write(tmp_path / name, text))
    with pytest.raises(hold.HoldingsError, match="cannot read"):
        hold.load(tmp_path / "missing.csv")
    (tmp_path / "e.bin").write_bytes(b"\xff\xfe\x00\x01")
    with pytest.raises(hold.HoldingsError, match="not a text file"):
        hold.load(tmp_path / "e.bin")


# ------------------------------------------------------------------------------------------------ the published data
class Site:
    """The data folder served as a web address: what ``--site`` talks to, without a network."""

    def __init__(self, root: Path, base="https://me.github.io/acumen/data"):
        self.root, self.base, self.asked = root, base, []

    def get(self, url, **kw):
        self.asked.append(url)
        path = self.root / url[len(self.base):].lstrip("/") if url.startswith(self.base) else None
        if path is None or not path.is_file():
            raise HttpError("HTTP 404", url=url, status=404)
        return Reply(200, path.read_bytes(), url, {}, 0.0)


def test_plain_sealed_and_web_data_read_the_same(published):
    plain = DataSource(str(published.plain)).read("risk")
    assert plain["ready"] and plain["shares"][0]["id"] == published.model["shares"][0]["id"]
    assert DataSource(str(published.sealed), passphrase=GOOD).read("risk") == plain
    site = Site(published.sealed)
    assert DataSource("https://me.github.io/acumen/", passphrase=GOOD, http=site).read("risk") == plain  # the site's address, not the data folder's
    assert site.asked[0] == "https://me.github.io/acumen/data/meta.json"
    assert DataSource("https://me.github.io/acumen/data/", http=Site(published.plain)).read("prices")["quotes"]["PSX:THIN1"][0] == 51.0
    assert DataSource(str(published.plain)).read("nothing_here", required=False) is None


def test_sealed_data_needs_the_right_passphrase_and_says_so(published, tmp_path):
    with pytest.raises(SourceError, match="ACUMEN_PASSPHRASE") as e1:
        DataSource(str(published.sealed)).read("risk")
    assert e1.value.fixable
    with pytest.raises(SourceError, match="does not open"):
        DataSource(str(published.sealed), passphrase="not the passphrase").read("risk")
    with pytest.raises(SourceError, match="not a folder of Acumen data"):
        DataSource(str(tmp_path)).read("risk")
    with pytest.raises(SourceError, match="is not in"):
        DataSource(str(published.plain)).read("nothing_here")


def test_a_site_that_does_not_answer_is_not_the_persons_mistake():
    class Down:
        def get(self, url, **kw):
            raise HttpError("HTTP 503", url=url, status=503)

    with pytest.raises(SourceError) as err:
        DataSource("https://me.github.io/acumen", http=Down()).read("risk")
    assert not err.value.fixable and "could not fetch" in str(err.value)


def test_where_the_model_is_must_be_said_once(published, tmp_path):
    with pytest.raises(SourceError, match="say where the risk model is"):
        open_source()
    with pytest.raises(SourceError, match="only one of"):
        open_source(data=str(published.plain), site="https://x.y/z")
    read, where = open_source(default_dir=str(published.plain))
    assert read("risk")["ready"] and where == str(published.plain)
    one = write(tmp_path / "risk.json", json.dumps(published.model))
    read, _ = open_source(risk_file=str(one))
    assert read("risk")["ready"] and read("instruments", False) is None
    with pytest.raises(SourceError, match="not valid JSON"):
        open_source(risk_file=str(write(tmp_path / "x.json", "no")))


# ------------------------------------------------------------------------------------------------ the report
def test_a_csv_and_a_backup_of_the_same_holdings_give_the_same_report(published):
    obj = backup(published.model)
    from_json = hold.from_backup(obj, "a.json")
    from_csv = hold.from_text(csv_of(obj), "a.csv")
    from_csv.cash = from_json.cash
    a, b = rep.analyse(published.model, from_json), rep.analyse(published.model, from_csv)
    a["meta"].pop("holdings_file"), b["meta"].pop("holdings_file")
    assert a == b


def test_the_report_adds_up(published):
    obj = backup(published.model, 6)
    r = rep.analyse(published.model, hold.from_backup(obj))
    pt, rk = r["portfolio"], r["risk"]
    assert pt["holdings"] == 6 and pt["cash"] == 500_000
    assert pt["value"] == pytest.approx(sum(p["value"] for p in r["positions"]) + pt["cash"])
    assert sum(p["weight_pct"] for p in r["positions"]) + pt["cash_pct"] == pytest.approx(100)
    assert sum(s["weight_pct"] for s in r["sectors"]) == pytest.approx(100 - pt["cash_pct"]) and sum(s["holdings"] for s in r["sectors"]) == 6
    assert sum(rk["source_pct"].values()) == pytest.approx(100) and sum(p["risk_share_pct"] for p in r["positions"]) == pytest.approx(100)
    assert [p["value"] for p in r["positions"]] == sorted((p["value"] for p in r["positions"]), reverse=True)
    assert pt["gain_pct"] == pytest.approx(100 / 0.9 - 100, abs=0.05)  # every lot was bought 10% below the price in the model
    assert rk["var95_amount"] == pytest.approx(rk["var95_pct"] / 100 * pt["value"]) and rk["volatility_pct"] == pytest.approx(rk["daily_volatility_pct"] * math.sqrt(published.model["model"]["trading_days"]))
    assert len(r["stress"]) == len(published.model["scen"]["presets"]) and len(r["replays"]) == len(published.model["scen"]["replays"])
    assert {x["loss_pct"] for x in r["reverse"]} == {10.0, 25.0}
    assert r["limits"]["summary"]["breach"] + r["limits"]["summary"]["warn"] + r["limits"]["summary"]["ok"] <= len(r["limits"]["rules"])
    json.dumps(r, allow_nan=False)  # strict JSON: no NaN or Infinity anywhere


def test_a_share_the_model_lacks_is_estimated_and_one_nobody_knows_is_said_to_be_left_out(published):
    obj = backup(published.model, 3)
    obj["lots"] += [{"id": "t", "sym": "THIN1", "qty": 40_000, "cost": 45}, {"id": "u", "sym": "NOSUCH", "qty": 1000, "cost": 5}]
    rows = rep.instrument_rows(DataSource(str(published.plain)).read("instruments"))
    assert set(rows) == {"THIN1"}  # shares only, not the coin
    prices = rep.quotes_of(DataSource(str(published.plain)).read("prices"))
    assert "BAD" not in prices and prices["PSX:THIN1"] == 51.0
    r = rep.analyse(published.model, hold.from_backup(obj), rows=rows, prices=prices)
    thin = next(p for p in r["positions"] if p["symbol"] == "THIN1")
    assert not thin["in_model"] and thin["price"] == 51.0 and thin["value"] == 40_000 * 51 and r["portfolio"]["estimated_positions"] == ["THIN1"]
    assert r["portfolio"]["not_covered"] == [{"sym": "NOSUCH", "qty": 1000.0}] and r["meta"]["prices"].startswith("the latest quotes")
    text = rep.render(r)
    assert "NOT COVERED" in text and "NOSUCH" in text and "Estimated" in text and "THIN1" in text


def test_the_persons_own_limits_decide_what_is_a_breach(published):
    tight = backup(published.model, 4, rules={"limits": {"max_position_pct": 1, "min_positions": 20}, "off": {"max_sector_pct": True}, "blocked": [published.model["shares"][0]["sym"]]})
    loose = backup(published.model, 4, rules={"limits": {"max_position_pct": 99, "max_sector_pct": 99, "min_positions": 1, "min_cash_pct": 0, "max_vol_pct": 999, "max_var_pct": 99, "max_beta": 99,
                                                      "max_stress_loss_pct": 99, "max_days_to_sell": 999, "min_adv_value": 1}, "off": {}, "blocked": []})
    status = lambda r, i: next(x["status"] for x in r["limits"]["rules"] if x["id"] == i)  # noqa: E731
    a, b = rep.analyse(published.model, hold.from_backup(tight)), rep.analyse(published.model, hold.from_backup(loose))
    assert status(a, "max_position_pct") == "breach" and status(a, "min_positions") == "breach" and status(a, "max_sector_pct") == "off"
    assert b["limits"]["summary"]["breach"] == 0 and status(b, "max_position_pct") == "ok"


def test_the_report_refuses_what_it_cannot_measure(published):
    h = hold.from_backup(backup(published.model))
    with pytest.raises(rep.ReportError, match="not ready: The risk model needs") as e1:
        rep.analyse({"ready": False, "note": "The risk model needs at least 300 days of KSE-100 history."}, h)
    assert not e1.value.fixable
    with pytest.raises(rep.ReportError, match="not a risk model"):
        rep.analyse({"hello": 1}, h)
    with pytest.raises(rep.ReportError, match=r"none of the holdings.*\(AAA\)") as e2:
        rep.analyse(published.model, hold.Holdings(lots=[{"id": "1", "sym": "AAA", "qty": 5, "cost": None, "date": None, "stop": None, "note": ""}]))
    assert e2.value.fixable


def test_the_text_is_plain_ascii_with_every_section(published):
    text = rep.render(rep.analyse(published.model, hold.from_backup(backup(published.model))))
    assert all(ord(c) < 128 for c in text) and text.endswith("\n")
    for head in ("1. PORTFOLIO", "2. HOLDINGS", "3. SECTORS", "4. RISK", "5. STRESS TESTS", "6. HISTORY REPLAYED", "7. HOW BIG A SHOCK", "8. LIQUIDITY", "9. LIMITS"):
        assert head in text
    assert max(len(line) for line in text.splitlines()) < 200 and "nan" not in text.lower() and "inf" not in text.lower().replace("inform", "")


def test_numbers_are_written_without_negative_zero_or_missing_values():
    assert rep._pct(-0.04) == "0.0%" and rep._pct(-0.04, 1, True) == "0.0%" and rep._pct(2.345, 1, True) == "+2.3%" and rep._pct(None) == "n/a"
    assert rep._money(-0.3) == "0" and rep._money(-1234.5) == "-1,234" and rep._money(None) == "n/a"
    assert rep._days(None) == "never" and rep._days(0.01) == "<0.1" and rep._days(2.34) == "2.3" and rep._days(1234.5) == "1,234"
    assert rep._ascii("day’s – −") == "day's - -"


# ------------------------------------------------------------------------------------------------ the command
def run(tmp_path, *args, env=None, http=None):
    cfg = write(tmp_path / "config.yml", "data:\n  request_timeout_s: 5\n")
    return cli.main(["--config", str(cfg), *[str(a) for a in args]], env={} if env is None else env, http=http)


def test_the_command_prints_the_report(published, tmp_path, capsys):
    book = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    assert run(tmp_path, "desk-report", book, "--data", published.plain) == 0
    out = capsys.readouterr()
    assert out.out.startswith("ACUMEN RISK DESK REPORT") and "9. LIMITS" in out.out and out.err == ""


def test_the_command_can_print_json_and_write_a_file(published, tmp_path, capsys):
    obj = backup(published.model)
    book = write(tmp_path / "book.csv", csv_of(obj))
    assert run(tmp_path, "desk-report", book, "--data", published.plain, "--cash", "500,000", "--json") == 0
    data = json.loads(capsys.readouterr().out, parse_constant=lambda c: pytest.fail(f"{c} in the JSON"))
    assert data["kind"] == "desk-report" and data["portfolio"]["cash"] == 500_000 and data["meta"]["data_from"] == str(published.plain)
    target = tmp_path / "r.txt"
    assert run(tmp_path, "-q", "desk-report", book, "--data", published.plain, "-o", target) == 0
    assert capsys.readouterr().out == "" and target.read_text().startswith("ACUMEN RISK DESK REPORT")


def test_the_command_reads_a_sealed_site_with_the_passphrase_and_only_then(published, tmp_path, capsys):
    book = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    assert run(tmp_path, "desk-report", book, "--data", published.sealed) == 2
    assert "ACUMEN_PASSPHRASE" in capsys.readouterr().err
    assert run(tmp_path, "desk-report", book, "--data", published.sealed, env={"ACUMEN_PASSPHRASE": "wrong passphrase"}) == 2
    assert "does not open" in capsys.readouterr().err
    assert run(tmp_path, "desk-report", book, "--data", published.sealed, env={"ACUMEN_PASSPHRASE": GOOD}) == 0
    assert "ACUMEN RISK DESK REPORT" in capsys.readouterr().out


def test_the_command_reads_the_website(published, tmp_path, capsys):
    book = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    site = Site(published.sealed)
    assert run(tmp_path, "desk-report", book, "--site", "https://me.github.io/acumen/", env={"ACUMEN_PASSPHRASE": GOOD}, http=site) == 0
    assert "ACUMEN RISK DESK REPORT" in capsys.readouterr().out and site.asked[0].endswith("/data/meta.json")

    class Down:
        def get(self, url, **kw):
            raise HttpError("HTTP 503", url=url, status=503)

    assert run(tmp_path, "desk-report", book, "--site", "https://me.github.io/acumen/", http=Down()) == 1  # not the person's mistake: status 1, not 2
    assert "could not fetch" in capsys.readouterr().err


def test_mistakes_in_the_command_are_one_clear_error_with_status_two(published, tmp_path, capsys):
    good = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    bad = write(tmp_path / "bad.csv", "symbol,quantity,cost\nOGDC,abc,10\nHBL,10,x\n")
    unknown = write(tmp_path / "unknown.csv", "symbol,quantity\nNOSUCH,10\n")
    cases = [([bad, "--data", published.plain], "cannot be used:\n  line 2: Quantity for OGDC"), ([good], "say where the risk model is"), ([good, "--data", published.plain, "--cash", "lots"], "--cash must be"),
             ([good, "--data", published.plain, "--cash", "-5"], "--cash must be"), ([tmp_path / "nope.csv", "--data", published.plain], "cannot read"), ([unknown, "--data", published.plain], "none of the holdings"),
             ([good, "--data", published.plain, "--site", "https://a.b/c"], "only one of"), ([good, "--risk", tmp_path / "nope.json"], "does not exist")]
    for argv, words in cases:
        assert run(tmp_path, "desk-report", *argv) == 2
        err = capsys.readouterr().err
        assert err.startswith("error: ") and words in err, (argv, err)


def test_a_model_that_is_not_ready_is_a_failed_run_not_a_mistake(published, tmp_path, capsys):
    folder = tmp_path / "data"
    w = Writer(folder, None)
    w.write_meta({"files": {"risk": w.write("risk", {"version": 1, "ready": False, "generated_at": STAMP, "note": "Only 3 shares are liquid enough for the risk model."})}})
    book = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    assert run(tmp_path, "desk-report", book, "--data", folder) == 1
    assert "Only 3 shares are liquid enough" in capsys.readouterr().err


def test_a_report_that_cannot_be_written_is_a_clear_error(published, tmp_path, capsys):
    book = write(tmp_path / "book.json", json.dumps(backup(published.model)))
    assert run(tmp_path, "desk-report", book, "--data", published.plain, "-o", tmp_path / "no" / "such" / "r.txt") == 2
    err = capsys.readouterr().err
    assert err.startswith("error: cannot write ") and "Traceback" not in err
