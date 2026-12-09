/* The golden file: what the JavaScript engine computes for a handful of portfolios on the hand-checkable model, kept in tests/fixtures/desk_golden.json.

   The Python port (acumen/desk/portfolio.py) must reproduce every number in it (tests/test_desk_portfolio.py), and desk-golden.test.mjs requires the
   JavaScript engine to still produce them, so neither implementation can change on its own without a test failing.

   After an intended change to the engine or the rules:   node web/test/desk-golden.mjs --write   (then port the change to portfolio.py) */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../src/lib/desk/engine.js';
import * as Rules from '../src/lib/desk/rules.js';
import { R as BASE } from './desk-fixture.mjs';

export const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/desk_golden.json');

/* The fixture model plus two replays, so the reverse stress test has a worst rupee fall to compare with. */
export const MODEL = {
  ...BASE,
  scen: {
    ...BASE.scen,
    replays: [
      { id: 'fx-slide', kind: 'fx', days: 60, from: '2022-07-01', to: '2022-09-30', mkt: -4, fx: 18, sec: { Banks: -6, Cement: -3 }, label: 'Rupee slide' },
      { id: 'mkt-crash', kind: 'market', days: 21, from: '2020-02-20', to: '2020-03-20', mkt: -22, fx: 2, sec: { Banks: -25 }, label: 'Market crash' },
    ],
  },
};

export const SCENARIOS = [
  { mkt: -20, fx: null, rate: 0 },
  { mkt: null, fx: 15, rate: 0 },
  { mkt: -15, fx: 10, rate: 2 },
  { mkt: null, fx: null, rate: 3 },
  { mkt: 12, fx: -4, rate: -1.5 },
  { mkt: -10, fx: 0, rate: 0 },
  { mkt: null, fx: null, rate: 0 },
];

const DEFAULTS = BASE.defaults.rules;
const SPREAD = [
  { id: 'a1', sym: 'AAA', qty: 100000, cost: 90, date: '2025-03-10' },
  { id: 'a2', sym: 'AAA', qty: 50000, cost: 110, date: '2024-11-02' },
  { id: 'b1', sym: 'BBB', qty: 20000, cost: 180, date: '2026-01-15' },
  { id: 'c1', sym: 'CCC', qty: 150000, cost: 45, date: '2026-05-20' },
  { id: 'd1', sym: 'DDD', qty: 8000, cost: 390, date: '2025-12-01' },
];

export const CASES = [
  { name: 'typical: one big bank, breaches the default limits', inputs: { lots: SPREAD, cash: 750000, prices: {}, rows: {}, defaults: DEFAULTS, mine: {}, participation: 20 } },
  {
    name: 'a live price, a share the model lacks, an unknown share, untidy lots',
    inputs: {
      lots: [
        { id: 'x1', sym: 'aaa', qty: '40000', cost: '95.5', date: '2025-01-05' },
        { id: 'x2', sym: 'BBB', qty: 30000, cost: 'abc' },
        { id: 'x3', sym: 'CCC', qty: 0, cost: 50 },
        { id: 'x4', sym: 'DDD', qty: 5000, cost: -5, date: '2026-02-02' },
        { id: 'x5', sym: 'DDD', qty: 2500, cost: 400, date: '2025-02-02' },
        { id: 'x6', sym: 'YYY', qty: 100000, cost: 18 },
        { id: 'x7', sym: 'XXX', qty: 20000, cost: 70, date: '2026-03-03' },
        { id: 'x8', sym: 'ZZZ', qty: 5000, cost: 10 },
        { id: 'x9', sym: '', qty: 100, cost: 10 },
      ],
      cash: '250000',
      prices: { 'PSX:AAA': 120, 'PSX:CCC': 0, 'PSX:DDD': 410 },
      rows: { YYY: { id: 'PSX:YYY', sym: 'YYY', name: 'YYY Ltd', sec: 'Food', px: 20, adv: 0 }, XXX: { id: 'PSX:XXX', sym: 'XXX', px: 75, adv: 4e6 } },
      defaults: DEFAULTS, mine: {}, participation: 10,
    },
  },
  { name: 'nothing but cash', inputs: { lots: [], cash: 1000000, prices: {}, rows: {}, defaults: DEFAULTS, mine: {}, participation: 20 } },
  {
    name: 'the person’s own limits, a switched-off rule and excluded shares',
    inputs: {
      lots: SPREAD, cash: 3000000, prices: {}, rows: {}, defaults: DEFAULTS, participation: 35,
      mine: { limits: { max_position_pct: 60, max_sector_pct: 80, max_beta: 0.5, max_var_pct: null, min_positions: '3', max_days_to_sell: 0.01 }, off: { max_vol_pct: true, min_cash_pct: false }, blocked: ['ccc', 'zzz'] },
    },
  },
  { name: 'a single position and no cash', inputs: { lots: [{ id: 's1', sym: 'DDD', qty: 25000, cost: 380, date: '2026-04-04' }], cash: 0, prices: {}, rows: {}, defaults: DEFAULTS, mine: {}, participation: 20 } },
  { name: 'only unknown shares', inputs: { lots: [{ id: 'u1', sym: 'ZZZ', qty: 100, cost: 5 }], cash: -50, prices: {}, rows: {}, defaults: null, mine: null, participation: 20 } },
];

const position = p => ({ sym: p.sym, id: p.id, name: p.name ?? null, sec: p.sec, qty: p.qty, cost: p.cost, px: p.px, value: p.value, costValue: p.costValue, pl: p.pl, plPct: p.plPct, first: p.first, w: p.w });

export function runCase(R, c) {
  const { lots, cash, prices, rows, defaults, mine, participation } = c.inputs;
  const model = E.indexModel(R);
  const env = { priceOf: id => (id in prices ? prices[id] : null), rowOf: sym => rows[sym] || null };
  const pf = E.buildPortfolio(lots, cash, model, env);
  const rules = Rules.resolveLimits(defaults, mine);
  const risk = E.portfolioRisk(model, pf, { horizon: 1 });
  const risk10 = E.portfolioRisk(model, pf, { horizon: 10 });
  return {
    portfolio: { nav: pf.nav, cash: pf.cash, invested: pf.invested, cashW: pf.cashW, positions: pf.positions.map(position), unknown: pf.unknown },
    risk, risk10,
    stress: SCENARIOS.map(sc => E.stressTest(model, pf, sc)),
    stress5: E.stressTest(model, pf, SCENARIOS[0], { horizon: 5 }),
    replays: (R.scen.replays || []).map(rp => E.replayTest(model, pf, rp)),
    reverse: [10, 25].map(x => E.reverseStress(model, pf, x)),
    liquidity: [E.liquidity(pf, participation), E.liquidity(pf, 10, 0.5)],
    sectors: E.sectorWeights(pf),
    rules,
    evaluate: Rules.evaluate({ model, pf, rules, participation }),
    evaluateGiven: Rules.evaluate({ model, pf, rules, participation, risk: risk10, crash: 12.5 }),
  };
}

export function build(R = MODEL, cases = CASES) {
  return {
    about: 'Written by web/test/desk-golden.mjs from the JavaScript engine (web/src/lib/desk/engine.js and rules.js). Do not edit by hand: change the engine, run node web/test/desk-golden.mjs --write, and port the change to acumen/desk/portfolio.py.',
    model: R,
    scenarios: SCENARIOS,
    cases: cases.map(c => ({ name: c.name, inputs: c.inputs, expected: runCase(R, c) })),
  };
}

/* One case per line, so a change to the engine shows up as a readable diff. */
export function serialise(g) {
  return '{\n"about": ' + JSON.stringify(g.about) + ',\n"model": ' + JSON.stringify(g.model) + ',\n"scenarios": ' + JSON.stringify(g.scenarios) + ',\n"cases": [\n' + g.cases.map(c => JSON.stringify(c)).join(',\n') + '\n]\n}\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, serialise(build()));
    console.log(`wrote ${path.relative(process.cwd(), FILE)}`);
  } else console.log('usage: node web/test/desk-golden.mjs --write');
}
