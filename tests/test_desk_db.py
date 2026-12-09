"""The SQLite export: what goes into the file, that it agrees with the history store and the published data, and that nothing private leaves in the clear."""

from __future__ import annotations

import contextlib
import json
import re
import shlex
import sqlite3
import types
from pathlib import Path

import pytest
import yaml

from acumen import cli, crypto_box
from acumen.desk import portfolio as P
from acumen.desk import sqlite_export as sx
from acumen.fetch import psx_dps
from acumen.outputs import Writer
from acumen.store import HistoryStore
from tests.fake_world import Worlds
from tests.test_cli import CONFIG, GOOD


def refresh(root, name, env):
    """One refresh against the simulated services into ``root/name``: the store and the published site, plain or sealed."""
    w = Worlds()
    cfg = root / f"{name}.yml"
    cfg.write_text(CONFIG)
    store, site = root / f"{name}-store", root / f"{name}-site"
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(psx_dps, "_resolve", lambda: [])
        code = cli.main(["--config", str(cfg), "-q", "refresh", "--store", str(store), "--out", str(site), "--workers", "1", "--markets", "psx,fx"], env=env, http=w.client(), now=w.now())
    assert code == 0
    return types.SimpleNamespace(cfg=cfg, store=store, site=site, now=w.now())


@pytest.fixture(scope="module")
def plain(tmp_path_factory):
    return refresh(tmp_path_factory.mktemp("plain"), "p", {})


@pytest.fixture(scope="module")
def sealed(plain, tmp_path_factory):
    """The same history store and published data, sealed with the passphrase the way a refresh with ``ACUMEN_PASSPHRASE`` seals them."""
    root = tmp_path_factory.mktemp("sealed")
    source, store = HistoryStore(plain.store), HistoryStore(root / "store", key=crypto_box.store_key(GOOD))
    for market in ("psx", "fx"):
        store.save_bars(market, source.load_bars(market))
    for name in ("psx_fundamentals", "psx_events"):
        if source.load_json(name) is not None:
            store.save_json(name, source.load_json(name))
    w = Writer(root / "site", GOOD)
    w.write_meta({"files": {name: w.write(name, json.loads((plain.site / f"{name}.json").read_text())) for name in ("risk", "instruments")}})
    return types.SimpleNamespace(cfg=plain.cfg, store=root / "store", site=root / "site", now=plain.now)


def desk_db(w, *args, env=None):
    return cli.main(["--config", str(w.cfg), "-q", "desk-db", *[str(a) for a in args]], env={} if env is None else env, http=None, now=w.now)


def rows(path, sql, *params):
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
        return db.execute(sql, params).fetchall()


@pytest.fixture(scope="module")
def built(plain, tmp_path_factory):
    out = tmp_path_factory.mktemp("db") / "desk.sqlite"
    assert desk_db(plain, out, "--store", plain.store, "--data", plain.site) == 0
    return out


# ------------------------------------------------------------------------------------------------ what is in it
def test_the_database_agrees_with_the_store_and_the_published_data(plain, built):
    store = HistoryStore(plain.store)
    bars = {m: store.load_bars(m) for m in ("psx", "fx", "crypto")}
    risk = json.loads((plain.site / "risk.json").read_text())
    instruments = json.loads((plain.site / "instruments.json").read_text())
    assert risk["ready"]
    n = lambda table: rows(built, f"SELECT COUNT(*) FROM {table}")[0][0]  # noqa: E731
    assert n("prices") == sum(len(df) for per in bars.values() for df in per.values())
    ids = {r["id"] for r in instruments["rows"]} | {i for per in bars.values() for i in per}
    assert n("securities") == len(ids)
    assert n("risk") == len(risk["shares"]) == rows(built, "SELECT COUNT(*) FROM securities WHERE in_risk_model = 1")[0][0]
    assert n("factors") == len(risk["factors"]["names"]) and n("factor_returns") == len(risk["factors"]["names"]) * len(risk["series"]["dates"])
    assert n("events") == len(risk["events"]) > 0
    assert n("fundamentals") > 0
    one = next(iter(bars["psx"]))
    day = bars["psx"][one].index[-1]
    assert rows(built, "SELECT close, volume FROM prices WHERE id = ? AND date = ?", one, day.strftime("%Y-%m-%d"))[0] == (pytest.approx(float(bars["psx"][one]["close"].iloc[-1])), pytest.approx(float(bars["psx"][one]["volume"].iloc[-1])))
    assert rows(built, "SELECT date, close FROM latest_prices WHERE id = ?", one) == [(day.strftime("%Y-%m-%d"), pytest.approx(float(bars["psx"][one]["close"].iloc[-1])))]


def test_every_share_in_the_risk_model_has_its_loadings(plain, built):
    risk = json.loads((plain.site / "risk.json").read_text())
    s = risk["shares"][0]
    got = dict(rows(built, "SELECT factor, loading FROM exposures WHERE id = ?", s["id"]))
    assert got["Market"] == pytest.approx(s["b"][0]) and got["USD/PKR"] == pytest.approx(s["b"][1])
    if s["sf"] >= 0 and s["b"][2] is not None:
        assert got[risk["factors"]["names"][s["sf"]]] == pytest.approx(s["b"][2])
    first = rows(built, "SELECT factor, date, return_bp FROM factor_returns WHERE factor = 'Market' ORDER BY date LIMIT 1")[0]
    assert first == ("Market", risk["series"]["dates"][0], pytest.approx(risk["series"]["f"][0][0]))
    vol = rows(built, "SELECT volatility_pct, own_daily_vol_pct, r_squared FROM risk WHERE id = ?", s["id"])[0]
    assert vol == (pytest.approx(s["vol"]), pytest.approx(s["iv"]), pytest.approx(s["r2"]))
    kinds = dict(rows(built, "SELECT name, kind FROM factors"))
    assert kinds["Market"] == "market" and kinds["USD/PKR"] == "currency" and {k for n, k in kinds.items() if n not in ("Market", "USD/PKR")} == {"sector"}


def test_the_file_is_consistent_and_says_what_it_is(built):
    with contextlib.closing(sqlite3.connect(f"file:{built}?mode=ro", uri=True)) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        assert db.execute("PRAGMA user_version").fetchone() == (sx.SCHEMA_VERSION,)
        meta = dict(db.execute("SELECT key, value FROM meta"))
    assert meta["app"] == "acumen" and meta["kind"] == "desk-db" and meta["risk_model"] == "included" and meta["holdings"] == "not included"
    assert "financial statements" in meta["note"] and meta["prices_through"] and sx.is_ours(built)
    assert not {"lots", "cash", "limits", "positions"} & {r[0] for r in rows(built, "SELECT name FROM sqlite_master")}  # nothing of the person's in a file built without holdings


def test_without_published_data_it_holds_prices_and_says_so(plain, tmp_path, capsys):
    out = tmp_path / "prices.sqlite"
    assert cli.main(["--config", str(plain.cfg), "desk-db", str(out), "--store", str(plain.store), "--markets", "psx"], env={}, http=None, now=plain.now) == 0
    assert "prices only" in capsys.readouterr().out
    assert rows(out, "SELECT COUNT(*) FROM prices")[0][0] > 0 and rows(out, "SELECT COUNT(*) FROM risk")[0][0] == 0
    assert rows(out, "SELECT COUNT(*) FROM securities WHERE name IS NOT NULL")[0][0] == 0 and rows(out, "SELECT COUNT(DISTINCT market) FROM securities")[0][0] == 1
    assert dict(rows(out, "SELECT key, value FROM meta"))["risk_model"] == "not available"


# ------------------------------------------------------------------------------------------------ the person's holdings
def test_holdings_limits_and_the_positions_view(plain, built, tmp_path):
    risk = json.loads((plain.site / "risk.json").read_text())
    sym = risk["shares"][0]["sym"]
    px = rows(built, "SELECT close FROM latest_prices WHERE id = ?", risk["shares"][0]["id"])[0][0]
    book = tmp_path / "book.json"
    book.write_text(json.dumps({"app": "acumen", "kind": "desk-data", "cash": 250000, "lots": [
        {"id": "a", "sym": sym, "qty": 1000, "cost": px * 0.5, "date": "2025-01-01"}, {"id": "b", "sym": sym, "qty": 500},  # the second lot has no cost
        {"id": "c", "sym": "NOSUCH", "qty": 7, "cost": 3}],
        "rules": {"limits": {"max_position_pct": 33}, "off": {"max_beta": True}, "blocked": ["abc"]}}))
    out = tmp_path / "mine.sqlite"
    assert desk_db(plain, out, "--store", plain.store, "--data", plain.site, "--holdings", book) == 0
    assert rows(out, "SELECT COUNT(*) FROM lots")[0][0] == 3 and rows(out, "SELECT amount FROM cash") == [(250000.0,)]
    lim = {r[0]: r[1:] for r in rows(out, "SELECT rule, value, switched_off FROM limits")}
    assert lim["max_position_pct"] == (33.0, 0) and lim["max_beta"][1] == 1 and len(lim) == 11
    assert lim["min_positions"][0] == P.resolve_limits(risk["defaults"]["rules"], {})["limits"]["min_positions"]
    assert rows(out, "SELECT symbol FROM blocked") == [("ABC",)]
    pos = {r[0]: r for r in rows(out, "SELECT symbol, quantity, last_price, value, cost_paid, gain FROM positions")}
    assert pos[sym] == (sym, 1500, pytest.approx(px), pytest.approx(1500 * px), pytest.approx(1000 * px * 0.5), pytest.approx(1000 * px * 0.5))  # the lot without a cost is in value, not in gain
    assert pos["NOSUCH"][2:] == (None, None, pytest.approx(21), None)  # not a known share: a quantity and a cost, but no price, no value, no gain
    assert dict(rows(out, "SELECT key, value FROM meta"))["holdings"] == "included"


# ------------------------------------------------------------------------------------------------ files and secrets
def test_it_replaces_its_own_file_but_not_somebody_elses(plain, built, tmp_path, capsys):
    mine = tmp_path / "mine.sqlite"
    mine.write_bytes(built.read_bytes())
    assert desk_db(plain, mine, "--store", plain.store, "--data", plain.site) == 0  # its own earlier file: replaced
    other = tmp_path / "notes.sqlite"
    with contextlib.closing(sqlite3.connect(other)) as db:
        db.execute("CREATE TABLE my_notes (x)")
        db.execute("INSERT INTO my_notes VALUES ('keep me')")
        db.commit()
    text = tmp_path / "notes.txt"
    text.write_text("not a database")
    for victim in (other, text):
        before = victim.read_bytes()
        assert desk_db(plain, victim, "--store", plain.store, "--data", plain.site) == 2
        assert "not a database this command wrote" in capsys.readouterr().err and victim.read_bytes() == before
    assert desk_db(plain, other, "--store", plain.store, "--data", plain.site, "--force") == 0 and sx.is_ours(other)
    assert not list(tmp_path.glob("*.part"))  # no half-written file is left behind


def test_mistakes_are_one_clear_line_with_status_two(plain, tmp_path, capsys):
    out = tmp_path / "x.sqlite"
    blocker = tmp_path / "blocker"
    blocker.write_text("a file where a folder would have to be")
    cases = [([tmp_path, "--store", plain.store], "is a folder"), ([out, "--store", tmp_path / "nostore"], "no history store"),
             ([out, "--store", plain.store, "--cash", "5"], "--cash goes with --holdings"), ([out, "--store", plain.store, "--seal", tmp_path / "s"], "--seal needs a passphrase"),
             ([out, "--store", plain.store, "--holdings", tmp_path / "none.csv"], "cannot read"), ([blocker / "desk.sqlite", "--store", plain.store, "--data", plain.site], "cannot write"), ([out, "--store", plain.store, "--data", tmp_path / "nodata"], "not a folder of Acumen data")]
    for argv, words in cases:
        assert desk_db(plain, *argv) == 2
        err = capsys.readouterr().err
        assert err.startswith("error: ") and words in err, (argv, err)
    assert not out.exists() and not list(tmp_path.glob("*.part"))


def test_a_sealed_site_needs_its_passphrase_for_the_store_and_the_data(sealed, tmp_path, capsys):
    out = tmp_path / "desk.sqlite"
    assert desk_db(sealed, out, "--store", sealed.store, "--data", sealed.site) == 2
    assert "ACUMEN_PASSPHRASE" in capsys.readouterr().err and not out.exists()
    assert desk_db(sealed, out, "--store", sealed.store, "--data", sealed.site, env={"ACUMEN_PASSPHRASE": "a different long passphrase"}) == 2
    assert not out.exists()
    assert desk_db(sealed, out, "--store", sealed.store, "--data", sealed.site, env={"ACUMEN_PASSPHRASE": GOOD}) == 0
    assert rows(out, "SELECT COUNT(*) FROM prices")[0][0] > 0 and rows(out, "SELECT COUNT(*) FROM risk")[0][0] > 0


def test_a_sealed_copy_hides_the_database_and_opens_only_with_the_passphrase(sealed, tmp_path, capsys):
    out, bundle, again = tmp_path / "desk.sqlite", tmp_path / "bundle", tmp_path / "again.sqlite"
    env = {"ACUMEN_PASSPHRASE": GOOD}
    assert desk_db(sealed, out, "--store", sealed.store, "--data", sealed.site, "--seal", bundle, env=env) == 0
    assert sorted(p.name for p in bundle.iterdir()) == ["desk.enc", "meta.json"]
    blob = (bundle / "desk.enc").read_bytes()
    assert b"SQLite format 3" not in blob and b"securities" not in blob and out.read_bytes()[:15] == b"SQLite format 3"
    assert json.loads((bundle / "meta.json").read_text())["kind"] == "desk-db-sealed"
    assert cli.main(["--config", str(sealed.cfg), "desk-db", str(again), "--unseal", str(bundle)], env=env, http=None, now=sealed.now) == 0
    assert again.read_bytes() == out.read_bytes()
    nothing = tmp_path / "no.sqlite"
    for e, words in (({}, "ACUMEN_PASSPHRASE"), ({"ACUMEN_PASSPHRASE": "not the passphrase"}, "does not open")):
        assert cli.main(["--config", str(sealed.cfg), "desk-db", str(nothing), "--unseal", str(bundle)], env=e, http=None, now=sealed.now) == 2
        assert words in capsys.readouterr().err
    blocker = tmp_path / "blocker"
    blocker.write_text("a file where a folder would have to be")
    assert desk_db(sealed, out, "--store", sealed.store, "--data", sealed.site, "--seal", blocker / "bundle", env=env) == 2
    err = capsys.readouterr().err
    assert err.rstrip().splitlines()[-1].startswith("error: cannot write the encrypted copy") and "Traceback" not in err
    assert cli.main(["--config", str(sealed.cfg), "desk-db", str(blocker / "again.sqlite"), "--unseal", str(bundle)], env=env, http=None, now=sealed.now) == 2
    assert capsys.readouterr().err.startswith("error: cannot write ")
    assert cli.main(["--config", str(sealed.cfg), "desk-db", str(nothing), "--unseal", str(tmp_path)], env=env, http=None, now=sealed.now) == 2
    assert "not a sealed database folder" in capsys.readouterr().err and not nothing.exists()


# ------------------------------------------------------------------------------------------------ the workflow
WORKFLOW = Path(__file__).parent.parent / ".github" / "workflows" / "desk-db.yml"


def workflow_runs():
    wf = yaml.safe_load(WORKFLOW.read_text())
    steps = wf["jobs"]["database"]["steps"]
    return wf, steps, [s["run"] for s in steps if "run" in s]


def test_the_workflow_is_started_by_hand_reads_only_and_never_sees_holdings():
    wf, steps, runs = workflow_runs()
    assert set(wf.get("on", wf.get(True))) == {"workflow_dispatch"}  # no schedule and no push: it never runs unasked
    assert wf["permissions"] == {"contents": "read"}
    text = WORKFLOW.read_text().replace("\n#", "\n")  # the comments may name the option; the commands may not use it
    code = "\n".join(runs)
    assert "--holdings" not in code and "desk-data" not in code and "inputs" not in code
    assert "--holdings" in text  # ...and the header says where holdings are added instead


def test_every_command_in_the_workflow_is_one_the_program_understands():
    _, _, runs = workflow_runs()
    commands = [shlex.split(m) for r in runs for m in re.findall(r"python -m acumen (.+)", r)]
    assert [c[0] for c in commands] == ["build", "desk-db", "desk-db"]
    parser = cli.build_parser()
    for argv in commands:
        parser.parse_args(argv)  # an option that does not exist would exit here


def test_what_is_uploaded_is_sealed_whenever_there_is_a_passphrase():
    _, steps, runs = workflow_runs()
    write = next(r for r in runs if "desk-db" in r)
    sealed, plain_branch = write.split("else", 1)
    assert 'if [ -n "$ACUMEN_PASSPHRASE" ]' in sealed and "--seal download" in sealed and "rm desk.sqlite" in sealed
    assert "download/desk.sqlite" in plain_branch and "::warning" in plain_branch and "--seal" not in plain_branch
    assert [s["with"]["path"] for s in steps if s.get("uses", "").startswith("actions/upload-artifact")] == ["download"]
    assert next(s for s in steps if s.get("uses", "").startswith("actions/upload-artifact"))["with"]["retention-days"] <= 7
