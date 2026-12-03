# Acumen data contract (schema 1)

The analysis pipeline writes these files into `site/data/`. The web app reads only these files.
Both sides must follow this document. When the pipeline and this document disagree, fix the pipeline.

## Conventions

* Strict JSON. Missing or not computable values are `null`. Never `NaN`, `Infinity` or strings like `"n/a"`.
* Dates `YYYY-MM-DD`. Timestamps ISO 8601 UTC with `Z`.
* Units: any key that starts with `chg`, ends with `_pct`, or is a volatility/drawdown/yield figure is in
  **percent units** (`1.5` means 1.5%). Keys named `p_win`, `prob`, `win` are **fractions** (`0.55` means 55%).
  Money is in the instrument's quote currency (PKR for PSX, USD for crypto, quote currency for FX) unless a key
  says otherwise.
* Parallel arrays (`dates`, `close`, `sma50`, ...) all have the same length. Indicator arrays contain `null`
  where the value is not defined yet.
* Instrument id `"<MARKET>:<SYMBOL>"` upper case: `PSX:DEMOA`, `FX:EURUSD`, `CRYPTO:BTC`. `m` / `market` is `psx|fx|crypto`.
* Horizons are `short` (Swing, days to weeks), `medium` (Positional, weeks to months), `long` (Investment, months to 2 years).
* Grades: `A` conviction >= 75, `B` >= 60, `C` >= 45, `D` below 45 (ideas graded `D` are not published). An `A` is only given when the
  conviction-to-probability mapping of its pool passed the out-of-sample check (`calibrated: true`); otherwise it is shown as `B`.
* Direction `dir`: `long` or `short`. On PSX a `short` signal is not actionable (retail short selling is not
  practical); it is reported with `action: "AVOID"` and `actionable: false`.
* Everything except `meta.json` may be encrypted (see below). The app must handle both forms transparently.

## Files

| Name | Path | Purpose |
|---|---|---|
| meta | `data/meta.json` (always plain) | index of files, market health, sources, config, encryption parameters |
| overview | `data/overview.{json,enc}` | Command Center: regimes, heatmaps, movers, top ideas, portfolio summary, track record |
| instruments | `data/instruments.{json,enc}` | Screener rows for every instrument |
| ideas | `data/ideas.{json,enc}` | All qualified trade ideas with full plans |
| portfolio | `data/portfolio.{json,enc}` | Model portfolios, risk stats, correlations, stress tests |
| calibration | `data/calibration.{json,enc}` | Pooled backtest evidence behind conviction and probabilities |
| ledger | `data/ledger.{json,enc}` | Live track record: ideas issued by Acumen and what happened to them |
| macro | `data/macro.{json,enc}` | Cross-asset and Pakistan macro panel |
| prices | `data/prices.{json,enc}` | Latest quotes for every instrument (refreshed more often than the rest) |
| bargains | `data/bargains.{json,enc}` | Pakistani shares priced far below a conservative fair value, and the cheap ones that failed a check |
| flows | `data/flows.{json,enc}` | Where money has been entering and leaving Pakistani sectors (from price and volume), candidate shares, the weekly review and whether the measure has predicted anything |
| detail | `data/detail/<market>/<SYMBOL>.{json,enc}` | Full data for one instrument (lazy loaded) |

`<SYMBOL>` is the symbol with any character outside `[A-Za-z0-9._-]` replaced by `_`.

### Encryption

`meta.json` carries `enc`: `null` when files are plain, otherwise

```json
{"alg":"AES-256-GCM","kdf":"PBKDF2-SHA256","iter":600000,"salt":"<base64, 16 bytes>",
 "gzip":true,"check":"<base64 of iv(12)+ciphertext+tag for the plaintext \"acumen-ok\">"}
```

Key = PBKDF2-HMAC-SHA256(passphrase UTF-8, salt, iter) -> 32 bytes. Every file: `iv(12 bytes) || AES-GCM ciphertext+tag`
where the plaintext is the UTF-8 JSON, gzip-compressed first when `gzip` is true. Files use extension `.enc`
and are read as binary. The app derives the key once, verifies it by decrypting `check`, keeps the raw key
in localStorage (per device) and never sends it anywhere.

### meta.json

```json
{
  "schema": 1, "app": "Acumen", "version": "1.0.0",
  "generated_at": "2026-09-30T11:52:10Z", "demo": false,
  "enc": null, "ext": "json",
  "files": {"overview":"overview.json","instruments":"instruments.json","ideas":"ideas.json",
            "portfolio":"portfolio.json","calibration":"calibration.json","ledger":"ledger.json",
            "macro":"macro.json","prices":"prices.json","bargains":"bargains.json","flows":"flows.json","risk":"risk.json"},
  "detail_path": "detail/{market}/{symbol}.json",
  "markets": {
    "psx":    {"label":"Pakistan Stock Exchange","currency":"PKR","asof":"2026-09-29","instruments":482,
               "status":"ok","history_pct":100,"last_success":"2026-09-30T11:50:02Z","note":null},
    "fx":     {"label":"Forex","currency":"quote","asof":"2026-09-30","instruments":210,"status":"ok","history_pct":100,"last_success":"...","note":null},
    "crypto": {"label":"Crypto","currency":"USD","asof":"2026-09-30","instruments":388,"status":"stale","history_pct":100,"last_success":"...","note":"Binance data unreachable, using OKX"}
  },
  "sources": [{"id":"psx_dps","name":"PSX Data Portal","market":"psx","ok":true,"message":"","at":"2026-09-30T11:49:00Z","items":482,"duration_s":41.2}],
  "health": {"analysed": 455, "failed": 0, "failed_examples": [], "seconds": 46.8},
  "config": {
    "account_currency": "PKR", "default_equity": 1000000,
    "horizons": {"short":{"label":"Swing","min_days":3,"max_days":25,"time_stop_bars":20}, "medium":{...}, "long":{...}},
    "profiles": {"conservative":{"risk_per_trade_pct":0.5,"max_heat_pct":4,"max_positions":6,"min_grade":"A","max_per_sector":2,"max_per_market_pct":60}, "balanced":{...}, "aggressive":{...}},
    "usd_pkr": 283.1, "max_position_pct": 20, "max_pct_of_adv": 10,
    "signals": {"enter_score": 0.3, "max_tilt_points": 12, "min_exp_r": 0.02},
    "grades": {"A": 75, "B": 60, "C": 45}, "min_rr": 1.5
  },
  "disclaimer": "Acumen produces model estimates for research. It is not investment advice..."
}
```

`health`: how many instruments were analysed, how many failed (`failed_examples` names a few with the reason) and how long the analysis took.
A `sources[]` line with `ok: false` is a data source that failed in this run; `message` says how (the app lists these under Data health).

`status` per market: `ok` (fresh), `stale` (latest data older than expected or a source failed and a fallback/old data is used),
`error` (no usable data), `warming` (history backfill still running, `history_pct` < 100).

### overview

```json
{
  "generated_at": "...",
  "markets": {
    "psx": {
      "asof": "2026-09-29",
      "regime": {"code":"bull","label":"Bull, volatile","score":0.42,
                 "trend":{"symbol":"KSE100","close":170944.0,"sma50":165100.0,"sma200":151200.0,"above_200":true,"slope_200_pct":8.1},
                 "volatility":{"daily_vol_pct":1.2,"percentile":63},
                 "breadth":{"pct_above_50":61.2,"pct_above_200":55.0,"adv":210,"dec":180,"unch":30,"new_highs":12,"new_lows":4},
                 "note":"Index above rising 200-day average, breadth healthy."},
      "index": {"symbol":"KSE100","name":"KSE-100","close":170944.0,"chg_1d":0.4,"chg_1w":1.1,"chg_1m":3.2,"chg_ytd":41.0,
                "series":[["2026-01-05",121000.0]], "ma50":[null,121500.0], "ma200":[null,null]},
      "sectors": [{"name":"Commercial Banks","n":12,"chg_1d":0.5,"chg_1w":1.2,"chg_1m":4.1,"chg_3m":9.0,"rs":1.4,"pct_above_50":66.0,"score":0.35,"top":["DEMOA","DEMOB"]}],
      "movers": {"gainers":[{"id":"PSX:DEMOA","sym":"DEMOA","name":"...","px":12.3,"chg_1d":7.5}], "losers":[...], "active":[{"id":"...","sym":"...","name":"...","px":1,"volume":1234567,"value":9999999}]},
      "counts": {"instruments":482,"analysed":455,"ideas":61}
    },
    "fx": {
      "asof": "2026-09-30",
      "regime": {"code":"risk_on","label":"Risk-on, USD softening","score":0.2,"note":"...", "dxy": {"close":101.2,"chg_1m":-1.4}},
      "strength": [{"ccy":"USD","score":0.61,"chg_1d":0.2,"chg_1w":0.9,"chg_1m":2.4,"rank":1}],
      "matrix": {"ccys":["USD","EUR","GBP","JPY","CHF","AUD","NZD","CAD"], "chg_1w":[[null,-0.4,...],[...]]},
      "movers": {"gainers":[{"id":"FX:GBPJPY","sym":"GBPJPY","name":"GBP/JPY","px":201.4,"chg_1d":0.9}], "losers":[...]},
      "counts": {"instruments":210,"analysed":205,"ideas":22}
    },
    "crypto": {
      "asof": "2026-09-30",
      "regime": {"code":"range","label":"Range","score":0.0,"note":"..."},
      "global": {"total_mcap":2.9e12,"btc_dominance":58.1,"eth_dominance":12.4,"mcap_chg_24h":-0.6,"fear_greed":null},
      "heat": [{"id":"CRYPTO:BTC","sym":"BTC","name":"Bitcoin","mcap":1.7e12,"chg_1d":-0.4,"chg_7d":2.1,"chg_30d":5.5}],
      "movers": {...}, "counts": {...}
    }
  },
  "top_ideas": [ <Idea summary> , ... up to 12, best first across markets and horizons ],
  "portfolio": {"profile":"balanced","n":8,"heat_pct":5.8,"exp_r_total":1.9,"by_market":{"psx":45.0,"fx":30.0,"crypto":25.0}},
  "track_record": {"since":"2026-08-01","open":14,"closed":31,"win":0.55,"avg_r":0.38,"note":"Live results since Acumen started issuing ideas"},
  "calibration": {"calibrated":true,"pooled_trades":18500,"note":"..."},
  "alerts": [{"level":"warn","market":"psx","text":"PSX data is 2 sessions old"}, {"level":"info","market":"fx","text":"..."}],
  "macro": {"usd_pkr":283.1,"policy_rate_pk":10.5,"dxy":101.2,"gold":2450.0,"brent":78.1,"vix":17.2},
  "bargains": {"counts":{"screened":466,"valued":208,"picks":3,"by_tier":{"50":0,"35":2,"20":1},"excluded":12},"asof":"2026-10-30","stale_days":2,
               "top":[{"id":"PSX:DEMOA","sym":"DEMOA","name":"Demo Ltd","px":40.0,"fair":72.0,"mos_pct":44.4,"cents":56,"tier":35.0}]},
  "flows": {"ready":true,"asof":"2026-10-30","entering":["Fertilizer","Textile Spinning"],"leaving":["Modarabas"],"candidates":25,"verdict":"not_shown"}
}
```

<Idea summary> = a flat subset of the full Idea object below, with plain numbers where the full object has nested ones:
`{"id","sym","name","market","horizon","dir","action","actionable","setup","conviction","grade","price","rr","p_win","exp_r","entry":302.6,"stop":290.8,"targets":[326.2,343.9],"eta":[13,31]}`
(`entry` is the entry price, `targets` the two target prices, `eta` the fast and slow calendar-day estimate to the first target). The app may equally use full ideas from `ideas.json`.

`overview.calibration` is `{"calibrated": bool, "pooled_trades": int, "note": str}`: whether any pool's conviction mapping passed the out-of-sample check.
`overview.bargains` is the home-screen tile of `bargains.json` (absent when the file was not built, for example when there is no Pakistani data): `counts` and the dates
copied from the file, and `top`, the (up to three) best-listed shares with just enough to draw a line each. See `bargains.json` below.
`overview.flows` is the home-screen tile of `flows.json` (absent when the file was not built): `ready`, `asof`, the (up to three) sectors entering and leaving, the number of `candidates` and the backtest `verdict`. See `flows.json` below.
`overview.alerts[]` are `{"level":"warn|info","market":"all|psx|fx|crypto","text"}`. Besides data problems they say, in words, where signals have and have not
beaten random entries (see `calibration.json`), so a reader who never opens the Evidence screen still learns whether anything is actionable.

### Idea object (used in ideas.json and in detail.plans)

```json
{
  "id":"PSX:DEMOA","sym":"DEMOA","name":"Demo Bank Ltd","market":"psx","sector":"Commercial Banks","kind":"equity",
  "horizon":"medium","dir":"long","action":"BUY","actionable":true,
  "setup":"Trend pullback",
  "conviction":78,"grade":"A","score":0.61,"calibrated":true,
  "asof":"2026-09-29","price":250.3,
  "entry":{"type":"limit","px":248.5,"low":246.9,"high":250.3,"valid_bars":5,
           "note":"Buy the pullback toward the 20-day average. Skip if it closes above 253."},
  "stop":236.2,"stop_pct":-5.0,"risk_per_unit":12.3,
  "targets":[
    {"px":267.0,"r":1.5,"pct":7.4,"prob":0.52,"eta_days":[8,20],"scale_out":0.5},
    {"px":279.5,"r":2.5,"pct":12.5,"prob":0.33,"eta_days":[15,40],"scale_out":0.5}
  ],
  "time_stop_days":60,"horizon_days":[15,60],
  "rr":2.1,"p_win":0.54,"exp_r":0.48,"exp_pct":2.6,
  "risk_pct_suggest":1.0,
  "reasons":["Price is above rising 50 and 200-day averages","RSI reset to 46 inside an uptrend"],
  "warnings":["Thin trading: median daily value PKR 6.1m"],
  "factors":{"trend":0.82,"momentum":0.40,"reversion":0.20,"structure":0.35,"volume":0.10,"pattern":0.00,"rs":0.30,"fundamental":0.30,"carry":null},
  "tilt":4.0,
  "backtest":{"n":34,"win":0.56,"avg_r":0.41,"pf":1.7,"max_dd_r":5.2,"avg_bars":17,"reliable":true,
              "oos":{"n":12,"win":0.50,"avg_r":0.22}},
  "evidence":{"pool_n":1450,"pool_win":0.51,"pool_avg_r":0.18,"bucket":"70-80","status":"calibrated","skill":true,"edge_r":0.126},
  "liquidity":{"adv_value":6100000,"tier":"B","max_units_by_adv":12000},
  "blockers":[]
}
```

* `actionable` is `true` exactly when `blockers` is empty. An idea with blockers is still published, as a research candidate, together with the reasons.
* `blockers` codes: `short_psx` (a short signal on the Pakistan Stock Exchange), `not_tradable` (index, or an instrument a retail trader cannot trade),
  `stale` (the market's latest data is too old), `illiquid` (tier D liquidity outside forex), `no_edge` (the market and horizon have not been shown to beat
  random entries, see `calibration.json`; includes pools that cannot be tested because the history is too short for the horizon), `no_evidence` (no pooled
  result to take an expectation from), `negative_expectancy` (pooled expected result after costs is not above `config.signals.min_exp_r`),
  `rr` (reward to risk below `config.min_rr`), `wide_stop` (stop wider than the market's limit, so the position cannot be sized sensibly).
* `evidence.status` is the pool's calibration status (`calibrated`, `unvalidated`, `insufficient`); `evidence.skill` is whether the pool beat random entries
  (`calibration.json` -> `edge.passed`); `evidence.edge_r` is the pool's average advantage over random entries in R per trade, before costs.

* `action`: `BUY`, `SELL` (short in FX/crypto), or `AVOID` (PSX short signal, non-tradable instrument).
* `entry.type`: `market` (act at next open) or `limit` (wait for price inside `[low, high]`).
* `targets[].prob` is the modelled probability of reaching that target before the stop. `eta_days` is a [fast, slow] range in calendar days.
* `p_win` is the probability that the whole trade ends with a positive result net of costs. `exp_r` is the expected result in units of initial risk, net of costs.
* `risk_per_unit` = |entry reference - stop| in quote currency per unit, so the app computes `units = equity * risk% / risk_per_unit`.
* `liquidity.max_units_by_adv` = units that would equal `max_pct_of_adv` of average daily traded value. `tier` A (deep) to D (very thin).

### instruments.json

```json
{"generated_at":"...","rows":[
 {"id":"PSX:DEMOA","m":"psx","sym":"DEMOA","name":"Demo Bank Ltd","sec":"Commercial Banks","kind":"equity","tradable":true,
  "px":250.3,"asof":"2026-09-29","chg1d":0.8,"chg1w":1.9,"chg1m":4.2,"chg3m":9.9,"chg6m":18.0,"chg1y":41.0,"ytd":22.0,
  "vol":812345,"adv":6100000,"liq":"B",
  "rsi":56.2,"adx":24.1,"atrp":2.1,"bbw":6.4,"d50":3.1,"d200":12.5,"above50":true,"above200":true,
  "hi52d":-4.2,"lo52d":48.0,"rvol":1.3,"vol30":28.4,"mdd1y":-17.5,"sharpe1y":1.1,"beta":0.9,
  "pe":6.1,"pb":1.2,"dy":8.5,"roe":22.0,"eps":41.0,"mcap":5.2e10,"fv":290.0,"upside":15.9,
  "sig":{"short":{"dir":"long","conv":66,"grade":"B","score":0.41},"medium":{"dir":"long","conv":78,"grade":"A","score":0.61},"long":{"dir":null,"conv":52,"grade":"C","score":0.18}},
  "best":{"h":"medium","dir":"long","conv":78,"grade":"A"},
  "spark":[0.0,0.02,...30 values, close normalised to first=0, in fraction],
  "bars":1180,"flags":["approx_hl"]}
]}
```

`dir` inside `sig` is `null` when the composite is below the entry threshold (no idea). `flags` may contain
`approx_hl`, `stale`, `low_liq`, `new`, `no_fundamentals`, `not_tradable`. FX/crypto rows carry the same keys; fundamentals keys are `null` for FX,
crypto rows use `mcap`, `rank` (extra key) and `pe/pb/dy/roe/eps` are `null`. FX rows add `carry` (annualised rate differential, percent).

### ideas.json

`{"generated_at":"...","ideas":[<Idea>...]}` sorted by conviction descending. Contains every idea with `dir` set, all three horizons.
Actionable ideas first, `AVOID` ideas after.

### detail/<market>/<SYMBOL>.json

```json
{
  "id":"PSX:DEMOA","sym":"DEMOA","name":"...","market":"psx","sector":"...","kind":"equity","tradable":true,
  "currency":"PKR","asof":"2026-09-29","generated_at":"...",
  "profile":{"...market specific..."},
  "price":{"last":250.3,"prev_close":248.3,"chg_1d":0.8,"day_high":251.0,"day_low":247.0,"volume":812345,"ts":"2026-09-29T11:00:00Z"},
  "chart":{
    "dates":["2026-01-05"],"open":[0],"high":[0],"low":[0],"close":[0],"volume":[0],
    "overlays":{"sma20":[],"sma50":[],"sma200":[],"ema20":[],"bb_upper":[],"bb_lower":[],"supertrend":[],
                "donchian_high":[],"donchian_low":[],"ichimoku_a":[],"ichimoku_b":[]},
    "panes":{"rsi":[],"macd":[],"macd_signal":[],"macd_hist":[],"stoch_k":[],"stoch_d":[],"adx":[],"plus_di":[],"minus_di":[],
             "atr":[],"obv":[],"cmf":[],"mfi":[]},
    "levels":[{"px":245.0,"kind":"support","strength":0.8,"label":"Support 245.0"}],
    "markers":[{"date":"2026-09-10","kind":"pattern","label":"Bullish engulfing","dir":"long"}],
    "weekly":{"dates":[],"close":[],"sma10":[],"sma40":[]}
  },
  "scores":{"by_horizon":{"short":{"score":0.41,"dir":"long","conviction":66,"grade":"B","calibrated":true,
     "factors":{"trend":{"value":0.8,"weight":0.15,"contribution":0.12,"detail":"Above SMA20/50/200, ADX 24"}}}, "medium":{...},"long":{...}}},
  "plans":{"short":<Idea|null>,"medium":<Idea|null>,"long":<Idea|null>},
  "technical":{
    "summary":"Uptrend with a controlled pullback ...",
    "trend":{"label":"Uptrend","score":0.8,"points":["Close above SMA50 and SMA200","ADX 24 (trending)"]},
    "momentum":{"label":"Neutral","score":0.1,"points":["RSI 56","MACD above signal, histogram rising"]},
    "volatility":{"label":"Normal","score":0.0,"points":["ATR 2.1% of price","Bollinger width at 40th percentile"]},
    "volume":{"label":"Accumulation","score":0.3,"points":["CMF +0.12","Up-day volume 1.3x average"]},
    "indicators":[{"name":"RSI(14)","value":56.2,"signal":"neutral"},{"name":"MACD(12,26,9)","value":1.4,"signal":"bullish"}],
    "patterns":[{"date":"2026-09-10","name":"Bullish engulfing","dir":"long"}]
  },
  "fundamental":null,
  "valuation":null,
  "risk":{"vol_ann":28.4,"beta":0.9,"beta_vs":"KSE100","var95_1d":-2.7,"cvar95_1d":-3.9,"max_dd_1y":-17.5,
          "downside_dev":18.0,"sharpe_1y":1.1,"sortino_1y":1.6,"gap_freq":4.0,"corr_benchmark":0.72,
          "liquidity":{"adv_value":6100000,"tier":"B","days_to_exit_1pct_equity":0.4}},
  "backtest":{"horizons":{"short":{"stats":{"n":40,"win":0.5,"avg_r":0.3,"pf":1.5,"max_dd_r":6.0,"avg_bars":9,"reliable":true},
      "oos":{"n":14,"win":0.5,"avg_r":0.2},
      "equity":[["2024-01-10",0.0],["2024-02-01",1.2]],
      "calibration":{"status":"unvalidated","calibrated":false,"n_trades":1438,"win":0.4124,"avg_r":0.1582},
      "trades":[{"entry_date":"2026-08-01","exit_date":"2026-08-12","dir":"long","entry":240.0,"exit":255.0,"r":1.4,"bars":8,"reason":"target1"}]},
    "medium":{...},"long":{...}}},
  "peers":[{"id":"PSX:DEMOB","sym":"DEMOB","name":"...","conviction":70,"chg1m":3.1,"pe":5.5}],
  "notes":["High and low prices before 2025-06 are approximated from open and close."]
}
```

`fundamental` (PSX equities, crypto) and `valuation` (PSX equities):

```json
"fundamental":{
  "metrics":{"pe":6.1,"pb":1.2,"dy":8.5,"roe":22.0,"eps":41.0,"bvps":208.0,"mcap":5.2e10,"payout_pct":52.0,"eps_growth_pct":12.0,"net_margin_pct":31.0},
  "sector_rel":{"pe_vs_sector":-0.22,"pb_vs_sector":-0.10,"dy_vs_sector":0.35,"roe_vs_sector":0.18},
  "scores":{"value":0.5,"quality":0.4,"income":0.6,"growth":0.2,"safety":0.1,"composite":0.4},
  "flags":["Dividend paid in each of the last 5 years"],
  "coverage":0.8,
  "history":{"dividends":[{"date":"2026-08-10","amount":5.0}],"eps":[{"period":"2025","value":38.0}]}},
"valuation":{
  "models":[{"name":"Graham number","value":260.0,"weight":0.2,"note":"sqrt(22.5 x EPS x BVPS)"},
            {"name":"Sector P/E","value":290.0,"weight":0.4,"note":"EPS x sector median P/E 7.1"}],
  "fair_value":285.0,"low":255.0,"high":310.0,"upside_pct":13.9,"margin_of_safety_pct":12.2,
  "verdict":"undervalued","confidence":"medium","notes":["Cost of equity assumed 17%"]}
```

Crypto `fundamental.metrics`: `mcap, rank, vol_mcap, circ_supply_pct, ath_dd_pct, age_days`. `valuation` is `null` for crypto and FX.

Market-specific `profile`:

* PSX: `{"listed_in":["KSE100","ALLSHR"],"shares":1.2e9,"free_float_pct":35.0,"mcap":5.2e10,"sector_code":"0825","is_etf":false}`
* FX: `{"base":"EUR","quote":"USD","group":"major|minor|exotic|pkr|metal","pip":0.0001,"carry_pct":1.75,"synthetic":false,"retail_tradable":true}`
* Crypto: `{"rank":12,"mcap":1.2e10,"ath":69000,"ath_date":"2021-11-10","ath_dd_pct":-38.0,"circ_supply":1.2e8,"max_supply":null,"exchange":"binance_vision","cg_id":"bitcoin"}`

### portfolio.json

```json
{"generated_at":"...","equity_reference":1000000,
 "profiles":{"balanced":{
   "label":"Balanced","risk_per_trade_pct":1.0,"max_heat_pct":6.0,
   "positions":[{"id":"PSX:DEMOA","sym":"DEMOA","name":"...","market":"psx","sector":"Commercial Banks","horizon":"medium","dir":"long",
                 "conviction":78,"grade":"A","entry":248.5,"stop":236.2,"target1":267.0,"target2":279.5,
                 "risk_pct":1.0,"weight_pct":14.2,"rr":2.1,"p_win":0.54,"exp_r":0.48}],
   "stats":{"n":8,"heat_pct":5.8,"exp_r_total":2.4,"expected_return_pct":2.4,"worst_case_pct":-5.8,"var95_pct":-3.1,"cvar95_pct":-4.4,
            "diversification_ratio":1.35,"by_market":{"psx":45.0,"fx":30.0,"crypto":25.0},"by_sector":{"Commercial Banks":14.2},"by_horizon":{"short":30.0,"medium":50.0,"long":20.0}},
   "correlation":{"ids":["PSX:DEMOA"],"matrix":[[1.0]]},
   "stress":[{"name":"KSE-100 falls 10%","pnl_pct":-3.4,"detail":"Uses each holding's beta to KSE-100"}]}},
 "notes":["Sizes assume every stop is hit at its level; gaps can be worse."]}
```

`risk_pct` is the suggested loss if the stop is hit, in percent of equity; `weight_pct` the position value as percent of equity
at `equity_reference` (the app recomputes both for the user's own equity and risk setting).

### calibration.json

```json
{"generated_at":"...","period":["2021-02-11","2026-10-13"],
 "markets":{"psx":{"horizons":{"medium":{
    "status":"unvalidated","calibrated":false,"n_trades":1438,"win":0.4124,"avg_r":0.1582,"hit1":0.4019,"hit2":0.2629,
    "buckets":[{"lo":30,"hi":40,"n":375,"win":0.36,"avg_r":0.003,"ci":[0.313,0.41]}],
    "mapping":[[0,0.4124],[5,0.4124]], "mapping_r":[[0,0.158]], "mapping_t1":[[0,0.402]], "mapping_t2":[[0,0.263]],
    "oos":{"n":576,"spearman":0.017,"p":0.28,"rho_ci":[-0.039,0.068],"top_half_avg_r":0.185,"bottom_half_avg_r":0.055,"passed":false},
    "eta_bars":{"t1":[9,22],"t2":[18,36],"empirical":true},
    "note":"Not validated (conviction did not rank newer trades reliably). Probabilities shown are pooled base rates; use conviction only as a screening rank.",
    "baseline":{"n":8706,"win":0.3704,"avg_r":0.0086},
    "edge_r":0.1255,"edge_se":0.0471,
    "edge":{"tested":true,"passed":true,"n":1438,"n_base":8706,"matched":1437,"instruments":64,"spans":20.5,"lag_days":98,"match_days":14,"df":19,
            "edge_r":0.1255,"se":0.0471,"ci":[0.0059,0.2451],"p":0.0077,"recent_r":0.1244,"plan_r":0.2942,"base_r":0.1687,"alpha":0.01,"level":0.98,"why":""},
    "close_basis_share":0.084}}}},
 "caveats":["..."]}
```

One pool per market and horizon (`psx|fx|crypto` x `short|medium|long`), made of every trade the plans would have taken in the stored history of that market.
Pooling is what gives enough trades to say anything; a single instrument rarely has them.

*Conviction to probability.* `status` is `calibrated` when the conviction-to-outcome mapping, fitted on the older 60% of the trades, ranked the newer 40% correctly
(`oos.passed`); `unvalidated` when it did not (every `mapping*` is then flat, the pooled base rate, and the note says so); `insufficient` below `n_trades`
200. `mapping` is win probability against conviction (pairs `[conviction, value]` on a grid of 5), `mapping_r` the expected result in R after costs,
`mapping_t1` and `mapping_t2` the probability of reaching each target before the stop. `buckets` always shows the observed results by conviction band.

*Edge against random entries* (`edge`). For every plan trade, the same exits (stops, targets, time stop) are applied to random entries (`baseline`: several independent
streams of them per instrument, same direction as the plan trade). The plan trade is compared, before costs, with the average of the random entries opened on its own
day or in the next `match_days` days, so the market's own moves cancel and only skill is left. `edge_r` is the average difference in R per trade; `plan_r` and `base_r` the
average results behind it. The uncertainty `se` allows for what makes trades dependent: trades opened within `lag_days` of each other share the same price moves
(Newey-West over calendar days) and the trades of one instrument share that instrument's luck (clustering by instrument). `p` is one-sided (t distribution, `df` =
the smaller of `instruments` and `spans`, less one) and `ci` the two-sided interval of level `level` = 1 - 2 `alpha`. `recent_r` is the same difference over the newest
40% of the trades. `passed` needs all of: `n` at least 200 and `matched` at least 200 (trades with three or more random entries around their day), `spans` (history
length in units of `lag_days`) at least 10, `edge_r` > 0 with `p` < `alpha`, and `recent_r` > 0. When `tested` is `false`, `why` says what was missing, for example a horizon
too long for the history ("the trades cover 4.4 stretches of 410 days (need 10)"). The 1-year horizon is untestable with five years of data and is therefore never actionable.

Validation on simulated markets (the real simulator, banked worlds): with nothing to find (100 stock-like, 100 crypto-like and 60 forex-like worlds, so 520 pools that were testable), `passed` at `alpha` 0.01 happened in none of them (a perfectly calibrated test would give about 5); at `alpha` 0.05 in 0% to 5% of worlds depending on market and horizon, 13 of 520 overall (the requirement that the newest 40% of trades agree makes it conservative). With a trend planted that gives the plan about +0.08 to +0.15 R per trade (before costs), `passed` at 0.01 in 25% to 60% of worlds (80% to 85% at 0.05); with a planted edge of about 0.01 to 0.02 R per trade it passed in none at 0.01. With five years of data, small edges cannot be told apart from luck by this or any other method.

An idea is actionable only when its pool has `edge.passed` and a positive expected result after costs, so a pool can beat random entries and still produce no
actionable idea because costs eat the difference.

`edge_r` and `edge_se` at pool level repeat `edge.edge_r` and `edge.se` when the test ran (otherwise the plain, optimistic comparison with all random entries).
`close_basis_share` is the share of trades tested against closing prices only because the instrument's high and low were approximated.

`caveats` lists what the numbers do not cover (survivorship bias, costs, intrabar order, approximated highs and lows).

### ledger.json

```json
{"generated_at":"...","stats":{"since":"2026-08-01","open":14,"closed":31,"win":0.55,"avg_r":0.38,"by_horizon":{"short":{"closed":12,"win":0.5,"avg_r":0.2}},"by_market":{}},
 "open":[{"id":"PSX:DEMOA","horizon":"medium","dir":"long","issued":"2026-09-01","entry":248.5,"stop":236.2,"target1":267.0,"target2":279.5,"conviction":78,"status":"pending|filled","last":251.0,"r_now":0.2}],
 "closed":[{"id":"...","horizon":"short","dir":"long","issued":"2026-08-03","closed":"2026-08-11","entry":10.0,"exit":11.2,"r":1.3,"reason":"target1|target2|stop|time|expired"}]}
```

Only actionable ideas of conviction 60 or more are recorded, once per instrument and horizon, and followed with the same rules as the backtest
(`pending`: the entry has not been reached; `filled`: in the trade, `r_now` is the open result; a closed line carries `exit`, `r` and `reason`).
Closed lines are kept for a year. The ledger is the only part of the output that cannot be recomputed from market data: it lives in the history store.

### macro.json

```json
{"generated_at":"...",
 "series":{"USDPKR":{"label":"USD/PKR","last":283.1,"asof":"2026-09-29","chg_1d":0.0,"chg_1w":0.1,"chg_1m":0.3,"spark":[283.0,...30]},
           "DXY":{...},"GOLD":{...},"BRENT":{...},"SPX":{...},"VIX":{...},"US10Y":{...}},
 "rates":{"as_of":"2025-12-15","stale":true,"policy_pct":{"USD":3.75,"PKR":10.5}},
 "pakistan":{"policy_rate":10.5,"cpi_yoy":4.1,"real_rate":6.4,"asof":"2026-08-31","note":null}}
```

Each `series` entry also has `unit` (`"index"`, `"percent"`, `"price"`). `rates.policy_pct` comes from the configuration (`rates.policy_rate_pct`), not from a feed:
`rates.as_of` is the date it was last reviewed and `stale` becomes `true` after 120 days. Forex carry and the Pakistan real rate use these values, so keep them current
(README, "Keeping rates current"). `pakistan` is read from the data sources when they answer; `asof` is the date of the observation, `note` says when it is a fallback.

### prices.json

`{"generated_at":"...","quotes":{"PSX:DEMOA":[250.3,0.8,"2026-09-29T11:00:00Z"],"FX:EURUSD":[1.0842,-0.1,"..."]}}` where each
value is `[price, chg_1d_pct, iso_timestamp]`. The app overlays these on ledger positions and watchlists to show live-ish P/L
and to tell when a stop or target level has been crossed.

While the app is open and **Live prices** is on, the browser replaces entries of this table in memory with quotes from TradingView's public screener (same shape; the timestamp is the quote time, 15 minutes behind for PSX). The file itself is unchanged, and the published value stays the base for a sanity check (see `docs/DATA_SOURCES.md`, "Live prices in the browser").

### bargains.json

Pakistani shares priced far below a deliberately conservative fair value ("a dollar for fifty cents"). Built from the stored fundamentals and prices, so it
needs no extra source. It covers shares only (`scope` says why forex and crypto have no fair value), skips funds and real estate trusts, and is a screen, not a signal:
nothing in it is back-tested (free sources have no point-in-time fundamentals to test it on) and it feeds nothing else. Absent from `meta.files` when no Pakistani data was built.

```json
{"generated_at":"...","asof":"2026-10-30","stale_days":2,
 "tiers":[{"min_mos":50.0,"max_cents":50.0,"label":"50 cents on the dollar or less","name":"A dollar for fifty cents"},
          {"min_mos":35.0,"max_cents":65.0,"label":"51 to 65 cents on the dollar","name":"35% or more below fair value"}],
 "counts":{"screened":466,"valued":208,"picks":3,"by_tier":{"50":0,"35":2,"20":1},"excluded":12},
 "picks":[{
   "id":"PSX:DEMOA","sym":"DEMOA","name":"Demo Ltd","sector":"Cement","px":14.88,"px_asof":"2026-10-30",
   "fair":27.18,"low":26.4,"high":33.0,"mos_pct":45.2,"cents":55,"upside_pct":82.6,"tier":35.0,
   "target1":21.03,"target2":27.18,"review_below":11.16,"horizon":"12 to 36 months","horizon_months":[12,36],
   "models":[{"name":"Earnings power","value":27.18,"note":"profit 4.62 a share / 17% required return, no growth"},
             {"name":"Peer P/E","value":33.0,"note":"..."},{"name":"Justified P/B","value":26.4,"note":"..."}],
   "pe":2.48,"pe_peer":7.4,"pb":0.48,"roe":21.6,"roe_derived":false,"dy":null,"eps":5.99,"eps_norm":4.62,"bvps":30.8,"eps_growth_pct":84.7,
   "mcap":2.5e9,"adv":7.2e6,"free_float_pct":26.7,"chg1m":0.2,"chg3m":-1.3,"chg1y":-17.3,"d200":-4.3,"lo52d":20.7,"hi52d":-24.8,
   "why":"Priced at 55 cents on the dollar: PKR 14.88 against a conservative fair value of PKR 27.18. ...",
   "risks":["Pays no dividend: you are only rewarded if the price catches up with value"]}],
 "excluded":[{"id":"PSX:DEMOB","sym":"DEMOB","...":"the same facts as a pick down to hi52d, with tier null",
              "reasons":["A P/E of 0.4 is too low to believe: it is usually a one-off gain or a data error"]}],
 "method":{"required_return_pct":17.0,"growth_pct":3.0,"risk_free_pct":11.0,"equity_premium_pct":6.0,
           "models":[{"name":"Earnings power","text":"..."}],"horizon_months":[12,36],"review_drop_pct":25.0,"max_position_pct":5.0,"watch_min_mos_pct":35.0,
           "checks":{"min_mcap":2e9,"min_adv":5e6,"min_free_float_pct":10.0,"min_pe":1.5,"roe_outlier_pct":60.0,"max_eps_jump_pct":300.0,
                     "max_drop_1m_pct":20.0,"max_drop_3m_pct":35.0,"max_debt_to_equity":2.5}},
 "scope":{"psx":"...","fx":"...","crypto":"..."},
 "notes":["3 funds and real estate trusts were not valued: ..."],
 "caveats":["Fair values are estimates from reported profit and book value, ..."]}
```

*Fair value* is the middle one (never the average) of three yardsticks, each chosen to be on the low side: **earnings power** (profit per share, normalised, divided by the
required return, no growth), **peer P/E** (the same profit times the sector's median P/E, capped) and **justified P/B** (book value times (ROE - g) / (r - g), with ROE capped at 30%).
Profit is normalised before use: a rise is averaged with last year's, and a rebound of 100% or more counts for half, because it may be a recovery from a loss or a one-off. The required
return `r` is the risk-free rate plus the equity premium times the share's beta, held between 1 and 1.6 (a quiet share is not given a lower hurdle than the market). The return on equity
credited to a share never exceeds what its profit actually earns on book value. `low` and `high` are the lowest and the highest yardstick.

*Reading the numbers.* `mos_pct` is how far the price is below fair value, `cents` the price as cents on the dollar of fair value (`round(px / fair * 100)`), `upside_pct` the gain if the price reaches fair
value. `tier` is the deepest tier in `tiers` whose `min_mos` the discount reaches. `target1` is halfway to fair value, `target2` fair value, `review_below` the price at which the accounts should be re-read
(`review_drop_pct` under the purchase price). `horizon` is a typical wait for the gap to close, an assumption and not a forecast. `roe_derived` is true when the return on equity was
computed from profit and book value because the feed gave none.

*What is listed.* A share is a **pick** only when all three yardsticks put its value above the price, its discount reaches the lowest tier, and every hard check passes: P/E at least `min_pe`, price at least
`min_pb` of book value, ROE below `roe_outlier_pct`, profit growth below `max_eps_jump_pct`, market value at least `min_mcap`, average daily value traded at least `min_adv`, free float at least `min_free_float_pct`
(when reported), no fall of `max_drop_1m_pct` in a month or `max_drop_3m_pct` in three, debt to equity at most `max_debt_to_equity` (not applied to lenders, ignored when the feed has no figure), the price within
`max_price_gap` of both the price implied by the reported ratios and the last stored close, a trade within `max_stale_days` and a known profit history. A share at least `watch_min_mos_pct` below fair value that fails
any of them is an **excluded** row with its `reasons`, so a data error or a value trap is shown for what it is instead of hidden. `risks` on a pick are soft warnings that do not keep it off the list (no dividend,
a small company, thin trading, heavy debt, a profit that rebounded or sits near a cycle peak, yardsticks that disagree widely ...).

`counts` cover everything that qualified: `picks` and `by_tier` the shares that pass every check, `excluded` the cheap shares that fail one, `valued` those for which a fair value could be computed and
`screened` every Pakistani share that has reported fundamentals. `picks` and `excluded` are cut to `bargains.max_list` (25) and `bargains.max_excluded` (20) rows, deepest discount first (picks: best tier first), and a note says so when the cut bites.
`stale_days` is how many days old the latest Pakistani price is; above three, a note says every discount is measured against an old price. Every threshold is a fixed rule in `default_config.yml`
(`bargains:`), not fitted to data.

### bargains.json: `record`

The live record of the Bargains screen, kept in the history store (`state/bargains_record.json`; it cannot be recomputed from market data) and shown under `record`.
Every share listed on a run is logged once, the day it first passes every check, at the price on its card, and is followed from then on whether or not it stays on the list.
A record closes when a close reaches the fair value it was listed with (`reason: "fair_value"`) or when the longest typical wait (`horizon_months`, 36 months) has passed
(`"time"`); the same share is logged again only after `bargains.record_cooldown_days` (90). Stored prices are rescaled when a bonus issue or split happens, so every listing price and
target is rescaled by the same factor, read off the stored close of the listing day against the close it had when the share was logged; ratios within 0.2% of one are rounding.
Bars dated after `asof` are not read.

```json
{"since":"2026-10-30","asof":"2026-10-30","verdict":"early","min_shares":20,
 "counts":{"tracked":3,"open":3,"closed":0,"listed_now":3,"reached_fair_value":0,"below_review":0},"oldest_days":0,
 "horizons":[{"days":90,"n":0,"ready":false,"ret_mean":null,"ret_median":null,"index_mean":null,"typical_mean":null,"excess_index_mean":null,"excess_typical_mean":null,
              "ahead_index":0,"ahead_index_of":0,"ahead_typical":0,"ahead_typical_of":0,"reached_t1":0,"reached_t2":0,"below_review":0}],
 "rows":[{"id":"PSX:KOHE","sym":"KOHE","name":"...","sector":"...","listed":"2026-10-30","cents":55,"status":"open","reason":null,"closed":null,"listed_now":true,
          "t1_date":null,"t2_date":null,"review_date":null,"days":0,"px":14.88,"last":14.88,"fair":27.18,"target1":21.03,"target2":27.18,"review_below":11.16,
          "ret_pct":0.0,"index_pct":0.0,"typical_pct":0.0,"excess_index_pct":0.0,"excess_typical_pct":0.0,"gap_closed_pct":0.0}],
 "caveats":["..."]}
```

`rows` are newest first. `ret_pct` is the price change since the listing day (to the close of the record when it has closed), adjusted for bonus issues, splits and dividends, in percent. `index_pct` is the KSE-100
over the same days and `typical_pct` the median return of the liquid shares (average daily value traded at least `universe.psx.min_adv_value`, at least 30 of them with a price at both ends, else `null`) over the
same days; the second is the fairer yardstick because stored prices are dividend-adjusted and the index is not. `gap_closed_pct` is the share of the way from the listing price to fair value (100 = reached).
`t1_date`, `t2_date` and `review_date` are the first closes at the first target, at fair value and at or below the re-read price; once seen they are never taken back.

`horizons` read the shares at fixed ages (`bargains.record_horizons_days`: 90, 180, 365) so that shares listed at different times are comparable: `n` shares have been followed that long, `ret_*` is their
return over their first `days` days, `index_mean`/`typical_mean` the yardsticks over the same days, `ahead_*` how many beat each of them (`_of` of how many could be compared), `reached_t1`/`reached_t2`/`below_review`
how many touched each level within that time. An age is `ready` only when `n >= min_shares` (`bargains.record_min_shares`, 20); `verdict` is `none` (nothing logged), `early` (no age ready) or `readable`.
Shares listed in the same weeks share the same market moves, so a ready age still says little when they were all listed together.

### flows.json

Where money has been entering and leaving Pakistani sectors, and whether that has predicted anything. Pakistan only. **Everything is measured from daily price and volume**:
the traded value of a day (close x volume) counts as buying when the share's close rose and as selling when it fell (a tick rule). It is not investor-category data (foreign,
mutual fund, bank, individual, ...): those National Clearing Company tables are behind a bot check this app does not get past, and `investor` says so.

```json
{
  "generated_at": "2026-10-30T12:00:00Z", "asof": "2026-10-30", "ready": true,
  "windows": {"fast": 7, "slow": 30},
  "states": {"entering": "Entering", "turning_in": "Turning in", "neutral": "Neutral", "fading": "Fading", "leaving": "Leaving"},
  "investor": {"available": false, "note": "These flows are measured from price and volume. ..."},
  "market": {"n": 165, "pressure7": 30.5, "pressure30": 3.5, "ret7": 1.6, "ret30": 2.2, "turnover": 0.88, "value7": 21752.0},
  "regime": { <the PSX regime object of overview.markets.psx> }, "macro": {"usd_pkr": 283.1, "policy_rate_pk": 10.5, "dxy": null, "gold": null, "brent": null, "vix": null},
  "sectors": [{"name":"Fertilizer","n":4,"thin":true,"top":["FFC","EFERT","FATIMA"],"adv":373163082.0,
               "pressure7":71.9,"pressure30":31.1,"rel7":41.3,"rel30":27.6,"z7":1.98,"z30":1.34,"score":1.66,"net7":5277.0,"net30":4306.0,
               "ret7":1.7,"ret30":-3.8,"rel_ret30":-5.9,"breadth30":50.0,"turnover":2.17,"state":"entering"}, ...],
  "candidates": [{"id":"PSX:TREET","sym":"TREET","name":"Treet Corporation Limited","sector":"Food & Personal Care Products","sector_state":"entering",
                  "accumulation":true,"fundamentals":true,"interest":true,"pillars":3,"bargain":false,"pressure7":77.5,"pressure30":41.3,"turnover":1.38,
                  "chg30":5.9,"eps_growth":39.0,"roe":10.0,"pe":10.1,"adv":73570293.0,"why":["30-day buying pressure +41% ...", "..."]}, ...],
  "report": {"week":"2026-W44","asof":"2026-10-30","entering":[...],"leaving":[...],"turning_in":[...],"fading":[...],"beneficiaries":["PSX:TREET", ...],
             "lines":["Money is entering: ...", "..."],"changes":[{"sector":"Fertilizer","from":"neutral","to":"entering"}]},
  "weeks": [{"week":"2026-W44","asof":"2026-10-30","entering":[...],"leaving":[...],"turning_in":[...],"fading":[...]}, ...],
  "live": {"weeks":1,"horizons":{"5":{"n":0,"mean_spread":null,"hit":null},"21":{"n":0,"mean_spread":null,"hit":null}},"rows":[{"week":"2026-W44","spread5":0.4,"spread21":null}]},
  "backtest": { ... see below ... },
  "counts": {"sectors":21,"shares":165,"candidates":25,"entering":3,"leaving":3},
  "thresholds": {"state_z":0.5,"min_members":3,"min_rvol":1.25,"min_eps_growth_pct":10.0,"max_chase_pct":25.0}
}
```

When there is too little history (fewer than 3 shares with 30 bars, or fewer than 4 sectors with enough liquid shares) the file is `{"ready": false, "note": ...}` with the same `states` and
`investor` and the page says why instead of showing anything.

`sectors`: only liquid shares (`min_adv`) with a known sector count, and only sectors with at least `flows.min_sector_members` (3) of them; `thin` marks fewer than `flows.thin_members` (5).
`pressure7` / `pressure30` are net signed traded value divided by total traded value over the last 7 / 30 calendar days, in percent (-100 to +100). `rel7` / `rel30` subtract the whole liquid
market's pressure. `z7` / `z30` compare each sector with the other sectors (cross-sector z-scores); `score` is their average. `state`: `entering` (both z at least `flows.state_z`, 0.5), `leaving` (both at most
minus that), `turning_in` / `fading` (the 7-day z alone is at least / at most that), otherwise `neutral`. `net7` / `net30` are signed traded value in PKR million, `ret*` the sector's average price change in
percent, `rel_ret30` that minus the market's, `breadth30` the share of the sector's shares that rose, `turnover` the last 7 days' traded value against its 90-day mean. Rows are best score first.

`candidates` are liquid shares passing at least two of three tests (`flows.max_candidates` of them, most tests first, then entering sectors first): `accumulation` (30-day pressure in the top
`flows.accumulation_top_pct` of liquid shares, 7-day not negative, price not up more than `flows.max_chase_pct` in 30 days), `fundamentals` (profit per share positive and up at least
`flows.min_eps_growth_pct` on a year earlier, margin not negative) and `interest` (turnover at least `flows.min_rvol` times its 90-day norm: a **stand-in** for institutional participation, not a measure of it).
`bargain` marks a share that is also on the Bargains list.

`weeks` / `live`: the weekly archive kept in the history store (`state/flows_weekly.json`, one entry per ISO week, the last 104 weeks; it cannot be recomputed). Each refresh replaces the current week's entry
and the first run of a new week adds one. `live` scores each archived week once 5 and 21 trading days have passed: the average relative return of the sectors it called entering minus those it called leaving.
`mean_spread` and `hit` (share of weeks the spread was positive) are in percent; `rows` (the last 26 scored weeks) hold `spread5` / `spread21`, absent until scored. Nothing is reconstructed after the fact.

`backtest`: does the 7- or 30-day measure rank which sectors do better afterwards? Every fifth trading day from 100 calendar days into the history, using only data to that day, sectors are ranked by
the measure and compared with their return over the next 5, 10 and 21 trading days relative to the market. Each test gives `n` (anchors), `ic` (average rank correlation), `t` (Newey-West t-statistic, lag covering
the overlap), `spread` / `spread_t` (best third of sectors, best fifth of shares, minus the worst, in percent, before costs), `hit` and its own `verdict` (`supported`, `reversed` or `none`). Eleven tests: nine sector
tests (7-day, 30-day and both together, at three look-aheads) and two single-share tests. **Two were fixed before looking** (`primary: true`: 7-day against the next 5 days, 30-day against the next 21) and need
`|t| >= flows.primary_t` (2.5); the others need `flows.other_t` (3.0) because with eleven tests a few look good by chance. The overall `verdict` reads only the two: `supported` (both), `partial` (one),
`reversed`, `not_shown` (neither) or `too_short` (fewer than `flows.min_anchors`, 52, anchors). `headline`, `sector_line` and `stock_lines` say it in words, `notes` lists the limits (today's liquid names only, adjusted
prices, no trading costs).

### risk.json

The shared half of the Risk Desk (see `docs/DESK.md`). Written whenever PSX and USD/PKR history exist; without them it is `{"version":1,"ready":false,"note":"..."}` and the screen says why. It holds no one's holdings. Returns and volatilities are in percent, covariances per trading day.

| Key | Meaning |
|---|---|
| `ready`, `generated_at`, `asof` | whether the model could be fitted; build time; date of the last price used |
| `model` | `n_shares`, `n_factors`, `from`, `to`, `trading_days` (per year), `half_life_days`, `horizon_days` (the return span used to fit), `min_adv_value`, `benchmark`, and `quality` (`median_r2`, `model_vs_realised_vol`, `shares_full_history`) |
| `factors` | `names` (market, rupee, then one per sector), `kinds`, `vol_ann`, and two covariance matrices: `cov` (recent days weigh more) and `cov_stress` (all history, used to move other factors when one is shocked) |
| `market` | the KSE-100 itself: years of data, current and one-year volatility and their ratio, the worst 1-day, 5-day, 21-day and 63-day falls, how often 10% falls in a month have happened, the drawdown from the high, its last level and returns over the windows |
| `shares[]` | one per modelled PSX share: `id`, `sym`, `name`, `sec`, `px`, `adv` (daily traded value, PKR), `mcap`, `pe`, `pb`, `dy`, `roe`, loadings `b` = [market, rupee, sector], `sf` (index of its sector factor, or -1), `iv` (its own daily risk, %), `vol` (total annual %), `r2`, `obs`, `bw` (its weight in the market proxy), responses to falls and rises of the market and of the rupee (`sm`, `sx`, `jm`, `jx`), the rate-shock inputs `rv` and `rs`, `ret` (returns over the seven windows) and `sig` (z-scores, volume, drawdown and stale-price signals for the Risk Radar) |
| `windows`, `fwin` | the seven return windows (1d, 1w, 1m, 3m, 6m, ytd, 1y) with their dates, and the market, rupee and sector factor returns over each, for explaining past performance |
| `bench` | the benchmark used for explaining performance: a market proxy built from every share in the model, weighted by free-float value with no share above 5%, as sector weights and sector returns per window, plus its total return. It is a proxy, not the official KSE-100 weights |
| `scen` | `presets` (ready-made shocks), `replays` (the worst past weeks, months and quarters with the actual market, rupee and sector moves), `rate` (the rate-shock assumption: valuation effect per point and sector offsets), `prop` (how a market shock carries to the rupee and back), `ranges` (limits on the scenario boxes) |
| `series` | the daily factor returns over the model window, for historical value at risk |
| `defaults` | default limits (`rules`), `liquidity.participation_pct` and `costs.round_trip_pct` |
| `events`, `events_asof`, `events_payouts_asof` | company filings for the Risk Radar, newest first, for the modelled shares: `{sym, date, kind, title, time?, doc?, on?, end?, pct?, since?, mkt?}`. `kind` is `results` (financial results out, last 30 days; `since` and `mkt` are percent moves of the share and of the market from the close before the announcement to the latest close), `board` (a board-meeting notice that is not marked other-than-financial-results, last 20 days; `on` is the meeting date when the title gives one), or `dividend`, `bonus`, `rights` (from the portal's payouts list: `date` is the announcement, `on` and `end` the first and last day the share transfer books close, `pct` the percent of face value; kept when announced in the last 30 days or when the books closed within the last 30 days or have not closed yet). `doc` is the PSX document number of the notice (`https://dps.psx.com.pk/download/document/<doc>.pdf`). `events_asof` and `events_payouts_asof` are the days each list was last read completely (`null` until it has run, in which case the Radar says it has no filings rather than implying none are due) |

## History store (not read by the app)

Between runs the pipeline keeps price history and small state files in a store directory (`--store`, default `store/`; on GitHub it is the single commit of the
`data` branch): `bars_<market>.csv.gz` (columns `id,date,open,high,low,close,volume,approx_hl`) and `state/<name>.json` (the ledger, the Bargains live record `bargains_record`, the weekly Money Flows archive `flows_weekly`, the Risk Radar's company filings `psx_events`, backfill progress, node pins).
With a passphrase every store file is sealed: `bars_psx.csv.gz.enc`, `state/ledger.json.enc`, AES-256-GCM, key = PBKDF2-HMAC-SHA256 of the passphrase with its own
salt (different from the site's key, so the browser never holds the key to the history), same `iv || ciphertext+tag` layout, gzip inside for JSON state and none for the
bars (already gzip). The pipeline never writes a plain copy beside a sealed file; opening a sealed store without the passphrase, or with a wrong one, stops the run with an
error instead of starting again from empty history. A plain store is sealed the next time it is written with a passphrase.

## Screens and where their data comes from

| Screen | Files |
|---|---|
| Command Center | overview (+ meta for freshness) |
| Ideas | ideas (+ instruments for filters/sparklines, prices for live price) |
| Screener | instruments |
| Bargains | bargains (+ meta for freshness, user settings from localStorage for the position cap) |
| Money Flows | flows (+ meta for freshness) |
| Risk Desk | risk, instruments (names, prices), prices (live), the person's holdings from localStorage |
| Instrument | detail (+ prices) |
| Portfolio | portfolio, ideas, user settings from localStorage |
| Markets | overview (sectors, strength, heat), macro |
| Evidence (track record and calibration) | ledger, calibration |
| Data health | meta |
