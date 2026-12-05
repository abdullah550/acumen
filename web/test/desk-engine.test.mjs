import test from 'node:test';
import assert from 'node:assert/strict';
import { R, F, FS, shares, dot, full } from './desk-fixture.mjs';
import * as E from '../src/lib/desk/engine.js';
import * as U from '../src/lib/desk/rules.js';
import * as A from '../src/lib/desk/radar.js';

const model = E.indexModel(R);
const near = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const lots = [
  { id: 'l1', sym: 'AAA', qty: 1000, cost: 90, date: '2025-01-10' },
  { id: 'l2', sym: 'BBB', qty: 300, cost: 210 },
  { id: 'l3', sym: 'CCC', qty: 2000, cost: 40 },
  { id: 'l4', sym: 'DDD', qty: 100, cost: 380 },
];
const pf0 = () => E.buildPortfolio(lots, 100000, model);

test('lots of the same share are grouped, valued and weighted, and what cannot be valued is reported', () => {
  const pf = E.buildPortfolio([...lots, { id: 'x', sym: 'AAA', qty: 500, cost: 120 }, { id: 'y', sym: 'ZZZ', qty: 10, cost: 1 }, { id: 'z', sym: 'EEE', qty: 100, cost: 10 }], 50000, model,
    { priceOf: id => (id === 'PSX:BBB' ? 210 : null), rowOf: sym => (sym === 'EEE' ? { id: 'PSX:EEE', sym: 'EEE', name: 'E Ltd', sec: 'Food', px: 10, adv: 1e5 } : null) });
  const a = pf.positions.find(p => p.sym === 'AAA');
  assert.equal(a.qty, 1500); near(a.cost, (1000 * 90 + 500 * 120) / 1500); near(a.value, 1500 * 100);
  assert.equal(pf.positions.find(p => p.sym === 'BBB').px, 210, 'a live price replaces the model price');
  assert.deepEqual(pf.unknown.map(u => u.sym), ['ZZZ']);
  assert.ok(pf.positions.find(p => p.sym === 'EEE').s.synthetic);
  near(pf.positions.reduce((s, p) => s + p.w, 0) + pf.cashW, 1);
  assert.equal(pf.positions[0].sym, 'AAA', 'largest first');
});

test('portfolio variance from exposures equals the pairwise sum over the share covariances', () => {
  const pf = pf0();
  const rk = E.portfolioRisk(model, pf);
  const B = pf.positions.map(p => full(p.s));
  const cov = (i, j) => { let c = 0; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) c += B[i][k] * F[k][l] * B[j][l]; return c + (i === j ? pf.positions[i].s.iv ** 2 : 0); };
  let v = 0; for (let i = 0; i < B.length; i++) for (let j = 0; j < B.length; j++) v += pf.positions[i].w * pf.positions[j].w * cov(i, j);
  near(rk.sd, Math.sqrt(v), 1e-9, 'daily volatility');
  near(rk.vol, Math.sqrt(v) * Math.sqrt(250), 1e-9);
  near(rk.var95, 1.6449 * Math.sqrt(v), 1e-9);
  near(E.portfolioRisk(model, pf, { horizon: 10 }).var95, rk.var95 * Math.sqrt(10), 1e-9);
  near(rk.rc.reduce((a, b) => a + b, 0), 1, 1e-9, 'risk contributions add up');
  near(rk.split.market + rk.split.fx + rk.split.sector + rk.split.own, 1, 1e-9, 'sources of risk add up');
  const covMkt = pf.positions.reduce((s, p, i) => s + p.w * dot(B[i], F.map(r => r[0])), 0);
  near(rk.beta, covMkt / F[0][0], 1e-9, 'beta');
  assert.ok(rk.hist && rk.hist.var95 > 0 && rk.hist.days === 300);
  assert.ok(rk.divRatio > 1);
});

test('a single holding has all its risk in itself, and two identical holdings diversify only their own risk', () => {
  const one = E.buildPortfolio([{ id: 'a', sym: 'AAA', qty: 100, cost: 1 }], 0, model);
  const r1 = E.portfolioRisk(model, one);
  near(r1.rc[0], 1); near(r1.divRatio, 1, 1e-9); near(r1.effN, 1);
  const two = E.buildPortfolio([{ id: 'a', sym: 'AAA', qty: 100, cost: 1 }, { id: 'b', sym: 'BBB', qty: 50, cost: 1 }], 0, model);
  near(E.portfolioRisk(model, two).effN, 1 / (0.5 ** 2 + 0.5 ** 2), 1e-9);
  const empty = E.portfolioRisk(model, E.buildPortfolio([], 1000, model));
  assert.equal(empty.sd, 0); assert.equal(empty.hist, null);
});

test('pair correlations come from the factors alone and the closest pair is listed first', () => {
  const rk = E.portfolioRisk(model, pf0());
  assert.equal(rk.pairs.length, 6);
  assert.ok(rk.pairs[0].rho >= rk.pairs[5].rho);
  const ab = rk.pairs.find(p => p.a === 'AAA' && p.b === 'BBB');
  assert.ok(ab.rho > 0.5 && ab.rho < 1, 'two banks move together');
});

test('a market shock moves each share by its response, the rupee alone by its own, both together by the joint one, and rates by the assumptions', () => {
  const pf = pf0();
  const st = E.stressTest(model, pf, { mkt: -20, fx: null, rate: 0 });
  for (const r of st.rows) near(r.move, model.bySym.get(r.sym).sm * -20, 1e-9);
  near(st.pct, st.rows.reduce((a, r) => a + r.w * r.move, 0), 1e-9);
  near(st.pnl, st.pct / 100 * pf.nav, 1e-6);
  const fx = E.stressTest(model, pf, { mkt: null, fx: 10, rate: 0 });
  for (const r of fx.rows) near(r.move, model.bySym.get(r.sym).sx * 10, 1e-9);
  const both = E.stressTest(model, pf, { mkt: -20, fx: 10, rate: 0 });
  for (const r of both.rows) { const s = model.bySym.get(r.sym); near(r.move, s.jm * -20 + s.jx * 10, 1e-9); }
  const rate = E.stressTest(model, pf, { mkt: null, fx: null, rate: 3 });
  const a = rate.rows.find(r => r.sym === 'AAA'), c = rate.rows.find(r => r.sym === 'CCC');
  near(a.move, 3 * (-2 * 1 + 2.5), 1e-9); near(c.move, 3 * (-2 * 1 + 0), 1e-9);
  const none = E.stressTest(model, pf, { mkt: null, fx: null, rate: 0 });
  assert.equal(none.pnl, 0);
  assert.ok(st.band > 0 && Math.abs(E.stressTest(model, pf, { mkt: -20, fx: null, rate: 0 }, { horizon: 84 }).band / st.band - 2) < 1e-9, 'the band grows with the square root of the horizon');
  const secs = st.bySector.map(s => s.pnl);
  assert.deepEqual(secs, [...secs].sort((x, y) => x - y), 'worst sector first');
});

test('replaying a past window applies its factor returns to the current exposures', () => {
  const pf = pf0();
  const rp = { mkt: -10, fx: 3, sec: { Banks: -4 } };
  const out = E.replayTest(model, pf, rp);
  const aaa = out.rows.find(r => r.sym === 'AAA'), ccc = out.rows.find(r => r.sym === 'CCC');
  near(aaa.move, 1.0 * -10 + -0.1 * 3 + 0.8 * -4, 1e-9);
  near(ccc.move, 1.2 * -10 + -0.2 * 3, 1e-9, 'no sector factor: market and rupee only');
});

test('reverse stress finds the shock that costs exactly the loss asked for', () => {
  const pf = pf0();
  const rv = E.reverseStress(model, pf, 15);
  const back = E.stressTest(model, pf, { mkt: rv.market, fx: null, rate: 0 });
  near(back.pct, -15, 1e-9);
  const backFx = rv.fx == null ? null : E.stressTest(model, pf, { mkt: null, fx: rv.fx, rate: 0 });
  if (backFx) near(backFx.pct, -15, 1e-9);
  near(rv.marketVsWorst, Math.abs(rv.market) / 20, 1e-9);
  assert.ok(rv.marketVsWorst > 0, 'a ratio of sizes, never negative');
  assert.equal(rv.fxVsWorst, null, 'no rupee episode in the fixture to compare with');
  const withFx = E.indexModel({ ...R, scen: { ...R.scen, replays: [{ id: 'fx21-1', kind: 'fx', days: 21, from: '2023-01-09', to: '2023-02-06', mkt: 0.5, fx: 20, sec: {} }] } });
  const rv2 = E.reverseStress(withFx, E.buildPortfolio(lots, 100000, withFx), 15);
  if (rv2.fx != null) near(rv2.fxVsWorst, rv2.fx / 20, 1e-9);
});

test('days to sell follow value over the share of daily trading, and the buckets only grow', () => {
  const pf = pf0();
  const lq = E.liquidity(pf, 20);
  const c = lq.rows.find(r => r.sym === 'CCC');
  near(c.days, 2000 * 50 / (2e6 * 0.2), 1e-9);
  assert.equal(lq.worst, c.days);
  const pcts = lq.buckets.map(b => b.pct);
  assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b));
  assert.ok(pcts[pcts.length - 1] <= 100 + 1e-9);
  assert.ok(E.liquidity(pf, 20, 0.5).worst > lq.worst, 'halved volume, longer to sell');
});

/* ------------------------------------------------------------------ rules */
const rules = U.resolveLimits(R.defaults.rules, {});
test('limits start from the defaults and the person\'s own values win; a rule can be switched off', () => {
  const r = U.resolveLimits(R.defaults.rules, { limits: { max_position_pct: 15, max_beta: 'x' }, off: { max_cash_pct: true }, blocked: ['ccc'] });
  assert.equal(r.limits.max_position_pct, 15); assert.equal(r.limits.max_beta, 1.2); assert.deepEqual(r.blocked, ['CCC']); assert.ok(r.off.max_cash_pct);
});

test('status turns amber inside the warning band and red beyond the limit, for ceilings and for floors', () => {
  assert.equal(U.statusOf('max', 8, 10), 'ok'); assert.equal(U.statusOf('max', 9.5, 10), 'warn'); assert.equal(U.statusOf('max', 10.01, 10), 'breach');
  assert.equal(U.statusOf('min', 8, 5), 'ok'); assert.equal(U.statusOf('min', 5.3, 5), 'warn'); assert.equal(U.statusOf('min', 4.9, 5), 'breach');
  assert.equal(U.statusOf('max', NaN, 10), 'off');
});

test('the checks find the breaches that are there and list who causes them', () => {
  const pf = pf0();
  const ev = U.evaluate({ model, pf, rules });
  const by = Object.fromEntries(ev.results.map(r => [r.id, r]));
  assert.equal(ev.empty, false);
  assert.equal(by.max_position_pct.status, 'breach'); assert.ok(by.max_position_pct.items.some(i => i.label === 'AAA'));
  assert.equal(by.max_sector_pct.status, 'breach'); assert.equal(by.max_sector_pct.items[0].label, 'Banks');
  assert.equal(by.min_adv_value.status, 'ok', 'CCC trades 2M a day, above the 1M floor');
  const strict = U.evaluate({ model, pf, rules: U.resolveLimits(R.defaults.rules, { limits: { min_adv_value: 5e6 } }) }).results.find(r => r.id === 'min_adv_value');
  assert.equal(strict.status, 'breach'); assert.deepEqual(strict.items.map(i => i.label), ['CCC']); assert.equal(strict.at, 'CCC');
  near(by.min_cash_pct.value, pf.cashW * 100, 1e-9);
  assert.equal(by.blocked.status, 'ok');
  const blocked = U.evaluate({ model, pf, rules: U.resolveLimits(R.defaults.rules, { blocked: ['DDD'] }) });
  assert.equal(blocked.results.find(r => r.id === 'blocked').status, 'breach');
  const off = U.evaluate({ model, pf, rules: U.resolveLimits(R.defaults.rules, { off: { max_position_pct: true } }) });
  assert.equal(off.results.find(r => r.id === 'max_position_pct').status, 'off');
  assert.equal(ev.summary.breach + ev.summary.warn + ev.summary.ok + ev.results.filter(r => r.status === 'off').length, ev.results.length);
  assert.deepEqual(U.evaluate({ model, pf: E.buildPortfolio([], 1000, model), rules }).results, []);
});

test('selling takes from the oldest lots first and buying adds a lot at the trade price; cash follows', () => {
  const sold = U.applyTrade([{ id: 'o', sym: 'AAA', qty: 100, cost: 1, date: '2024-01-01' }, { id: 'n', sym: 'AAA', qty: 100, cost: 2, date: '2025-01-01' }], 1000, { sym: 'aaa', side: 'sell', qty: 150, price: 10 });
  assert.equal(sold.qty, 150); assert.equal(sold.cash, 2500); assert.deepEqual(sold.lots.map(l => [l.id, l.qty]), [['n', 50]]);
  const over = U.applyTrade([{ id: 'o', sym: 'AAA', qty: 10, cost: 1 }], 0, { sym: 'AAA', side: 'sell', qty: 50, price: 10 });
  assert.equal(over.qty, 10, 'cannot sell more than is held');
  const bought = U.applyTrade([], 1000, { sym: 'BBB', side: 'buy', qty: 20, price: 30 });
  assert.equal(bought.cash, 400); assert.equal(bought.lots[0].qty, 20);
  assert.equal(U.applyTrade([], 5, { sym: 'BBB', side: 'buy', qty: 0, price: 30 }).qty, 0);
});

test('a trade is checked before and after: it can break a rule that held, worsen one already broken, or fix one', () => {
  // a rule that held and now breaks: DDD is 8.7% of 460k before, 26% after
  const clean = [{ id: 'l4', sym: 'DDD', qty: 100, cost: 380 }, { id: 'l5', sym: 'BBB', qty: 100, cost: 200 }];
  const loose = U.resolveLimits({ ...R.defaults.rules, min_positions: 1 }, {});
  const buy = U.simulateTrade({ model, lots: clean, cash: 400000, rules: loose, trade: { sym: 'DDD', side: 'buy', qty: 200, price: 400 } });
  assert.equal(buy.ok, false); assert.ok(buy.newBreaches.some(r => r.id === 'max_position_pct'));
  assert.equal(buy.applied, 200); assert.equal(buy.cashAfter, 320000);
  near(buy.after.pf.nav, buy.before.pf.nav, 1e-6, 'a purchase at the market price does not change the value');
  // a rule already broken that the trade makes worse: AAA is 25% and DDD becomes 30%
  const worse = U.simulateTrade({ model, lots, cash: 100000, rules, trade: { sym: 'DDD', side: 'buy', qty: 200, price: 400 } });
  assert.equal(worse.ok, false); assert.equal(worse.newBreaches.some(r => r.id === 'max_position_pct'), false);
  assert.ok(worse.worse.some(r => r.id === 'max_position_pct'));
  // another share already over the limit does not hide a second one going over it, nor a deeper breach of the first
  const two = [{ id: 'a', sym: 'AAA', qty: 1000, cost: 90 }, { id: 'd', sym: 'DDD', qty: 20, cost: 380 }];
  const second = U.simulateTrade({ model, lots: two, cash: 100000, rules: U.resolveLimits({ ...R.defaults.rules, min_positions: 1 }, {}), trade: { sym: 'DDD', side: 'buy', qty: 60, price: 400 } });
  assert.equal(second.newBreaches.some(r => r.id === 'max_position_pct'), false, 'the rule was broken already (AAA is 50%)');
  assert.ok(second.over.some(o => o.id === 'max_position_pct' && o.item === 'DDD' && o.why === 'new'), 'DDD newly goes over the limit');
  assert.equal(second.ok, false);
  assert.ok(U.blockers(second).length >= 1);
  // so the largest buy of a share that is already over the size limit is none, and of another share stops where that share would reach the limit
  const rl = U.resolveLimits({ ...R.defaults.rules, min_positions: 1 }, {});
  const more = U.maxBuy({ model, lots: two, cash: 100000, rules: rl, sym: 'AAA', price: 100 });
  assert.equal(more.qty, 0); assert.equal(more.binding, 'max_position_pct');
  const other = U.maxBuy({ model, lots: [two[0]], cash: 100000, rules: rl, sym: 'DDD', price: 400 });
  const navTwo = E.buildPortfolio([two[0]], 100000, model).nav;
  assert.ok(other.qty > 0 && other.qty * 400 <= 0.10 * navTwo + 400, `the new share stays at the size limit: ${other.qty} shares of ${navTwo}`);
  assert.equal(other.binding, 'max_position_pct');
  const deeper = U.simulateTrade({ model, lots: [...two, { id: 'b', sym: 'BBB', qty: 100, cost: 200 }], cash: 100000, rules: U.resolveLimits({ ...R.defaults.rules, min_positions: 1 }, {}), trade: { sym: 'DDD', side: 'buy', qty: 1, price: 400 } });
  assert.ok(deeper.over.every(o => o.why !== 'deeper' || o.item !== 'AAA'), 'buying another share does not deepen AAA');
  // selling the oversized holding fixes the position limit
  const set = [{ id: 'a', sym: 'AAA', qty: 1000, cost: 90 }, { id: 'b', sym: 'BBB', qty: 300, cost: 210 }, { id: 'd', sym: 'DDD', qty: 100, cost: 380 }];
  const wide = U.resolveLimits({ ...R.defaults.rules, max_position_pct: 30, min_positions: 1 }, {});
  const sell = U.simulateTrade({ model, lots: set, cash: 100000, rules: wide, trade: { sym: 'AAA', side: 'sell', qty: 800, price: 100 } });
  assert.ok(sell.fixed.some(r => r.id === 'max_position_pct'), 'AAA falls from 33% to 7%');
  assert.equal(sell.after.pf.positions.find(p => p.sym === 'AAA').qty, 200);
  assert.ok(sell.after.risk.vol < sell.before.risk.vol, 'selling the biggest holding lowers the risk');
});

test('the largest purchase that creates no new breach sits exactly on the boundary', () => {
  const env = {};
  const L = [{ id: 'l4', sym: 'DDD', qty: 100, cost: 380 }, { id: 'l5', sym: 'BBB', qty: 100, cost: 200 }];
  const r = U.resolveLimits({ ...R.defaults.rules, max_sector_pct: 60, min_positions: 1, max_stress_loss_pct: 90, max_var_pct: 90, max_vol_pct: 900, max_beta: 9 }, { off: { max_cash_pct: true } });
  const out = U.maxBuy({ model, lots: L, cash: 2000000, rules: r, sym: 'DDD', price: 400, env });
  assert.ok(out.qty > 0);
  const ok = q => U.simulateTrade({ model, lots: L, cash: 2000000, rules: r, trade: { sym: 'DDD', side: 'buy', qty: q, price: 400 }, env }).newBreaches.length === 0;
  assert.ok(ok(out.qty)); assert.ok(!ok(out.qty + 1), `binding ${out.binding}`);
  assert.equal(out.binding, 'max_position_pct');
  assert.equal(U.maxBuy({ model, lots: L, cash: 2000000, rules: U.resolveLimits(R.defaults.rules, { blocked: ['DDD'] }), sym: 'DDD', price: 400, env }).binding, 'blocked');
  assert.equal(U.maxBuy({ model, lots: L, cash: 0, rules: r, sym: 'DDD', price: 400, env }).binding, 'cash');
});

/* ------------------------------------------------------------------ radar */
test('the radar turns unusual readings on holdings into alerts, worst first, and ignores shares that are not held', () => {
  const mm = E.indexModel({ ...R, shares: R.shares.map(s => (s.sym === 'AAA' ? { ...s, sig: { z1: -4, rvol: 6, vr: 2, lo: 1, dd: -45, stale: 0, z0: 0 } } : s.sym === 'CCC' ? { ...s, sig: { stale: 7, z0: 12 } } : s.sym === 'BBB' ? { ...s, sig: { z1: 3, dd: -30, lo: 0 } } : { ...s, sig: { z1: 3 } })), market: { ...R.market, vol_ratio: 1.7, dd_pct: -18 }, events: [
    { sym: 'AAA', kind: 'results', date: '2026-10-28', title: 'Financial Results for the Quarter Ended September 30, 2026', since: -6.2, mkt: 0.5 },
    { sym: 'BBB', kind: 'board', date: '2026-10-20', title: 'Board Meeting' }, { sym: 'BBB', kind: 'results', date: '2026-10-26', title: 'Financial Results for the Year Ended June 30, 2026' },
    { sym: 'DDD', kind: 'board', date: '2026-10-27', title: 'Board Meeting' },
    { sym: 'CCC', kind: 'board', date: '2026-10-29', on: '2026-11-02', title: 'Notice of Board Meeting to be held on November 2, 2026' },
    { sym: 'CCC', kind: 'dividend', date: '2026-10-25', title: 'Cash dividend 50% (1st interim)', on: '2026-11-06', end: '2026-11-07', pct: 50 },
    { sym: 'AAA', kind: 'bonus', date: '2026-10-01', title: 'Bonus shares 10%', on: '2026-10-27', end: '2026-10-28', pct: 10 },
    { sym: 'DDD', kind: 'rights', date: '2026-10-29', title: 'Right shares' },
    { sym: 'CCC', kind: 'dividend', date: '2026-08-01', title: 'Cash dividend 10% (final)', on: '2026-09-01', pct: 10 },
    { sym: 'ZZZ', kind: 'results', date: '2026-10-29', title: 'Financial Results' }] });
  const pf = E.buildPortfolio(lots.map(l => (l.sym === 'AAA' ? { ...l, stop: 150 } : l.sym === 'DDD' ? { ...l, cost: 700 } : l)), 100000, mm);
  const risk = E.portfolioRisk(mm, pf);
  const comp = U.evaluate({ model: mm, pf, rules, risk });
  const al = A.buildAlerts({ model: mm, pf, risk, compliance: comp, levels: [{ id: 'v1', sym: 'BBB', dir: 'above', px: 150 }, { id: 'v2', sym: 'BBB', dir: 'below', px: 100 }, { id: 'v3', sym: 'DDD', dir: 'above', px: 300, muted: true }], now: '2026-10-30T09:00:00Z' });
  const kinds = k => al.filter(a => a.kind === k);
  assert.equal(al[0].sev, 'alert'); assert.deepEqual(al.map(a => A.SEV[a.sev]), al.map(a => A.SEV[a.sev]).sort((x, y) => x - y));
  assert.ok(kinds('move').some(a => a.sym === 'AAA' && a.sev === 'alert'));
  assert.ok(kinds('move').some(a => a.sym === 'BBB' && a.sev === 'watch'));
  assert.ok(kinds('volume').some(a => a.sym === 'AAA' && a.sev === 'alert'));
  assert.ok(kinds('extreme').some(a => a.sym === 'AAA'));
  assert.ok(kinds('drawdown').some(a => a.sym === 'BBB' && a.sev === 'watch'), '30% below the high');
  assert.ok(!kinds('drawdown').some(a => a.sym === 'AAA'), 'at its low the extreme alert already says so');
  assert.ok(kinds('loss').some(a => a.sym === 'DDD' && a.sev === 'alert'), 'bought at 700, now 400');
  assert.ok(!kinds('loss').some(a => a.sym !== 'DDD'));
  assert.ok(kinds('stale').some(a => a.sym === 'CCC' && a.sub === 'stale'));
  assert.ok(kinds('price').some(a => a.sym === 'AAA' && a.sub === 'stop'), 'below the stop');
  assert.ok(kinds('price').some(a => a.sym === 'BBB' && a.sub === 'v1') === true);
  assert.equal(kinds('price').filter(a => a.sym === 'BBB').length, 1, 'only the level that was crossed, and muted levels are skipped');
  assert.equal(kinds('market').length, 2);
  assert.deepEqual(kinds('limit').map(a => a.sub).sort(), ['max_position_pct', 'max_sector_pct'], 'a limit alert for each breach and nothing for rules that hold');
  assert.ok(kinds('limit').every(a => a.sev === 'alert'));
  const evs = kinds('event');
  const ev = (sym, p) => evs.find(a => a.sym === sym && a.sub.startsWith(p));
  assert.equal(evs.length, 7, 'results, two board notices, a book closure ahead, one that just passed, a rights notice; not an unheld share, not an old payout');
  assert.equal(ev('AAA', 'res').sev, 'watch'); assert.match(ev('AAA', 'res').detail, /moved −6\.2%, the market \+0\.5%/);
  assert.ok(ev('BBB', 'res') && !ev('BBB', 'brd'), 'once the results are out, the earlier board notice adds nothing');
  assert.equal(ev('DDD', 'brd').sev, 'info'); assert.match(ev('DDD', 'brd').title, /called a board meeting/);
  assert.equal(ev('CCC', 'brd').sev, 'watch', 'a meeting three days away'); assert.match(ev('CCC', 'brd').title, /in 3 days \(2026-11-02\)/);
  assert.match(ev('CCC', 'dividend').title, /cash dividend 50% \(1st interim\); books close in 7 days \(2026-11-06 to 2026-11-07\)/); assert.match(ev('CCC', 'dividend').detail, /not a loss of value/);
  assert.match(ev('AAA', 'bonus').title, /has gone ex: bonus shares 10% \(books closed 3 days ago\)/);
  assert.match(ev('DDD', 'rights').title, /announced right shares/); assert.match(ev('DDD', 'rights').detail, /not announced yet/);
  assert.ok(!evs.some(a => a.sym === 'ZZZ'));
  assert.ok(new Set(al.map(a => a.key)).size === al.length, 'every alert has its own key');
  assert.deepEqual(A.digest(al), { alert: al.filter(a => a.sev === 'alert').length, watch: al.filter(a => a.sev === 'watch').length, info: al.filter(a => a.sev === 'info').length });
});

test('a quiet portfolio raises nothing but what its own limits say', () => {
  const pf = E.buildPortfolio([{ id: 'a', sym: 'DDD', qty: 10, cost: 400 }], 1e6, model);
  const risk = E.portfolioRisk(model, pf);
  const al = A.buildAlerts({ model, pf, risk, compliance: U.evaluate({ model, pf, rules, risk }), now: '2026-10-30T09:00:00Z' });
  assert.ok(al.every(a => a.kind === 'limit'), JSON.stringify(al.map(a => a.key)));
});
