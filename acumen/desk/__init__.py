"""The Risk Desk: a risk model of Pakistani shares and the numbers the app needs to stress-test, limit-check and watch a portfolio.

The pipeline (``assemble``, ``model``, ``scenarios``, ``signals``, ``events``) publishes what does not depend on anyone's holdings: loadings, factor
covariance, scenario responses and market-wide alert signals. The website combines that with the holdings, which live in the person's browser and
are never sent anywhere.

The same calculations exist in Python for use on the person's own computer, where the holdings are a file they keep: ``portfolio`` (the website's
arithmetic, held to it by a golden-file test), ``holdings`` (reading that file), ``report`` (``python -m acumen desk-report``), ``source`` (reading
the published data, plain or sealed) and ``sqlite_export`` (``python -m acumen desk-db``). None of them runs in the public pipeline, and none of
them is given anyone's holdings there.
"""

from .assemble import build, summary  # noqa: F401
