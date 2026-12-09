# Risk Desk

The Risk Desk is Acumen's version of what a professional portfolio-risk platform does, scaled to one person holding Pakistan Stock Exchange (PSX) shares. It is modelled on the parts of BlackRock's Aladdin that apply to an equity portfolio: a factor risk model, stress testing, compliance limits with a pre-trade check, risk monitoring, portfolio construction (the optimizer and position sizing) and performance attribution. It does not trade, connect to a broker or move money.

Nothing about the person's holdings leaves their browser. The build publishes one shared file, `risk.json` (the risk model: how each share has moved with the market, the rupee and its sector). Everything else is computed in the browser from that file plus the holdings kept in `localStorage` (key `acumen.desk.v1`).

## What maps to what

| Aladdin capability | In the Desk | Where |
|---|---|---|
| Risk analytics (factor model, value at risk, risk sources) | **Overview** tab: volatility, value at risk and expected shortfall at 1 day, 1 week or 1 month, beta, effective number of holdings, risk by source (market, rupee, sector, the share's own) and by holding | `acumen/desk/model.py`, `web/src/lib/desk/engine.js` |
| Stress testing and scenario analysis | **Stress tests** tab: market crash, rate shock, rupee shock, your own mix; the worst past weeks, months and quarters replayed; reverse stress (what it takes to lose X%); liquidity (days to sell) | `acumen/desk/scenarios.py`, `engine.js` |
| Compliance and pre-trade checks | **Limits** tab: your own limits (largest position, sector, cash, number of holdings, volatility, value at risk, beta, loss in a 20% market fall, days to sell, minimum daily trading, excluded shares), a before-and-after check of any trade, and "the largest buy that breaks nothing" | `web/src/lib/desk/rules.js` |
| Monitoring and alerts | **Risk Radar** tab: limits breached or close, unusual moves and volume, extreme readings, drawdowns, losses against cost, stale or thin prices, your own price levels, clusters of shares moving together, the market regime, and an alert history with when each alert first appeared | `web/src/lib/desk/radar.js`, `acumen/desk/signals.py` |
| Portfolio construction and position sizing | **Optimizer** tab: the mix of the shares you choose that has the least risk, balanced risk, equal weight or the best return for your own views, inside your limits; the trade list with costs; how many shares one new position can be | `web/src/lib/desk/optimize.js`, `web/src/ui/desk/optimizer.js` |
| Performance attribution | **Attribution** tab: why the portfolio gained or lost over a day to a year or since you bought (the market, the rupee, sector moves, the shares themselves), and the gap to a market proxy by sector weight and share picking | `web/src/lib/desk/attribution.js`, `web/src/ui/desk/attribution.js` |
| Assistant (ask about the portfolio in plain English) | **Ask** tab: type a question, get an answer worked out by the same functions the other tabs use; a plain-text summary to paste into another AI | `web/src/lib/desk/nlu.js`, `web/src/lib/desk/assistant.js`, `web/src/ui/desk/ask.js` |
| Holdings book | **Holdings** tab: paste from a broker statement or spreadsheet, add or edit lots, cash, CSV and JSON export, JSON restore | `web/src/lib/desk/book.js` |
| Calculation and analytics engine in Python | `python -m acumen desk-report`: the Desk's portfolio numbers on your own computer, from your backup or a CSV, as text or JSON, with the same arithmetic as the website (held to it by a golden-file test) | `acumen/desk/portfolio.py`, `report.py`, `holdings.py`, `source.py` |
| Database for holdings, prices, key company figures and history | `python -m acumen desk-db`: one SQLite file with prices, securities, key figures, risk exposures, factor returns, company events and, only if you give a file, your holdings, cash and limits; a workflow builds the market-data part for download | `acumen/desk/sqlite_export.py`, `.github/workflows/desk-db.yml` |

Parts of Aladdin that do not apply to a person's PSX share portfolio, and are not built: trade accounting and settlement, the data cloud and APIs, multi-asset bond and derivative analytics, climate and ESG analytics, and order management across funds.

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

## The optimizer and position sizing

All in the browser (`optimize.js`), from the same risk model. Weights are fractions of the portfolio's value, cash included. The optimizer chooses weights for the shares in its table (your holdings, plus any you add) and nothing else.

* **Aims:** *lowest risk* minimises the portfolio variance; *balanced risk* gives every share the same risk contribution (risk parity); *steadier shares more* weights by one over volatility; *equal weight*; *best return for my views* maximises the return you type in per share for a volatility you choose (bisection on the risk aversion). The tool has no forecasts of its own: Acumen found no reliable edge in predicting returns, so a views mix is only as good as the views.
* **Constraints (from the Limits tab):** the invested share (one minus the cash you choose to keep), a floor of zero and a ceiling per share (the position limit, or less where the share trades too little to sell within the days-to-sell limit; zero for excluded shares and for shares below the minimum daily trading), and a cap per sector. Shares you tick *keep as it is* are held at today's weight. When the limits cannot all be met (for example eight shares can hold at most 80% under a 10% limit), it says how much could be invested instead of returning a mix that breaks them.
* **Solver:** the covariance is the factor part plus each share's own variance; the quadratic problem is solved by moving weight between two shares at a time (the pair whose swap lowers the objective most), which keeps every constraint true at every step. Tests check the answer against closed forms (no correlation: weights in proportion to one over the variance) and that no feasible swap can lower the risk.
* **Trades:** from today's holdings to the target in whole shares (never more than the target asks for), sized on the portfolio's value after costs. Costs are the round-trip cost in `risk.json` defaults (0.6%), half on each trade. Changes under 0.5% of the portfolio are left alone unless a limit needs them. Sales come first, and the buys are cut back if the cash and sales would not cover them. Days to trade assume the participation rate on the Limits tab. The list can be copied; nothing is placed or saved.
* **Position sizing:** the number of shares whose loss, if the stop is hit, is the share of the portfolio you accept losing; with no stop, a fall of two standard deviations over five days. It is then cut to the largest buy that breaks no limit, and says which one set the size.
* **Diversifiers:** "Add diversifiers" adds the six shares that would lower the portfolio's volatility most if 5% of it moved into them (liquid enough, not excluded, not held).

## Performance attribution

All in the browser (`attribution.js`), from `risk.json` (the share returns per window, the published factor moves per window, the daily factor series and the market proxy) and the holdings with their purchase dates.

* **Over a period (1D, 1W, 1M, 3M, 6M, YTD, 1Y):** what the shares you hold today did. A share held through the period went from value / (1 + return) to its value; a lot bought inside the period counts from its purchase date at the price paid, and its money is treated as already invested at the start. Cash earns nothing. Everything is in percentage points of the portfolio's value at the start, cash included.
* **The split:** each share's move is split with its model loadings into the market (loading × the market's move), the rupee, its sector (loading × the sector's move beyond the market), and *the share itself*, which is whatever is left, so the four parts add up exactly to the return. The moves are the ones the model publishes for the window, so they agree with the figures elsewhere; for a lot bought inside the period they are the daily factor moves compounded from the purchase date.
* **Against the market proxy:** Brinson–Fachler over the model's sectors with cash as its own row: the allocation effect (holding more or less of a sector than the proxy, and cash, which costs points when the market rises), the selection effect (your shares against the proxy's own sector) and their overlap. The three add to portfolio minus proxy exactly. The proxy is every share Acumen models, weighted by free-float value with no share above 5%. It is not the official KSE-100 weighting.
* **Since you bought:** the gain on what you paid, lot by lot, split the same way from each lot's purchase date. Lots with no date, or bought before the factor history begins (about two years), cannot be split and are shown apart; lots with no cost are left out and counted.
* **What it is not:** it explains the shares you hold now, not ones already sold; it uses price changes only (dividends are not counted); it is an estimate from the risk model, not an audit.

## Ask (the plain-English assistant)

Not an AI model: no language model, no network, nothing leaves the browser. `nlu.js` reads the question and `assistant.js` answers it from the same functions the tabs use, so a number in an answer is the number on the matching tab.

* **Reading a question:** the text is normalised (`KSE-100`, `USD/PKR`, lakh, crore, `k`, `%`, basis points), then entities are found: shares by symbol or company name (a symbol that is also an English word, such as PACE or POWER, counts only in capitals or when held), sectors, a period (today, this week, last 3 months, since I bought), a horizon, a shock ("the market falls 20%", "the rupee falls 15%", "rates up 300 bps"; a falling rupee is a rising USD/PKR), a trade ("buy 500 OGDC at 100", "sell half my HUBC", "2 lakh worth of FFC") and a stop ("stop at 380 risking 1%"). Each of 29 kinds of question is scored by weighted patterns and the best one wins; below a threshold the assistant says it did not understand and lists examples, and offers "did you mean" only when a second kind scored close.
* **Answering:** value, cash, holdings, one share, biggest position, sector weights, risk, value at risk, beta, risk contributions, diversification, stress (market, rupee, rate, a mix, the standard scenarios, one share falling), reverse stress, replays, limits, a trade check, the largest buy, position size from a stop, why the portfolio moved, best and worst, alerts and company events, liquidity, ways to cut risk, the market, a glossary of 15 terms, and a summary. Answers show their working: the limit each trade would break, what was assumed when the question left out a size ("You did not give a size for the market, so I used −10%"), a note when a size was limited to the range the Desk allows, and a correction when the question's premise is wrong ("It actually rose, not fell").
* **What it will not do:** forecast prices or say what to buy (it declines, and offers what it can say: what a share would add to the portfolio's risk, whether a buy fits the limits); keep a conversation (each question stands alone; the answers on screen are kept in memory only and are gone when the page closes); guess from a weak match.
* **Copy a summary for another AI:** a plain-text account of the holdings, risk figures, stress results, limits and alerts, ending in "Question:", for pasting into an assistant of the person's choosing. It lists the holdings, so it leaves the browser only if the person pastes it somewhere.
* **Tests:** `web/test/desk-assistant-corpus.mjs` holds 152 questions with the kind each belongs to (also checked in lower case, in capitals and with polite words around them); `desk-assistant.test.mjs` checks the parsing, that each answer's figures equal the engine's (stress, value at risk, limits, trade check, largest buy, sizing, attribution), that every follow-up the assistant offers is itself understood, and that nothing it says contains a missing number.

## Python and SQLite (the practical stack)

The pipeline and the risk model are Python (pandas) and run in GitHub Actions. Two commands bring the Desk to your own computer, where your holdings can be a file you keep. They need a copy of the repository and `pip install -r requirements.txt`.

### The report: `desk-report`

```
python -m acumen desk-report my-holdings.json --site https://YOUR-NAME.github.io/acumen/
python -m acumen desk-report my-holdings.csv --cash 500000 --data site/data
python -m acumen desk-report my-holdings.json --site https://YOUR-NAME.github.io/acumen/ --json -o report.json
```

* **Holdings.** The backup the app writes (Holdings > export, JSON) or a CSV with `symbol, quantity, average_cost, date, note`. A file with a row that cannot be read is refused with every problem listed by line. The app skips such rows and says so; the report does not, because a holding left out would make every number wrong.
* **The risk model** comes from `--site` (your website), `--data` (a copy of the site's data folder; `site/data` is used when it exists) or `--risk` (one saved, unencrypted `risk.json`). A passphrase-sealed site is opened with the environment variable `ACUMEN_PASSPHRASE`; the passphrase is never printed or stored. Shares the model does not cover are valued from `instruments.json` and treated like the market with a generous allowance for their own risk (the same stand-in the app uses); shares nothing knows are listed and left out.
* **The report** has nine parts: portfolio, holdings (weight, gain, volatility, share of the risk, days to sell), sectors, risk (volatility, one-day loss at 95%, beta, where the risk comes from, what moves together), the stress presets, the worst past episodes replayed, reverse stress, liquidity and every limit with its status. `--json` gives the same as data (`"kind": "desk-report"`, `"version": 1`).
* **Same numbers as the website.** `portfolio.py` is a port of `engine.js` and `rules.js`, and two tests keep them together. `tests/fixtures/desk_golden.json` holds what the JavaScript produces for six portfolios (an unknown share, a thin share, a live price, untidy lots, an empty book, the person's own limits). `web/test/desk-golden.test.mjs` fails if the JavaScript stops producing them and `tests/test_desk_portfolio.py` fails if the Python differs by more than 1e-9; on the real 340-share model, twelve random portfolios agreed to 1e-12. After an intended change to the engine, run `node web/test/desk-golden.mjs --write` and port the change.
* The report values holdings at the prices in the published data (`prices.json`, otherwise the model's last close). The website can also use live prices, so the two can differ by the day's move.

### The database: `desk-db`

```
mkdir store && git fetch --depth=1 origin data && git archive FETCH_HEAD | tar -x -C store    # the stored price history
python -m acumen build --store store --out site/data                                          # the risk model and instrument list, from that history, without the network
python -m acumen desk-db desk.sqlite --store store --data site/data
python -m acumen desk-db mine.sqlite --store store --data site/data --holdings my-holdings.json   # with your holdings
```

With a sealed site, set `ACUMEN_PASSPHRASE` for all three. The file is rebuilt each time; keep your own tables in a database of your own and `ATTACH` this one. The command refuses to replace a file it did not write (unless you add `--force`), and writes to a side file first, so a failed run leaves the old database alone.

| Table | Holds |
|---|---|
| `securities` | every instrument: id (`PSX:OGDC`), market, symbol, name, sector, last price, average daily traded value, whether the risk model covers it |
| `prices` | daily open, high, low, close and volume for every instrument in the history store (`approx_high_low` marks days whose high and low were approximated); `latest_prices` is a view |
| `fundamentals` | the key figures the free feed publishes for each PSX share: earnings per share, P/E, P/B, return on equity, dividend yield, book value per share, payout, growth, margin, market capitalisation, shares, free float |
| `factors`, `factor_returns` | the risk model's factors (the market, USD/PKR, one per sector) and their daily returns in basis points |
| `exposures`, `risk` | each share's loading on each factor, its volatility, its own daily risk, the fit (R squared) and its scenario sensitivities |
| `events` | the company announcements the Radar uses: results, board meetings, dividends, bonus and right shares, with dates and links |
| `lots`, `cash`, `limits`, `blocked`, view `positions` | only with `--holdings` |
| `meta` | what built the file, when, and how current the prices and the model are |

**Financial statements are not in it, because the free feeds Acumen reads do not publish them.** They publish key figures per share (`fundamentals`) and company announcements (`events`, which list the results notices and link to the PDFs). That is as close as the data goes; a feed with full statements would be a new source to add.

```sql
-- the shares most sensitive to the market among the liquid ones
SELECT s.symbol, s.sector, ROUND(e.loading, 2) AS beta, ROUND(r.volatility_pct, 1) AS volatility_pct
FROM exposures e JOIN securities s ON s.id = e.id JOIN risk r ON r.id = e.id
WHERE e.factor = 'Market' AND s.avg_daily_value > 50e6 ORDER BY beta DESC LIMIT 10;

-- your holdings with their value and weight (database built with --holdings)
SELECT symbol, quantity, last_price, value,
       ROUND(100 * value / (SELECT SUM(value) + (SELECT amount FROM cash) FROM positions), 1) AS weight_pct
FROM positions ORDER BY value DESC;

-- month-end closes of one share
SELECT date, close FROM prices
WHERE id = 'PSX:OGDC' AND date IN (SELECT MAX(date) FROM prices WHERE id = 'PSX:OGDC' GROUP BY substr(date, 1, 7))
ORDER BY date;
```

**From the website's side, without a computer:** the workflow *Build the SQLite database* (Actions tab > Run workflow) builds the market-data part and attaches it to the run for seven days. It is started by hand, never sees your holdings (it has no input for them, and a test checks that), and with `ACUMEN_PASSPHRASE` set the download is encrypted, because the downloads of a public repository can be opened by anyone with a GitHub account. Open the encrypted folder on a computer with `python -m acumen desk-db desk.sqlite --unseal FOLDER`. A phone can download the plain database when no passphrase is set, but cannot open the encrypted one.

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
* The optimizer is only as good as the risk model and the views you give it: it sees the past, assumes today's correlations hold, and cannot see news. Minimum-risk mixes tend to lean on a few calm shares, which the position and sector limits are there to stop.
* Attribution is an estimate: the split uses each share's average sensitivities, so "the shares themselves" also holds the error of the model.
* The command-line report and the website agree to the last digit on the same prices and the same holdings; they can differ when the website is using live prices and the report is using the last published ones.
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
| `web/src/lib/desk/optimize.js` | the optimizer, the trade list, position sizing, diversifier suggestions |
| `web/src/lib/desk/attribution.js` | performance attribution: period, against the proxy, since purchase |
| `web/src/lib/desk/radar.js` | alerts and the digest |
| `web/src/lib/desk/nlu.js`, `web/src/lib/desk/assistant.js` | reading a plain-English question; the answers |
| `web/src/lib/desk/book.js` | the holdings book, limits, price levels, alert log, import and export |
| `web/src/ui/desk/*.js`, `web/src/screens/desk.js` | the screens |
| `acumen/desk/portfolio.py` | the portfolio calculations in Python: the website's arithmetic, one function per function of `engine.js` and `rules.js` |
| `acumen/desk/holdings.py`, `acumen/desk/source.py` | reading a holdings file (backup or CSV); reading the published data from a folder or the site, plain or sealed |
| `acumen/desk/report.py` | `desk-report`: the measurements and the plain-text report |
| `acumen/desk/sqlite_export.py`, `.github/workflows/desk-db.yml` | `desk-db`: the SQLite database and its encrypted copy; the workflow that builds it |
| `tests/fixtures/desk_golden.json`, `web/test/desk-golden.mjs` | what the JavaScript engine computes, and the script that writes it |

Run the tests with `python -m pytest tests/test_desk.py tests/test_desk_portfolio.py tests/test_desk_report.py tests/test_desk_db.py` and `cd web && npm test`.

## Privacy

Holdings, cash, limits, price levels and the alert history are stored only in the browser. "Import, export" writes a JSON backup, and the My positions backup includes the Desk. Clearing the browser's site data deletes them, so download a backup now and then. The published site (public or passphrase-sealed) contains only the shared model. The Python commands read a holdings file only on the computer that runs them: no workflow is given holdings, and the database a workflow builds holds market data alone.
