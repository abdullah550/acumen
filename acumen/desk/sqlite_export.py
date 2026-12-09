"""The market data in one SQLite file, for your own queries: prices, securities, key figures, risk exposures, factor returns and company events.

With a holdings file (read on your own machine and never uploaded anywhere) the file also holds your lots, cash and limits, and a ``positions`` view
that values them at the latest price.

Every date is ISO text (``2026-11-27``). Returns, volatilities and weights are percent unless the column name says otherwise; ``return_bp`` is
basis points (hundredths of a percent) per day. Foreign keys are declared, so ``PRAGMA foreign_keys = ON`` makes SQLite check your own inserts.

What it does not hold: full financial statements. The free feeds Acumen reads publish key figures per share (earnings per share, P/E, P/B, return
on equity, dividend yield, book value, payout, growth, margin) and company announcements (which list the results notices), not income
statements or balance sheets, so ``fundamentals`` and ``events`` are as close as the data goes.
"""

from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator, Mapping

from .. import crypto_box
from ..model import MARKETS
from ..store import HistoryStore
from . import portfolio as P
from .holdings import Holdings

SCHEMA_VERSION = 1
APP = "acumen"
KIND = "desk-db"
SEALED_KIND = "desk-db-sealed"
SEALED_FILE = "desk.enc"

DDL = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;

CREATE TABLE securities (
    id TEXT PRIMARY KEY, market TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT, sector TEXT, kind TEXT, tradable INTEGER,
    in_risk_model INTEGER NOT NULL DEFAULT 0, last_price REAL, last_date TEXT, avg_daily_value REAL
) WITHOUT ROWID;
CREATE INDEX securities_symbol ON securities (market, symbol);

CREATE TABLE prices (
    id TEXT NOT NULL REFERENCES securities (id), date TEXT NOT NULL, open REAL, high REAL, low REAL, close REAL, volume REAL,
    approx_high_low INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, date)
) WITHOUT ROWID;

CREATE TABLE fundamentals (
    id TEXT PRIMARY KEY REFERENCES securities (id), symbol TEXT NOT NULL, pe REAL, pb REAL, eps REAL, dividend_yield_pct REAL, roe_pct REAL,
    book_value_per_share REAL, market_cap REAL, shares_outstanding REAL, free_float_pct REAL, payout_pct REAL, eps_growth_pct REAL,
    net_margin_pct REAL, asof TEXT
) WITHOUT ROWID;

CREATE TABLE factors (name TEXT PRIMARY KEY, kind TEXT NOT NULL, position INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE factor_returns (factor TEXT NOT NULL REFERENCES factors (name), date TEXT NOT NULL, return_bp REAL NOT NULL, PRIMARY KEY (factor, date)) WITHOUT ROWID;
CREATE TABLE exposures (id TEXT NOT NULL REFERENCES securities (id), factor TEXT NOT NULL REFERENCES factors (name), loading REAL NOT NULL, PRIMARY KEY (id, factor)) WITHOUT ROWID;
CREATE TABLE risk (
    id TEXT PRIMARY KEY REFERENCES securities (id), volatility_pct REAL, own_daily_vol_pct REAL, r_squared REAL, observations INTEGER,
    benchmark_weight_pct REAL, market_sensitivity REAL, rupee_sensitivity REAL, rate_multiple REAL, rate_sector_pp REAL
) WITHOUT ROWID;

CREATE TABLE events (symbol TEXT NOT NULL, kind TEXT NOT NULL, date TEXT, title TEXT, ex_date TEXT, closure_end TEXT, percent REAL, since_pct REAL, document TEXT, detail TEXT);
CREATE INDEX events_symbol ON events (symbol, date);

CREATE VIEW latest_prices AS
    SELECT p.id, p.date, p.close FROM prices p JOIN (SELECT id, MAX(date) AS date FROM prices GROUP BY id) m ON m.id = p.id AND m.date = p.date;
"""

HOLDINGS_DDL = """
CREATE TABLE lots (lot TEXT PRIMARY KEY, symbol TEXT NOT NULL, quantity INTEGER NOT NULL, cost REAL, bought_on TEXT, stop REAL, note TEXT) WITHOUT ROWID;
CREATE TABLE cash (amount REAL NOT NULL);
CREATE TABLE limits (rule TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL, unit TEXT, value REAL, switched_off INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE blocked (symbol TEXT PRIMARY KEY) WITHOUT ROWID;

-- One row per share. Gain counts only the lots that have a cost; a lot without one is in quantity and value but not in gain.
CREATE VIEW positions AS
    SELECT l.symbol, s.id, s.name, s.sector, SUM(l.quantity) AS quantity, lp.close AS last_price, lp.date AS price_date,
           SUM(l.quantity) * lp.close AS value,
           SUM(CASE WHEN l.cost IS NOT NULL THEN l.quantity * l.cost END) AS cost_paid,
           SUM(CASE WHEN l.cost IS NOT NULL THEN l.quantity * (lp.close - l.cost) END) AS gain
    FROM lots l
    LEFT JOIN securities s ON s.market = 'psx' AND s.symbol = l.symbol
    LEFT JOIN latest_prices lp ON lp.id = s.id
    GROUP BY l.symbol;
"""

FUNDAMENTAL_COLUMNS = (("pe", "pe"), ("pb", "pb"), ("eps", "eps"), ("dy", "dividend_yield_pct"), ("roe", "roe_pct"), ("bvps", "book_value_per_share"), ("mcap", "market_cap"),
                       ("shares", "shares_outstanding"), ("free_float_pct", "free_float_pct"), ("payout_pct", "payout_pct"), ("eps_growth_pct", "eps_growth_pct"),
                       ("net_margin_pct", "net_margin_pct"))


class ExportError(Exception):
    """The database cannot be written (or opened). ``str(error)`` says why. ``fixable`` is true when the person can put it right."""

    def __init__(self, message: str, *, fixable: bool = True):
        super().__init__(message)
        self.fixable = fixable


def _num(x: Any) -> float | None:
    """A float for SQLite, or ``None`` (SQL NULL) for anything missing, not a number, or not finite."""
    if isinstance(x, bool) or x is None:
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def _text(x: Any) -> str | None:
    return None if x is None or x == "" else str(x)


def _price_rows(iid: str, df: Any) -> Iterator[tuple[Any, ...]]:
    for date, o, h, lo, c, v, approx in zip(df.index.strftime("%Y-%m-%d"), df["open"], df["high"], df["low"], df["close"], df["volume"], df["approx_hl"] if "approx_hl" in df else [False] * len(df)):
        yield iid, date, _num(o), _num(h), _num(lo), _num(c), _num(v), 1 if approx else 0


def _insert(db: sqlite3.Connection, sql: str, rows: Iterable[tuple[Any, ...]]) -> int:
    before = db.total_changes
    db.executemany(sql, rows)
    return db.total_changes - before


def is_ours(path: str | os.PathLike[str]) -> bool:
    """True when the file is an SQLite database this module wrote (so it may be replaced without asking)."""
    try:
        with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
            return db.execute("SELECT value FROM meta WHERE key = 'app'").fetchone() == (APP,)
    except sqlite3.Error:
        return False


def build(out: str | os.PathLike[str], *, store: HistoryStore, read: Callable[..., Any] | None = None, holdings: Holdings | None = None, now_iso: str,
          markets: Iterable[str] = MARKETS) -> dict[str, int]:
    """Write the database to ``out`` (replacing it) and return how many rows each table got.

    ``read(name, required)`` gives the published data files (``risk``, ``instruments``); without it the file holds prices only, with ids as names.
    The file is written beside ``out`` and moved into place when complete, so a failed run leaves the old file alone.
    """
    target = Path(out)
    tmp: Path | None = None
    try:
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(prefix=target.name + ".", suffix=".part", dir=target.parent)
            os.close(fd)
            tmp = Path(tmp_name)
        except OSError as exc:  # no such drive, a file where the folder should be, no permission
            raise ExportError(f"cannot write {target}: {exc.strerror or exc}") from exc
        try:
            with contextlib.closing(sqlite3.connect(tmp)) as db:
                counts = _fill(db, store, read, holdings, now_iso, tuple(markets))
                db.commit()
                db.execute("PRAGMA optimize")
        except sqlite3.OperationalError as exc:  # the disk is full, or the file cannot be opened
            raise ExportError(f"cannot write {target}: {exc}") from exc
        try:
            os.replace(tmp, target)
        except OSError as exc:
            raise ExportError(f"cannot write {target}: {exc.strerror or exc}") from exc
    except BaseException:  # whatever went wrong, no half-written file stays behind
        if tmp is not None:
            tmp.unlink(missing_ok=True)
        raise
    return counts


def _fill(db: sqlite3.Connection, store: HistoryStore, read: Callable[..., Any] | None, holdings: Holdings | None, now_iso: str, markets: tuple[str, ...]) -> dict[str, int]:
    db.execute("PRAGMA journal_mode = OFF")
    db.execute("PRAGMA synchronous = OFF")
    db.executescript(DDL)
    counts: dict[str, int] = {}
    risk = read("risk", False) if read else None
    risk = risk if isinstance(risk, dict) and risk.get("ready") else None
    instruments = (read("instruments", False) if read else None) or {}

    # ---- securities: the published rows first, then any series the store has that they do not list (an index, say)
    bars = {m: store.load_bars(m) for m in markets}
    seen: set[str] = set()
    sec_rows = []
    for r in instruments.get("rows") or []:
        iid = _text(r.get("id"))
        if iid and iid not in seen and (r.get("m") in markets or not r.get("m")):
            seen.add(iid)
            sec_rows.append((iid, str(r.get("m") or iid.split(":", 1)[0].lower()), str(r.get("sym") or iid.split(":", 1)[-1]), _text(r.get("name")), _text(r.get("sec")), _text(r.get("kind")),
                             None if r.get("tradable") is None else int(bool(r.get("tradable"))), 0, _num(r.get("px")), _text(r.get("asof")), _num(r.get("adv"))))
    for m, per_id in bars.items():
        for iid in per_id:
            if iid not in seen:
                seen.add(iid)
                sec_rows.append((iid, m, iid.split(":", 1)[-1], None, None, None, None, 0, None, None, None))
    counts["securities"] = _insert(db, "INSERT INTO securities VALUES (?,?,?,?,?,?,?,?,?,?,?)", sec_rows)

    # ---- prices
    n = 0
    for per_id in bars.values():
        for iid in sorted(per_id):
            n += _insert(db, "INSERT INTO prices VALUES (?,?,?,?,?,?,?,?)", _price_rows(iid, per_id[iid]))
    counts["prices"] = n

    # ---- key figures per share
    saved = store.load_json("psx_fundamentals", {}) or {}
    asof = _text(saved.get("saved_at"))
    fund_rows = []
    for sym, f in sorted((saved.get("rows") or {}).items()):
        iid = f"PSX:{sym}"
        if iid in seen and isinstance(f, dict):
            fund_rows.append((iid, sym, *[_num(f.get(src)) for src, _ in FUNDAMENTAL_COLUMNS], asof[:10] if asof else None))
    counts["fundamentals"] = _insert(db, f"INSERT INTO fundamentals VALUES ({','.join('?' * (3 + len(FUNDAMENTAL_COLUMNS)))})", fund_rows)

    # ---- the risk model
    counts.update(factors=0, factor_returns=0, exposures=0, risk=0, events=0)
    if risk:
        names = list(risk["factors"]["names"])
        counts["factors"] = _insert(db, "INSERT INTO factors VALUES (?,?,?)", [(nm, "market" if i == 0 else "currency" if i == 1 else "sector", i) for i, nm in enumerate(names)])
        ser = risk.get("series") or {}
        dates = ser.get("dates") or []
        counts["factor_returns"] = _insert(db, "INSERT INTO factor_returns VALUES (?,?,?)", ((names[k], d, _num(col[t]) or 0.0) for k, col in enumerate(ser.get("f") or []) for t, d in enumerate(dates)))
        exp_rows, risk_rows, known = [], [], []
        for s in risk["shares"]:
            if s["id"] not in seen:
                continue
            known.append((s["id"],))
            b = list(s.get("b") or []) + [None, None, None]
            for k in (0, 1):
                if _num(b[k]) is not None:
                    exp_rows.append((s["id"], names[k], _num(b[k])))
            sf = s.get("sf")
            if isinstance(sf, int) and 0 <= sf < len(names) and _num(b[2]) is not None:
                exp_rows.append((s["id"], names[sf], _num(b[2])))
            risk_rows.append((s["id"], _num(s.get("vol")), _num(s.get("iv")), _num(s.get("r2")), s.get("obs"), _num(s.get("bw")), _num(s.get("sm")), _num(s.get("sx")), _num(s.get("rv")), _num(s.get("rs"))))
        counts["exposures"] = _insert(db, "INSERT INTO exposures VALUES (?,?,?)", exp_rows)
        counts["risk"] = _insert(db, "INSERT INTO risk VALUES (?,?,?,?,?,?,?,?,?,?)", risk_rows)
        db.executemany("UPDATE securities SET in_risk_model = 1 WHERE id = ?", known)
        ev_rows = []
        for e in risk.get("events") or []:
            keep = {k: v for k, v in e.items() if k not in ("sym", "kind", "date", "title", "on", "end", "pct", "since", "doc")}
            ev_rows.append((str(e.get("sym")), str(e.get("kind")), _text(e.get("date")), _text(e.get("title")), _text(e.get("on")), _text(e.get("end")), _num(e.get("pct")),
                            _num(e.get("since")), _text(e.get("doc")), json.dumps(keep, sort_keys=True) if keep else None))
        counts["events"] = _insert(db, "INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?)", ev_rows)

    # ---- your holdings (only when a file was given)
    if holdings is not None:
        db.executescript(HOLDINGS_DDL)
        counts["lots"] = _insert(db, "INSERT INTO lots VALUES (?,?,?,?,?,?,?)", [(l["id"], l["sym"], int(l["qty"]), _num(l["cost"]), l["date"], _num(l["stop"]), l["note"] or None) for l in holdings.lots])
        db.execute("INSERT INTO cash VALUES (?)", (float(holdings.cash),))
        rules = P.resolve_limits(((risk or {}).get("defaults") or {}).get("rules"), holdings.rules)
        counts["limits"] = _insert(db, "INSERT INTO limits VALUES (?,?,?,?,?,?)", [(r["id"], r["label"], r["kind"], r["unit"].strip() or None, _num(rules["limits"].get(r["id"])), int(bool(rules["off"].get(r["id"])))) for r in P.RULES])
        counts["blocked"] = _insert(db, "INSERT INTO blocked VALUES (?)", [(s,) for s in sorted(set(rules["blocked"]))])

    last = db.execute("SELECT MAX(date) FROM prices").fetchone()[0]
    meta = {"app": APP, "kind": KIND, "schema_version": str(SCHEMA_VERSION), "built_at": now_iso, "prices_through": last, "risk_model_asof": (risk or {}).get("asof"),
            "risk_model": "included" if risk else "not available", "fundamentals_saved_at": asof,
            "holdings": "included" if holdings is not None else "not included", "markets": ",".join(markets),
            "note": "Key figures per share (EPS, P/E, P/B, ROE...) and company announcements are the nearest the free data feeds come to financial statements."}
    db.executemany("INSERT INTO meta VALUES (?,?)", [(k, v) for k, v in meta.items() if v is not None])
    db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    return counts


# ---------------------------------------------------------------------------------------------- sealing
def seal(db_path: str | os.PathLike[str], out_dir: str | os.PathLike[str], passphrase: str) -> Path:
    """The database encrypted with the passphrase (the way the site's data files are), as ``desk.enc`` plus a ``meta.json`` holding the salt. The plain file is not touched."""
    enc_meta, key = crypto_box.make_enc_meta(passphrase)
    out = Path(out_dir)
    try:
        out.mkdir(parents=True, exist_ok=True)
        (out / SEALED_FILE).write_bytes(crypto_box.encrypt_bytes(key, Path(db_path).read_bytes(), compress=True))
        (out / "meta.json").write_text(json.dumps({"app": APP, "kind": SEALED_KIND, "version": 1, "enc": enc_meta}, indent=2) + "\n", encoding="utf-8")
    except OSError as exc:
        raise ExportError(f"cannot write the encrypted copy to {out}: {exc.strerror or exc}") from exc
    return out


def unseal(sealed_dir: str | os.PathLike[str], passphrase: str | None, out: str | os.PathLike[str]) -> Path:
    """Decrypt a bundle written by :func:`seal` into the database file ``out``."""
    folder = Path(sealed_dir)
    try:
        meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
        blob = (folder / SEALED_FILE).read_bytes()
    except (OSError, ValueError) as exc:
        raise ExportError(f"{folder} is not a sealed database folder (it should hold meta.json and {SEALED_FILE})") from exc
    if not isinstance(meta, Mapping) or meta.get("kind") != SEALED_KIND or not meta.get("enc"):
        raise ExportError(f"{folder}/meta.json does not describe a sealed database")
    if not passphrase:
        raise ExportError("the database is encrypted: set the ACUMEN_PASSPHRASE environment variable to the passphrase you chose for it")
    key = crypto_box.key_from_meta(meta["enc"], passphrase)
    if key is None:
        raise ExportError("the passphrase does not open this database")
    try:
        raw = crypto_box.decrypt_bytes(key, blob, compressed=True)
    except Exception as exc:  # a damaged download
        raise ExportError(f"{folder}/{SEALED_FILE} could not be decrypted: {exc}", fixable=False) from exc
    target = Path(out)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
    except OSError as exc:
        raise ExportError(f"cannot write {target}: {exc.strerror or exc}") from exc
    return target
