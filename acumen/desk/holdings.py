"""Read a holdings file: the Risk Desk's own backup (Holdings > Back up, in the app) or a spreadsheet export (CSV, or rows pasted into a text file).

The rules are those of ``web/src/lib/desk/book.js``: what counts as a symbol, a quantity, a cost, a date; so a file the app accepts is read the same way here.
One difference, on purpose: the app skips the rows it cannot read and says so; here a file with an unreadable row is refused, with every problem listed
by line, because a holding silently left out would make every number in the report wrong.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

SYM_RX = re.compile(r"[A-Z0-9]{1,12}")
HEADER_RX = re.compile(r"(symbol|ticker|scrip|script|stock|share|company|name|code|instrument)", re.I)
DEFAULT_PARTICIPATION = 20.0
DEFAULT_HORIZON = 21.0


class HoldingsError(ValueError):
    """The file cannot be used. ``problems`` lists every reason, one line each."""

    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


@dataclass
class Holdings:
    lots: list[dict[str, Any]]
    cash: float = 0.0
    rules: dict[str, Any] = field(default_factory=lambda: {"limits": {}, "off": {}, "blocked": []})  # the person's own limits, on top of the configured ones
    settings: dict[str, Any] = field(default_factory=dict)  # participation (percent of a day's trading) and horizon (trading days of the stress-test band)
    source: str = ""


# ---------------------------------------------------------------------------------------------- one value at a time
def clean_sym(s: Any) -> str:
    """``" psx:ogdc "`` to ``"OGDC"``."""
    text = str(s or "").strip().upper()
    return text[4:] if text.startswith("PSX:") else text


def clean_date(s: Any) -> str | None:
    """``2025-03-12``, ``12/03/2025`` or ``12-03-2025`` (day first, as in Pakistan) to ``2025-03-12``; ``None`` when it is not a date."""
    text = str(s or "").strip()
    if not text:
        return None
    m = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    if m:
        y, mo, d = int(m[1]), int(m[2]), int(m[3])
    else:
        m = re.fullmatch(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})", text)
        if not m:
            return None
        d, mo, y = int(m[1]), int(m[2]), int(m[3])
    try:
        if y < 100:
            return None
        dt.date(y, mo, d)
    except ValueError:
        return None
    return f"{y}-{mo:02d}-{d:02d}"


def _num(x: Any) -> float:
    """A number as a person writes one: thousands commas allowed; blank or unreadable is NaN."""
    if x is None or isinstance(x, bool):
        return math.nan
    if isinstance(x, (int, float)):
        return float(x)
    text = str(x).replace(",", "").strip()
    if not text:
        return math.nan
    try:
        v = float(text)
    except ValueError:
        return math.nan
    return v if math.isfinite(v) else math.nan


def normalise_lot(lot: Mapping[str, Any], lot_id: str) -> dict[str, Any]:
    """A lot from loose input, or a ``ValueError`` saying what is wrong with it."""
    sym = clean_sym(lot.get("sym"))
    if not SYM_RX.fullmatch(sym):
        raise ValueError(f'"{lot.get("sym")}" is not a share symbol')
    q = _num(lot.get("qty"))
    qty = math.floor(q) if math.isfinite(q) else 0
    if not qty > 0:
        raise ValueError(f"Quantity for {sym} must be a whole number above zero")
    raw_cost = lot.get("cost")
    cost = None if raw_cost is None or raw_cost == "" else _num(raw_cost)
    if cost is not None and not cost >= 0:
        raise ValueError(f"Cost for {sym} must be a number")
    date = clean_date(lot.get("date")) if lot.get("date") else None
    if lot.get("date") and not date:
        raise ValueError(f"Date for {sym} should look like 2025-03-12 or 12/03/2025")
    raw_stop = lot.get("stop")
    stop = None if raw_stop is None or raw_stop == "" else _num(raw_stop)
    return {"id": str(lot.get("id") or lot_id), "sym": sym, "qty": qty, "cost": cost, "date": date,
            "stop": stop if stop is not None and math.isfinite(stop) and stop > 0 else None, "note": str(lot["note"])[:80] if lot.get("note") else ""}


# ---------------------------------------------------------------------------------------------- rows of text
def _delimiter(line: str) -> str | None:
    """Tabs, semicolons, commas right after the symbol, otherwise spaces (so ``OGDC 500 1,050.25`` keeps its thousands comma)."""
    if "\t" in line:
        return "\t"
    if ";" in line:
        return ";"
    return "," if re.match(r"[^\s,]+\s*,", line) else None


def _split_row(line: str, delim: str | None) -> list[str]:
    """Split at the delimiter but not inside double quotes, so a cost exported as ``"1,050.25"`` stays one field."""
    if not delim:
        return [re.sub(r'^"|"$', "", x) for x in re.split(r"\s+", line)]
    out: list[str] = []
    cur, quoted, i = "", False, 0
    while i < len(line):
        c = line[i]
        if c == '"':
            if quoted and line[i + 1:i + 2] == '"':
                cur += '"'
                i += 1
            else:
                quoted = not quoted
        elif c == delim and not quoted:
            out.append(cur)
            cur = ""
        else:
            cur += c
        i += 1
    out.append(cur)
    return out


def parse_text(text: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Rows from a broker statement or a spreadsheet: symbol, quantity, average cost, optional date and note. Returns ``(lots, errors)``."""
    lots: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    first = True
    for i, raw in enumerate(re.split(r"\r?\n", str(text or ""))):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        f = [x.strip() for x in _split_row(line, _delimiter(line))]
        if first:  # a header row names its columns and has no number among them
            first = False
            if len(f) > 1 and not math.isfinite(_num(f[1])) and (HEADER_RX.match(f[0]) or not any(math.isfinite(_num(x)) for x in f[1:])):
                continue
        at = lambda k: f[k] if len(f) > k else None  # noqa: E731
        try:
            lots.append(normalise_lot({"sym": f[0], "qty": at(1), "cost": at(2), "date": at(3), "note": " ".join(f[4:])}, f"row{i + 1}"))
        except ValueError as exc:
            errors.append({"line": i + 1, "text": line[:60], "why": str(exc)})
    return lots, errors


# ---------------------------------------------------------------------------------------------- files
def _positive(x: Any, default: float) -> float:
    v = _num(x)
    return v if v > 0 else default


def from_backup(obj: Any, source: str = "") -> Holdings:
    """The app's backup: ``{"app": "acumen", "kind": "desk-data", "lots": [...], "cash": ..., "rules": {...}, "settings": {...}}``."""
    if not isinstance(obj, dict) or obj.get("app") != "acumen" or obj.get("kind") != "desk-data":
        raise HoldingsError([f"{source or 'the file'} is not an Acumen Risk Desk backup (it should say \"app\": \"acumen\" and \"kind\": \"desk-data\")"])
    lots: list[dict[str, Any]] = []
    problems: list[str] = []
    for i, lot in enumerate(obj.get("lots") or []):
        try:
            lots.append(normalise_lot(lot if isinstance(lot, dict) else {}, f"lot{i + 1}"))
        except ValueError as exc:
            problems.append(f"lot {i + 1}: {exc}")
    if problems:
        raise HoldingsError(problems)
    own = obj.get("rules") if isinstance(obj.get("rules"), dict) else {}
    st = obj.get("settings") if isinstance(obj.get("settings"), dict) else {}
    cash = _num(obj.get("cash"))
    return Holdings(lots=lots, cash=cash if cash > 0 else 0.0, source=source,
                    rules={"limits": dict(own.get("limits") or {}), "off": dict(own.get("off") or {}), "blocked": list(own.get("blocked") or [])},
                    settings={"participation": _positive(st.get("participation"), DEFAULT_PARTICIPATION), "horizon": _positive(st.get("horizon"), DEFAULT_HORIZON)})


def from_text(text: str, source: str = "") -> Holdings:
    lots, errors = parse_text(text)
    if errors:
        raise HoldingsError([f"line {e['line']}: {e['why']}  ({e['text']})" for e in errors])
    return Holdings(lots=lots, source=source, settings={"participation": DEFAULT_PARTICIPATION, "horizon": DEFAULT_HORIZON})


def load(path: str | Path) -> Holdings:
    """A holdings file of either kind (the kind is recognised by its content, not its name). Raises :class:`HoldingsError`."""
    p = Path(path)
    try:
        text = p.read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise HoldingsError([f"cannot read {p}: {exc.strerror or exc}"]) from exc
    except UnicodeDecodeError as exc:
        raise HoldingsError([f"{p} is not a text file (UTF-8 expected)"]) from exc
    if text.lstrip().startswith("{"):
        try:
            obj = json.loads(text)
        except ValueError as exc:
            raise HoldingsError([f"{p} is not valid JSON: {exc}"]) from exc
        h = from_backup(obj, p.name)
    else:
        h = from_text(text, p.name)
    if not h.lots:
        raise HoldingsError([f"{p.name} holds no positions"])
    return h
