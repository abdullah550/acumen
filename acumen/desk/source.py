"""Read the data files Acumen publishes (``risk.json``, ``instruments.json``, ...) from a folder or from the website, plain or sealed.

A sealed site (``ACUMEN_PASSPHRASE`` was set when it was built) lists its encryption in ``meta.json`` and writes every file as ``NAME.enc``. The
passphrase is read from the environment by the caller and never stored or printed here.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

from .. import crypto_box
from ..fetch.http import Client, FetchError


class SourceError(Exception):
    """The data could not be read. ``str(error)`` says why, in words fit for the person running the command.

    ``fixable`` is true when the person can put it right (wrong folder, missing or wrong passphrase) and false when the cause lies outside (the site did not answer).
    """

    def __init__(self, message: str, *, fixable: bool = True):
        super().__init__(message)
        self.fixable = fixable


class DataSource:
    """The folder of published data files, at a path or at a web address (the site's ``data`` folder)."""

    def __init__(self, where: str, *, passphrase: str | None = None, http: Client | None = None):
        self.where = where
        self.web = where.lower().startswith(("http://", "https://"))
        if self.web:
            base = where.rstrip("/")
            self.base = base if base.rsplit("/", 1)[-1] == "data" else base + "/data"
        else:
            self.base = where
        self.passphrase = passphrase or None
        self.http = http
        self._meta: dict[str, Any] | None = None
        self._key: bytes | None = None

    # ------------------------------------------------------------------ bytes
    def _get(self, name: str) -> bytes | None:
        """The file's bytes, or ``None`` when it is not there."""
        if self.web:
            client = self.http or Client("AcumenPersonalAnalytics/1.0")
            try:
                return client.get(f"{self.base}/{name}").content
            except FetchError as exc:
                if getattr(exc, "status", None) == 404:
                    return None
                raise SourceError(f"could not fetch {self.base}/{name}: {exc}", fixable=False) from exc
        path = Path(self.base) / name
        if not path.is_file():
            return None
        try:
            return path.read_bytes()
        except OSError as exc:
            raise SourceError(f"could not read {path}: {exc.strerror or exc}") from exc

    # ------------------------------------------------------------------ meta and key
    @property
    def meta(self) -> dict[str, Any]:
        if self._meta is None:
            raw = self._get("meta.json")
            if raw is None:
                raise SourceError(f"no meta.json at {self.base}: this is not a folder of Acumen data (expected the site's data folder)")
            try:
                self._meta = json.loads(raw.decode("utf-8-sig"))
            except ValueError as exc:
                raise SourceError(f"{self.base}/meta.json is not valid JSON") from exc
        return self._meta

    @property
    def sealed(self) -> bool:
        return self.meta.get("ext") == "enc" and bool(self.meta.get("enc"))

    def _unlock(self) -> bytes:
        if self._key is None:
            if not self.passphrase:
                raise SourceError("the data is encrypted: set the ACUMEN_PASSPHRASE environment variable to the passphrase you chose for it")
            key = crypto_box.key_from_meta(self.meta["enc"], self.passphrase)
            if key is None:
                raise SourceError("the passphrase does not open this data (it must be the one used when the site was built)")
            self._key = key
        return self._key

    # ------------------------------------------------------------------ files
    def read(self, name: str, *, required: bool = True) -> Any:
        """The decoded JSON of a published file (``"risk"`` for ``risk.json`` or ``risk.enc``)."""
        sealed = self.sealed
        raw = self._get(f"{name}.{'enc' if sealed else 'json'}")
        if raw is None:
            if required:
                raise SourceError(f"{name}.{'enc' if sealed else 'json'} is not in {self.base}")
            return None
        try:
            text = crypto_box.decrypt_bytes(self._unlock(), raw, compressed=True) if sealed else raw
            return json.loads(text.decode("utf-8-sig"))
        except SourceError:
            raise
        except Exception as exc:  # wrong key for this file, damaged download, not JSON
            raise SourceError(f"{name} could not be read from {self.base}: {exc}") from exc


def open_source(*, data: str | None = None, site: str | None = None, risk_file: str | None = None, passphrase: str | None = None,
                http: Client | None = None, default_dir: str | None = None) -> tuple[Callable[..., Any], str]:
    """``(read, description)`` for whichever of the three places the person named (or the default folder, when it holds data).

    ``read(name, required)`` returns the decoded file. ``--risk FILE`` is one plain ``risk.json`` and offers nothing else.
    """
    named = [x for x in (data, site, risk_file) if x]
    if len(named) > 1:
        raise SourceError("name only one of --data, --site and --risk")
    if risk_file:
        path = Path(risk_file)
        if not path.is_file():
            raise SourceError(f"{path} does not exist")
        try:
            obj = json.loads(path.read_text(encoding="utf-8-sig"))
        except ValueError as exc:
            raise SourceError(f"{path} is not valid JSON (an encrypted risk.enc cannot be read alone: use --data or --site)") from exc
        return (lambda name, required=True: obj if name == "risk" else None), str(path)
    where = data or site
    if not where and default_dir and (Path(default_dir) / "meta.json").is_file():
        where = default_dir
    if not where:
        raise SourceError("say where the risk model is: --site https://YOUR-NAME.github.io/acumen/, --data DIR (the site's data folder) or --risk FILE (a risk.json)")
    src = DataSource(where, passphrase=passphrase, http=http)
    return (lambda name, required=True: src.read(name, required=required)), src.base
