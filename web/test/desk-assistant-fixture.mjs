/* The small round-number model of desk-fixture.mjs, completed with what the assistant reads besides the risk figures: the performance windows, a market proxy,
   the standard scenarios, the past periods and the market's own history. Five days of factor moves are written down so the attribution can be checked by hand. */
import { R as R0, shares as shares0 } from './desk-fixture.mjs';
import * as E from '../src/lib/desk/engine.js';

export const dates = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'];
const fbp = [[100, -100, 200, 0, 100], [0, 50, 0, 0, -50], [50, 50, -100, 0, 0]];
const KEYS = ['1d', '1w', '1m', '3m', '6m', 'ytd', '1y'];
const RET = { AAA: [1, 3, 6, 9, 12, 14, 20], BBB: [-0.5, 2, 4, 5, 8, 9, 11], CCC: [-2, -1, 2, 6, 7, 3, 5], DDD: [0.5, 1, 1.5, 2, 3, 4, 6] };

export const R = {
  ...R0,
  shares: shares0.map(s => ({ ...s, ret: RET[s.sym] })),
  series: { dates, f: fbp },
  market: { ...R0.market, px: 150000, ret: [-0.2, 0.4, 3, 1, 4, 6, 12], years: 5.1 },
  windows: {
    keys: KEYS,
    labels: { '1d': '1 day', '1w': '1 week', '1m': '1 month', '3m': '3 months', '6m': '6 months', ytd: 'This year', '1y': '1 year' },
    dates: { '1d': ['2026-10-29', '2026-10-30'], '1w': ['2026-10-23', '2026-10-30'], '1m': ['2026-09-30', '2026-10-30'], '3m': ['2026-07-30', '2026-10-30'], '6m': ['2026-04-30', '2026-10-30'], ytd: ['2025-12-31', '2026-10-30'], '1y': ['2025-10-30', '2026-10-30'] },
  },
  fwin: Object.fromEntries(KEYS.map((k, i) => [k, { mkt: [-0.2, 0.4, 3, 1, 4, 6, 12][i], fx: [0.1, 0.2, 0.5, 1, 2, 3, 5][i], sec: { Banks: [0.3, 0.2, 1, -1, 2, 1, 0][i] } }])),
  bench: {
    label: 'market proxy', w: { Banks: 50, Cement: 30, Food: 20 },
    ret: Object.fromEntries(KEYS.map((k, i) => [k, { Banks: [0.4, 1, 3, 4, 5, 8, 10][i], Cement: [-1, 0, 2, 3, 4, 5, 6][i], Food: [0.2, 1, 1, 2, 3, 3, 4][i] }])),
    total: Object.fromEntries(KEYS.map((k, i) => [k, [0.1, 0.7, 2.4, 3.3, 4.3, 5.9, 7.6][i]])),
  },
  scen: {
    rate: { valuation_pct_per_pp: 2.0, sector_pp: { Banks: 2.5 } },
    presets: [
      { id: 'crash10', label: 'Sharp sell-off', mkt: -10, fx: null, rate: 0, desc: 'The KSE-100 falls 10%.' },
      { id: 'crash20', label: 'Bear market', mkt: -20, fx: null, rate: 0, desc: 'The KSE-100 falls 20%.' },
      { id: 'crash35', label: 'Crash', mkt: -35, fx: null, rate: 0, desc: 'The KSE-100 falls 35%.' },
      { id: 'rate3', label: 'Rate shock', mkt: null, fx: null, rate: 3, desc: 'The policy rate rises 3 points.' },
      { id: 'rate-3', label: 'Rate cuts', mkt: null, fx: null, rate: -3, desc: 'The policy rate falls 3 points.' },
      { id: 'pkr10', label: 'Rupee slide', mkt: null, fx: 10, rate: 0, desc: 'USD/PKR rises 10%.' },
      { id: 'pkr25', label: 'Currency crisis', mkt: null, fx: 25, rate: 0, desc: 'USD/PKR rises 25%.' },
      { id: 'stag', label: 'Stagflation', mkt: -15, fx: 15, rate: 3, desc: 'Market -15%, USD/PKR +15% and the policy rate +3 points together.' },
      { id: 'rally', label: 'Relief rally', mkt: 15, fx: null, rate: 0, desc: 'The KSE-100 rises 15%.' },
    ],
    replays: [
      { id: 'w1', kind: 'market', days: 21, from: '2026-02-09', to: '2026-03-09', mkt: -15, fx: 2, sec: { Banks: -3 }, label: 'Worst month for the market' },
      { id: 'x1', kind: 'fx', days: 21, from: '2026-05-04', to: '2026-06-01', mkt: -3, fx: 12, sec: {}, label: 'Sharpest rupee fall' },
    ],
    ranges: { mkt: [-50, 30], fx: [-10, 50], rate: [-6, 8] },
  },
  defaults: { ...R0.defaults, costs: { round_trip_pct: 0.6 } },
};
export const model = E.indexModel(R);

/* four holdings: AAA and CCC are a quarter of the portfolio each (over the 10% position limit), BBB 15%, DDD 10%, and a quarter in cash */
export const lots = [
  { id: 'a', sym: 'AAA', qty: 1000, cost: 90, date: '2025-01-10' },
  { id: 'b', sym: 'BBB', qty: 300, cost: 210, date: '2026-10-28' },
  { id: 'c', sym: 'CCC', qty: 2000, cost: 40, date: null },
  { id: 'd', sym: 'DDD', qty: 100, cost: 380, date: '2024-01-02' },
];
export const cash = 100000;
export const inputs = { model, lots, cash, env: {}, today: '2026-10-30', now: '2026-10-30T09:00:00.000Z' };
export const MAP = { A: 'AAA', B: 'BBB', C: 'CCC', D: 'DDD' };
