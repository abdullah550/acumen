import test from 'node:test';
import assert from 'node:assert/strict';
import { R as R0, shares as shares0 } from './desk-fixture.mjs';
import * as E from '../src/lib/desk/engine.js';
import * as A from '../src/lib/desk/attribution.js';

const near = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const sum = (o) => o.mkt + o.fx + o.sec + o.own;

/* five trading days of factor moves in basis points (market, rupee, banks beyond the market) and four shares with the window returns written down */
const dates = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
const fbp = [[100, -100, 200, 0, 100], [0, 50, 0, 0, -50], [50, 50, -100, 0, 0]];
const RET = { AAA: [1.0, 5.0], BBB: [0.0, 2.0], CCC: [-2.0, 4.0], DDD: [0.5, 1.0] };
const shares = shares0.map(s => ({ ...s, ret: RET[s.sym] }));
const R = {
  ...R0, shares,
  series: { dates, f: fbp },
  windows: { keys: ['1d', '1w'], labels: { '1d': '1 day', '1w': '1 week' }, dates: { '1d': ['2026-11-05', '2026-11-06'], '1w': ['2026-11-01', '2026-11-06'] } },
  bench: { label: 'proxy', w: { Banks: 50, Cement: 30, Food: 20 }, ret: { '1d': { Banks: 1, Cement: -1, Food: 0 }, '1w': { Banks: 4, Cement: 2, Food: -1 } }, total: { '1d': 0.2, '1w': 2.4 } },
};
const model = E.indexModel(R);
const grow = (k, from) => (dates.reduce((g, d, t) => (d > from ? g * (1 + fbp[k][t] / 1e4) : g), 1) - 1) * 100;

const lots = [
  { id: 'a', sym: 'AAA', qty: 1000, cost: 90, date: '2025-01-10' },
  { id: 'b', sym: 'BBB', qty: 300, cost: 210, date: '2026-11-04' },
  { id: 'c', sym: 'CCC', qty: 2000, cost: 40, date: null },
  { id: 'd', sym: 'DDD', qty: 100, cost: 380, date: '2024-01-02' },
];
const cash = 100000;

test('the moves of the factors are the daily moves compounded after the date', () => {
  const mv = A.factorMoves(model, '2026-11-01');
  near(mv.f[0], grow(0, '2026-11-01'), 1e-9); near(mv.f[0], 3.009698, 1e-6);
  near(mv.f[1], grow(1, '2026-11-01'), 1e-9);
  assert.equal(mv.days, 5); assert.equal(mv.covered, false, 'a date before the series begins is only partly covered (the first day’s move runs from the close before it)');
  assert.equal(A.factorMoves(model, '2026-11-02').covered, true); assert.equal(A.factorMoves(model, '2026-11-02').days, 4);
  near(A.factorMoves(model, '2026-11-04').f[0], 1.0, 1e-9, 'only the last two days: 0% and +1%');
  assert.equal(A.factorMoves(model, '2026-11-06').days, 0);
  near(A.factorMoves(model, '2026-11-06').f[0], 0, 1e-12);
});

test('over a week the four parts add up to each holding’s contribution and to the portfolio’s return', () => {
  const att = A.windowAttribution({ model, lots, cash, key: '1w' });
  const pf = E.buildPortfolio(lots, cash, model);
  // held all week: value then = value now / (1 + return)
  const ccc = att.rows.find(r => r.sym === 'CCC');
  near(ccc.startVal, 2000 * 50 / 1.04, 1e-6); near(ccc.gain, 100000 - 100000 / 1.04, 1e-6);
  near(ccc.ret, 4, 1e-9);
  const aaa = att.rows.find(r => r.sym === 'AAA');
  near(aaa.startVal, 100000 / 1.05, 1e-6);
  // bought inside the week: counts from the day it was bought, at the price paid
  const bbb = att.rows.find(r => r.sym === 'BBB');
  assert.equal(bbb.bought, true);
  near(bbb.startVal, 300 * 210, 1e-9); near(bbb.gain, 300 * (200 - 210), 1e-9);
  near(bbb.parts.mkt, 300 * 210 * 0.9 * grow(0, '2026-11-04') / 100, 1e-6, 'the market part of BBB runs from its purchase date');
  near(bbb.parts.sec, 300 * 210 * 0.7 * grow(2, '2026-11-04') / 100, 1e-6);
  const nav0 = att.rows.reduce((a, r) => a + r.startVal, 0) + cash;
  near(att.nav0, nav0, 1e-6); near(att.nav1, pf.nav, 1e-6);
  near(att.ret, att.gain / nav0 * 100, 1e-9);
  for (const r of att.rows) { near(sum(r.points), r.contrib, 1e-9, `${r.sym} parts`); near(sum(r.parts), r.gain, 1e-6); }
  near(sum(att.points), att.ret, 1e-9, 'the parts of the portfolio add to its return');
  near(att.rows.reduce((a, r) => a + r.startW, 0) + cash / nav0, 1, 1e-12, 'start weights add to one');
  // the market part of a share held all week is its sensitivity to the market times the market's move (here taken from the series: no published moves in this data)
  near(ccc.parts.mkt, ccc.startVal * 1.2 * grow(0, '2026-11-01') / 100, 1e-6);
  near(ccc.parts.fx, ccc.startVal * -0.2 * grow(1, '2026-11-01') / 100, 1e-6);
  assert.equal(ccc.parts.sec, 0, 'a share with no sector link has no sector part');
});

test('the published window moves, where the data has them, are the ones used', () => {
  const Rp = { ...R, fwin: { '1w': { mkt: 5, fx: 1, sec: { Banks: 2 } } } };
  const m = E.indexModel(Rp);
  const att = A.windowAttribution({ model: m, lots: [{ id: 'a', sym: 'AAA', qty: 1000, cost: 90, date: '2025-01-10' }], cash: 0, key: '1w' });
  const aaa = att.rows[0];
  near(aaa.parts.mkt, aaa.startVal * 1.0 * 5 / 100, 1e-6);
  near(aaa.parts.fx, aaa.startVal * -0.1 * 1 / 100, 1e-6);
  near(aaa.parts.sec, aaa.startVal * 0.8 * 2 / 100, 1e-6);
  near(sum(aaa.parts), aaa.gain, 1e-6);
});

test('a share with no history for the window is left out of the split and named', () => {
  const sh = shares.map(s => (s.sym === 'DDD' ? { ...s, ret: [null, null] } : s));
  const m = E.indexModel({ ...R, shares: sh });
  const att = A.windowAttribution({ model: m, lots, cash, key: '1w' });
  assert.deepEqual(att.missing, ['DDD']);
  const ddd = att.rows.find(r => r.sym === 'DDD');
  assert.equal(ddd.noHistory, true); near(ddd.gain, 0); near(ddd.startVal, 100 * 400, 1e-9);
  near(sum(att.points), att.ret, 1e-9);
  assert.equal(A.windowAttribution({ model, lots, cash, key: '5y' }), null);
  assert.equal(A.windowAttribution({ model, lots: [], cash: 1000, key: '1w' }), null);
});

test('against the market proxy, the gap splits exactly into sector weights, share picking and the two together', () => {
  const att = A.windowAttribution({ model, lots, cash, key: '1w' });
  const bf = A.brinson(att, R);
  // the proxy’s own return from its sector weights and returns: 0.5*4 + 0.3*2 + 0.2*-1
  near(bf.bench, 0.5 * 4 + 0.3 * 2 + 0.2 * -1, 1e-9); near(bf.bench, 2.4, 1e-9);
  near(bf.portfolio, att.ret, 1e-12); near(bf.active, att.ret - 2.4, 1e-9);
  near(bf.alloc + bf.pick + bf.both, bf.active, 1e-9, 'the three effects add to the gap');
  near(bf.lines.reduce((a, l) => a + l.total, 0), bf.active, 1e-9);
  const banks = bf.lines.find(l => l.sector === 'Banks');
  const wp = att.rows.filter(r => r.sector === 'Banks').reduce((a, r) => a + r.startVal, 0) / att.nav0;
  near(banks.wp, wp, 1e-12);
  const rp = att.rows.filter(r => r.sector === 'Banks').reduce((a, r) => a + r.gain, 0) / att.rows.filter(r => r.sector === 'Banks').reduce((a, r) => a + r.startVal, 0) * 100;
  near(banks.rp, rp, 1e-9);
  near(banks.alloc, (wp - 0.5) * (4 - 2.4), 1e-9); near(banks.pick, 0.5 * (rp - 4), 1e-9); near(banks.both, (wp - 0.5) * (rp - 4), 1e-9);
  // cash is a row of its own that costs a little whenever the proxy rose
  const c = bf.lines.find(l => l.cash);
  near(c.wp, cash / att.nav0, 1e-12); near(c.alloc, c.wp * -2.4, 1e-9);
  near(bf.cashEffect, c.alloc, 1e-12);
  // holding exactly the proxy's weights and returns leaves nothing to explain
  const same = { key: '1w', nav0: 100, cash: 0, ret: 2.4, rows: [
    { sym: 'X', sector: 'Banks', startVal: 50, gain: 2 }, { sym: 'Y', sector: 'Cement', startVal: 30, gain: 0.6 }, { sym: 'Z', sector: 'Food', startVal: 20, gain: -0.2 }] };
  const none = A.brinson(same, R);
  near(none.active, 0, 1e-9); near(none.alloc, 0, 1e-9); near(none.pick, 0, 1e-9); near(none.both, 0, 1e-9);
  // a sector the proxy has and the portfolio does not is an allocation cost or gain only
  const part = A.brinson({ ...same, nav0: 100, rows: [{ sym: 'X', sector: 'Banks', startVal: 100, gain: 4 }], ret: 4 }, R);
  const cem = part.lines.find(l => l.sector === 'Cement');
  near(cem.wp, 0); near(cem.pick, 0); near(cem.both, 0); near(cem.alloc, (0 - 0.3) * (2 - 2.4), 1e-9);
  near(part.alloc + part.pick + part.both, part.active, 1e-9);
  assert.equal(A.brinson(att, { ...R, bench: null }), null);
});

test('since purchase, each lot’s gain is split from its own date and the parts add to the gain', () => {
  const sn = A.sinceAttribution({ model, lots, cash });
  const pf = E.buildPortfolio(lots, cash, model);
  const gain = lots.reduce((a, l) => a + l.qty * (pf.positions.find(p => p.sym === l.sym).px - l.cost), 0);
  near(sn.gain, gain, 1e-6);
  near(sn.cost, lots.reduce((a, l) => a + l.qty * l.cost, 0), 1e-9);
  near(sn.ret, gain / sn.cost * 100, 1e-9);
  const bbb = sn.rows.find(r => r.sym === 'BBB');
  near(bbb.gain, 300 * (200 - 210), 1e-9); near(bbb.pct, (200 / 210 - 1) * 100, 1e-9);
  near(bbb.parts.mkt, 300 * 210 * 0.9 * grow(0, '2026-11-04') / 100, 1e-6);
  near(sum(bbb.parts), bbb.gain, 1e-6);
  assert.equal(bbb.unsplit, 0);
  // no date, or bought before the factor history begins: the gain cannot be split and is shown apart
  const ccc = sn.rows.find(r => r.sym === 'CCC'); const aaa = sn.rows.find(r => r.sym === 'AAA');
  near(ccc.unsplit, 2000 * 10, 1e-9); near(sum(ccc.parts), 0, 1e-12);
  near(aaa.unsplit, 1000 * 10, 1e-9);
  near(sum(sn.parts) + sn.unsplit, sn.gain, 1e-6, 'split and unsplit add to the whole');
  assert.equal(A.sinceAttribution({ model, lots: [], cash }), null);
});

test('a lot with no cost is left out of the gain and counted, and a share with no cost at all is listed last', () => {
  const l2 = [...lots, { id: 'e', sym: 'AAA', qty: 50, cost: null, date: null }, { id: 'f', sym: 'DDD', qty: 100, cost: null, date: null }].filter(l => !(l.sym === 'DDD' && l.id === 'd'));
  const sn = A.sinceAttribution({ model, lots: l2, cash });
  assert.equal(sn.skipped, 2);
  const ddd = sn.rows[sn.rows.length - 1];
  assert.equal(ddd.sym, 'DDD'); assert.equal(ddd.gain, null); assert.equal(ddd.cost, null);
  const aaa = sn.rows.find(r => r.sym === 'AAA');
  near(aaa.gain, 1000 * (100 - 90), 1e-9, 'the lot without a cost adds nothing to the gain');
  assert.equal(aaa.noCost, 1);
  assert.ok(sn.rows.filter(r => r.gain != null).every((r, i, a) => i === 0 || Math.abs(a[i - 1].gain) >= Math.abs(r.gain)), 'biggest gain or loss first');
});
