"""The Risk Desk: a risk model of Pakistani shares and the numbers the app needs to stress-test, limit-check and watch a portfolio.

The portfolio itself never reaches this code: holdings live in the person's browser. The pipeline publishes what does not depend on
them (loadings, factor covariance, scenario responses, market-wide alert signals) and the app combines it with the holdings.
"""

from .assemble import build, summary  # noqa: F401
