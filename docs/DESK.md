# Risk Desk

The Risk Desk is Acumen's version of what a professional portfolio-risk platform does, scaled to one person holding Pakistan Stock Exchange (PSX) shares. It is modelled on the parts of BlackRock's Aladdin that apply to an equity portfolio: a factor risk model, stress testing, compliance limits with a pre-trade check, and risk monitoring. It does not trade, connect to a broker or move money.

Nothing about the person's holdings leaves their browser. The build publishes one shared file, `risk.json` (the risk model: how each share has moved with the market, the rupee and its sector). Everything else is computed in the browser from that file plus the holdings kept in `localStorage` (key `acumen.desk.v1`).

## What maps to what

| Aladdin capability | In the Desk | Where |
|---|---|---|
| Risk analytics (factor model, value at risk, risk sources) | **Overview** tab: volatility, value at risk and expected shortfall at 1 day, 1 week or 1 month, beta, effective number of holdings, risk by source (market, rupee, sector, the share's own) and by holding | `acumen/desk/model.py`, `web/src/lib/desk/engine.js` |
| Stress testing and scenario analysis | **Stress tests** tab: market crash, rate shock, rupee shock, your own mix; the worst past weeks, months and quarters replayed; reverse stress (what it takes to lose X%); liquidity (days to sell) | `acumen/desk/scenarios.py`, `engine.js` |
| Compliance and pre-trade checks | **Limits** tab: your own limits (largest position, sector, cash, number of holdings, volatility, value at risk, beta, loss in a 20% market fall, days to sell, minimum daily trading, excluded shares), a before-and-after check of any trade, and "the largest buy that breaks nothing" | `web/src/lib/desk/rules.js` |
| Monitoring and alerts | **Risk Radar** tab: limits breached or close, unusual moves and volume, extreme readings, drawdowns, losses against cost, stale or thin prices, your own price levels, clusters of shares moving together, the market regime, and an alert history with when each alert first appeared | `web/src/lib/desk/radar.js`, `acumen/desk/signals.py` |
| Holdings book | **Holdings** tab: paste from a broker statement or spreadsheet, add or edit lots, cash, CSV and JSON export, JSON restore | `web/src/lib/desk/book.js` |

Parts of Aladdin that do not apply to a person's PSX share portfolio, and are not built: trade accounting and settlement, the data cloud and APIs, multi-asset bond and derivative analytics, climate and ESG analytics, order management across funds, and the Copilot assistant for institutions.

## How the risk model works

Built at every refresh in `acumen/desk/`, from the stored price history. The method is deliberately plain so each number can be checked.

* **Factors (30):** the market (the KSE-100), the rupee (USD/PKR) and one sector-relative factor per PSX sector. A sector factor is the sector's return minus the market's.
* **Per share:** an ordinary least-squares regression of the share's returns on the factors, over overlapping five-day returns so that thin trading does not understate how a share moves with the market. Each loading is then pulled part of the way toward a neutral value (the market loading 25% toward 1, the sector loading 25% and the rupee loading 50% toward the middle of the market), because loadings measured on noisy data are more extreme than the truth on average. A share's own sector factor leaves the share out, and a sector with fewer than four shares gets no factor of its own.
* **Who is in the model:** shares that trade at least PKR 1 million a day and have at least 120 trading days of history. A holding outside it is still valued, but is treated as market-like with a generous allowance for its own risk, and the Overview flags it as thin.
* **Factor covariance:** exponentially weighted (half-life 90 days, 504-day window) for current risk; the whole history for shock propagation, so a calm recent year does not hide a rough earlier one.
* **Portfolio risk (in the browser):** weights are fractions of the portfolio's value, cash included. Volatility is the square root of the factor risk plus each share's own risk. One-day value at risk is 1.6449 × daily volatility; longer horizons scale by the square root of time. Expected shortfall is 2.0627 × volatility. Risk contributions are Euler contributions, so they add to the total.
* **Scenarios:** a shock to the market and/or the rupee moves the other factors through the history (a market fall tends to come with a weaker rupee), then each share's own response (measured separately for falls and rises) gives its move. Past weeks, months and quarters are replayed by applying the actual market, rupee and sector moves of the period.
* **Rate shock:** an explicit assumption, not a measurement: each percentage point is applied as a valuation effect (about −2% per point, more for shares with higher price-to-earnings) plus sector offsets (banks gain, rate-sensitive sectors lose). The screen says so wherever a rate shock is used.

### Checks that ship with it

`risk.json` records `model.quality`: the median R² of the share regressions (about 0.16 on PSX, as expected for single shares) and the ratio of the model's portfolio volatility to the realised volatility of a test portfolio (about 1.0). Tests in `tests/test_desk.py` and `web/test/desk-*.test.mjs` pin the arithmetic: weights sum to one, risk contributions add up, scenarios reproduce a hand-computed result, stronger shocks never gain, and importing a backup twice adds nothing.

## Company events (the Radar's earnings and dividend feed)

Read at every refresh from the PSX data portal (`acumen/fetch/psx_events.py`, `acumen/desk/events.py`), kept in a rolling copy beside the price history so that a failed run costs nothing, and reported on the data-health line as `psx_events`.

| What | Source | What the Radar does with it |
|---|---|---|
| Results | announcements list: titles such as "Financial Results for the Quarter Ended ..." | within a week of the announcement: **watch**, with how the share and the market have moved since the day before |
| Board meeting | announcements list: "Board Meeting" and similar (not "Other Than Financial Results", emergent, rescheduled or in-progress ones) | a meeting date in the title: **watch** within three days, otherwise for your information; a plain notice: for your information for twelve days unless results have followed |
| Dividend, bonus, right shares | the portal's payouts list, with the days the share transfer books close | books closing in the next 14 days, or closed in the last five: for your information, with the reminder that the price falls by about the payout when the share goes ex (about two trading days before the books close), which is not a loss of value; newly announced payouts are noted for three days |

Titles are matched by wording, and wording differs between companies: a title that matches nothing is dropped, not guessed at. Dividends are not read from announcement titles at all; the payouts list gives them with their dates. The portal ignores the dates it is asked for on the payouts list and returns its latest entries newest first, so a run reads pages until it reaches announcements older than 90 days (one or two pages). The first run reads 35 days of announcements (about 90 a day, so about 30 requests); later runs read the days since the last good run plus three.

## Limits of the model

* Estimates from past prices. A regime change, a halt, a circuit-breaker day or a company event is not in them.
* Thinly traded shares have unreliable betas; they are replaced by a cautious stand-in, flagged, and the Overview says how much of the portfolio they make up.
* Value at risk assumes bell-shaped swings. Real bad days are worse, which is why the replays and the reverse stress sit beside it.
* Prices are the latest in the data, or live prices when they are switched on; they can be a day old.
* Company filings (results, board meetings, dividend, bonus and right-share dates) come from a separate feed (below); until it has run, the Radar says it has none rather than implying that nothing is due. A board-meeting notice gives its date only inside a PDF the pipeline does not read, so the Radar says that a meeting has been called, not when.
* Not investment advice.

## Files

| File | Role |
|---|---|
| `acumen/desk/model.py` | factor regressions, shrinkage, covariance |
| `acumen/desk/scenarios.py` | scenario presets, replay windows, rate assumption, propagation between factors |
| `acumen/desk/signals.py` | per-share signals used by the Radar (z-scores, volume, drawdown, stale price) |
| `acumen/desk/events.py`, `acumen/fetch/psx_events.py` | which company filings matter and what they are; reading and keeping them |
| `acumen/desk/assemble.py` | assembles and validates `risk.json` |
| `web/src/lib/desk/engine.js` | portfolio construction, risk, stress, reverse stress, liquidity (pure functions) |
| `web/src/lib/desk/rules.js` | limits, evaluation, trade simulation, largest buy |
| `web/src/lib/desk/radar.js` | alerts and the digest |
| `web/src/lib/desk/book.js` | the holdings book, limits, price levels, alert log, import and export |
| `web/src/ui/desk/*.js`, `web/src/screens/desk.js` | the screens |

Run the tests with `python -m pytest tests/test_desk.py` and `cd web && npm test`.

## Privacy

Holdings, cash, limits, price levels and the alert history are stored only in the browser. "Import, export" writes a JSON backup, and the My positions backup includes the Desk. Clearing the browser's site data deletes them, so download a backup now and then. The published site (public or passphrase-sealed) contains only the shared model.
