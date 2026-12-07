import test from 'node:test';
import assert from 'node:assert/strict';
import { R, F, shares, full } from './desk-fixture.mjs';
import * as E from '../src/lib/desk/engine.js';
import * as U from '../src/lib/desk/rules.js';
import * as O from '../src/lib/desk/optimize.js';

const model = E.indexModel(R);
const near = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const sum = v => Array.from(v).reduce((a, x) => a + x, 0);
const assets = (hi = 1, lo = 0) => shares.map(s => ({ sym: s.sym, s, px: s.px, sec: s.sec, lo, hi }));

/* a model whose shares are uncorrelated (no factor loadings), so the answers can be written down: variances are iv squared */
const flat = ivs => {
  const sh = ivs.map((iv, i) => ({ id: `PSX:Z${i}`, sym: `Z${i}`, name: `Z${i}`, sec: `S${i}`, px: 10, adv: 1e8, b: [0, 0, null], sf: -1, iv, rv: 1, rs: 0, ret: [], sig: {}, sm: 0, sx: 0, jm: 0, jx: 0 }));
  return { shares: sh, model: E.indexModel({ ...R, shares: sh }) };
};

test('the covariance of two shares is the factor part plus, on the diagonal, their own variance', () => {
  const S = O.covariance(model, shares);
  const B = shares.map(s => full(s));
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let c = 0; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) c += B[i][k] * F[k][l] * B[j][l];
    near(S[i][j], c + (i === j ? shares[i].iv ** 2 : 0), 1e-9, `S[${i}][${j}]`);
    near(S[i][j], S[j][i], 1e-12);
  }
});

test('with no correlation the lowest-risk mix is proportional to one over the variance, and risk parity to one over the volatility', () => {
  const { shares: sh, model: m } = flat([1, 2]);
  const a = sh.map(s => ({ sym: s.sym, s, px: 10, sec: s.sec, lo: 0, hi: 1 }));
  const mv = O.optimize({ model: m, assets: a, method: 'minvar', budget: 1 });
  near(mv.w[0], 0.8, 1e-6); near(mv.w[1], 0.2, 1e-6);
  const rp = O.optimize({ model: m, assets: a, method: 'riskparity', budget: 1 });
  near(rp.w[0], 2 / 3, 1e-6); near(rp.w[1], 1 / 3, 1e-6);
  const iv = O.optimize({ model: m, assets: a, method: 'invvol', budget: 1 });
  near(iv.w[0], 2 / 3, 1e-9);
  const eq = O.optimize({ model: m, assets: a, method: 'equal', budget: 0.8 });
  near(eq.w[0], 0.4, 1e-12); near(eq.w[1], 0.4, 1e-12);
});

test('the lowest-risk mix honours the budget, the bounds and the sector cap, and no feasible swap of weight can lower the risk', () => {
  const a = assets(0.6, 0.05);
  const r = O.optimize({ model, assets: a, method: 'minvar', budget: 0.9, sectorCap: 0.5 });
  assert.ok(r.ok);
  near(sum(r.w), 0.9, 1e-9, 'budget');
  r.w.forEach(w => assert.ok(w >= 0.05 - 1e-9 && w <= 0.6 + 1e-9, `bounds ${w}`));
  assert.ok(r.w[0] + r.w[1] <= 0.5 + 1e-9, 'the two banks stay under the sector cap');
  assert.ok(r.w[3] <= 0.5 + 1e-9, 'a sector of one share is capped too');
  assert.ok(r.binding.some(b => b.sym === 'DDD' && b.why === 'sector'), 'the sector cap that holds the food share back is named');
  // any small transfer between two shares that stays feasible must not reduce the variance
  const v = w => O.annualVol(r.S, w, 250);
  const base = v(r.w);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    if (i === j) continue;
    for (const d of [1e-3, 1e-2]) {
      const w = Float64Array.from(r.w); w[i] += d; w[j] -= d;
      const bankSum = w[0] + w[1];
      if (w[j] < 0.05 - 1e-12 || w[i] > 0.6 + 1e-12 || bankSum > 0.5 + 1e-12 || w[2] > 0.5 + 1e-12 || w[3] > 0.5 + 1e-12) continue; // every sector (banks, cement, food) is capped at 50%
      assert.ok(v(w) >= base - 1e-9, `moving ${d} from ${j} to ${i} lowered the volatility`);
    }
  }
});

test('the lowest-risk mix is no riskier than equal weight, inverse volatility or the current holdings', () => {
  const a = assets(1, 0);
  const mv = O.optimize({ model, assets: a, method: 'minvar', budget: 1 });
  const S = mv.S; const vol = w => O.annualVol(S, w, 250);
  for (const method of ['equal', 'invvol', 'riskparity']) {
    const o = O.optimize({ model, assets: a, method, budget: 1 });
    assert.ok(vol(mv.w) <= vol(o.w) + 1e-9, `${method}`);
  }
  assert.ok(vol(mv.w) <= vol([0.25, 0.25, 0.25, 0.25]) + 1e-9);
});

test('risk parity gives every share the same share of the portfolio risk', () => {
  const a = assets(1, 0);
  const r = O.optimize({ model, assets: a, method: 'riskparity', budget: 1 });
  const pf = O.weightedPortfolio(a, r.w, 1e6);
  const rk = E.portfolioRisk(model, pf);
  rk.rc.forEach(c => near(c, 0.25, 1e-5, 'risk contribution'));
  assert.equal(r.note, null);
  // a cap that bites is said to bite
  const capped = O.optimize({ model, assets: assets(0.2, 0), method: 'riskparity', budget: 0.8 });
  assert.ok(capped.ok); capped.w.forEach(w => assert.ok(w <= 0.2 + 1e-9));
  assert.ok(capped.note);
});

test('limits that cannot all be met are reported with what could be held', () => {
  const tight = O.optimize({ model, assets: assets(0.2, 0), method: 'minvar', budget: 1 });
  assert.equal(tight.ok, false); assert.equal(tight.reason, 'caps'); near(tight.max, 0.8, 1e-9);
  const floors = O.optimize({ model, assets: assets(0.5, 0.4), method: 'minvar', budget: 1 });
  assert.equal(floors.ok, false); assert.equal(floors.reason, 'floors');
  const sector = O.optimize({ model, assets: assets(0.5, 0), method: 'equal', budget: 1, sectorCap: 0.2 });
  assert.equal(sector.ok, false, 'three sectors cannot hold more than 60% with a 20% cap');
  assert.equal(O.optimize({ model, assets: [], method: 'minvar', budget: 1 }).ok, false);
});

test('a view moves weight to the share expected to do better, and the volatility target is met', () => {
  const a = assets(0.6, 0);
  const none = O.optimize({ model, assets: a, method: 'views', budget: 1, views: {} });
  assert.equal(none.ok, false);
  const views = { DDD: 18, CCC: 4 };
  const free = O.optimize({ model, assets: a, method: 'views', budget: 1, views });
  assert.ok(free.ok);
  const mv = O.optimize({ model, assets: a, method: 'minvar', budget: 1 });
  assert.ok(free.w[3] >= mv.w[3] - 1e-9, 'the share with the best view gets at least as much as in the lowest-risk mix');
  const volOf = w => O.annualVol(free.S, w, 250);
  const target = (volOf(mv.w) + volOf(free.w)) / 2;
  const held = O.optimize({ model, assets: a, method: 'views', budget: 1, views, targetVol: target });
  assert.ok(volOf(held.w) <= target + 0.05, `volatility ${volOf(held.w)} vs target ${target}`);
  const expect = w => sum(w.map((x, i) => x * (views[a[i].sym] || 0)));
  assert.ok(expect(held.w) >= expect(mv.w) - 1e-9, 'the views mix expects at least what the lowest-risk mix does');
  assert.ok(expect(free.w) >= expect(held.w) - 1e-9, 'a looser volatility target never expects less');
  const floor = O.optimize({ model, assets: a, method: 'views', budget: 1, views, targetVol: 0.5 });
  assert.ok(floor.note && /lowest-risk/.test(floor.note), 'a target no mix can reach says so');
});

test('the trade list pays for its buys, rounds to whole shares, skips changes too small to matter and charges the cost', () => {
  const lots = [{ id: 'a', sym: 'AAA', qty: 1000, cost: 90 }, { id: 'b', sym: 'BBB', qty: 300, cost: 210 }, { id: 'c', sym: 'CCC', qty: 2000, cost: 40 }, { id: 'd', sym: 'DDD', qty: 100, cost: 380 }];
  const cash = 100000;
  const pf = E.buildPortfolio(lots, cash, model);
  const a = assets(1, 0);
  const w = [0.2, 0.2, 0.2, 0.3];
  const plan = O.planTrades({ model, lots, cash, assets: a, w, costPct: 0.6, minTradePct: 0.5 });
  const total = (side) => plan.rows.filter(r => r.side === side).reduce((s, r) => s + Math.abs(r.value), 0);
  near(plan.bought, total('buy')); near(plan.sold, total('sell'));
  near(plan.cost, (plan.bought + plan.sold) * 0.003, 1e-6, 'half the round-trip cost on each side');
  near(plan.cashAfter, cash + plan.sold - plan.bought - plan.cost, 1e-6, 'cash balances');
  assert.ok(plan.cashAfter >= -1e-6 && !plan.shortfall);
  plan.rows.forEach(r => { assert.equal(r.qty, Math.round(r.qty)); assert.equal(r.qty - r.curQty, r.dq); });
  // each target is met to within a whole share or the smallest trade worth making
  plan.rows.forEach((r, i) => { const want = w[i] * pf.nav / r.px; assert.ok(Math.abs(r.qty - want) <= Math.max(1, 0.005 * pf.nav / r.px) + 1, `${r.sym} ${r.qty} vs ${want}`); });
  near(plan.nav, pf.nav, 1e-6);
  near(plan.after.invested + plan.after.cash, plan.after.nav, 1e-6);
  // moving nothing when the targets are today's weights
  const hold = O.planTrades({ model, lots, cash, assets: a, w: pf.positions.slice().sort((x, y) => a.findIndex(q => q.sym === x.sym) - a.findIndex(q => q.sym === y.sym)).map(p => p.w) });
  assert.ok(hold.rows.every(r => r.dq === 0), 'no trade when nothing changes');
  near(hold.cost, 0);
  // a target of zero sells the whole holding, however small
  const out = O.planTrades({ model, lots, cash, assets: a, w: [0.25, 0.25, 0.25, 0] });
  assert.equal(out.rows.find(r => r.sym === 'DDD').qty, 0);
  assert.equal(out.lots.some(l => l.sym === 'DDD'), false);
});

test('when the cash and the sales cannot pay for the purchases, the buys are cut back rather than overspending', () => {
  const lots = [{ id: 'a', sym: 'AAA', qty: 100, cost: 90 }];
  const a = assets(1, 0);
  const plan = O.planTrades({ model, lots, cash: 1000, assets: a, w: [0.2, 0.3, 0.3, 0.2] });
  assert.ok(plan.cashAfter >= -1e-6, `cash after ${plan.cashAfter}`);
  assert.equal(plan.shortfall, false);
});

test('the position size is the smaller of the risk budget and what the limits allow, and says which one set it', () => {
  const lots = [{ id: 'a', sym: 'AAA', qty: 500, cost: 90 }, { id: 'b', sym: 'BBB', qty: 100, cost: 210 }];
  const cash = 400000; const env = {};
  const rules = U.resolveLimits({ ...R.defaults.rules, min_positions: 1, max_stress_loss_pct: 90, max_var_pct: 90, max_vol_pct: 900, max_beta: 9, max_sector_pct: 100 }, {});
  const pf = E.buildPortfolio(lots, cash, model, env);
  const small = O.sizePosition({ model, lots, cash, rules, env, sym: 'ddd', entry: 400, stop: 380, riskPct: 0.1 });
  assert.ok(small.ok);
  assert.equal(small.riskQty, Math.floor(0.001 * pf.nav / 20)); // 20 rupees of risk a share
  assert.equal(small.qty, small.riskQty); assert.equal(small.binding, 'risk');
  near(small.atRisk, small.qty * 20, 1e-9); near(small.distPct, 5, 1e-9);
  assert.equal(small.basis, 'stop');
  const big = O.sizePosition({ model, lots, cash, rules, env, sym: 'DDD', entry: 400, stop: 396, riskPct: 5 });
  assert.ok(big.riskQty > big.capQty, 'the limits come first');
  assert.equal(big.qty, big.capQty); assert.notEqual(big.binding, 'risk');
  assert.equal(big.binding, 'max_position_pct');
  assert.ok(big.weight <= 0.10 + 1e-6 && big.weight > 0.09);
  // without a stop the size rests on a week of ordinary swings
  const open = O.sizePosition({ model, lots, cash, rules, env, sym: 'DDD', entry: 400, riskPct: 0.5 });
  assert.equal(open.basis, 'week');
  near(open.distPct, 2 * E.shareVol(model, shares[3]) * Math.sqrt(5), 1e-9);
  assert.equal(O.sizePosition({ model, lots, cash, rules, env, sym: 'DDD', entry: 0 }).ok, false);
  assert.equal(O.sizePosition({ model, lots, cash, rules, env, sym: 'NOPE', entry: 10 }).reason, 'unknown');
  assert.equal(O.sizePosition({ model, lots, cash, rules: U.resolveLimits(R.defaults.rules, { blocked: ['DDD'] }), env, sym: 'DDD', entry: 400, stop: 380 }).qty, 0);
});

test('adding a diversifier is suggested in order of how much it lowers the risk, and never a share that is held or blocked', () => {
  const lots = [{ id: 'a', sym: 'AAA', qty: 1000, cost: 90 }, { id: 'b', sym: 'BBB', qty: 300, cost: 210 }];
  const pf = E.buildPortfolio(lots, 50000, model);
  const rules = U.resolveLimits(R.defaults.rules, { blocked: ['CCC'] });
  const out = O.suggestAdditions(model, pf, { rules, env: {}, slice: 0.1, count: 5 });
  assert.deepEqual(out.map(o => o.sym), ['DDD'], 'CCC is excluded and the banks are held');
  assert.ok(out[0].change < 0, 'a share outside the banks lowers the risk');
  const all = O.suggestAdditions(model, pf, { rules: U.resolveLimits(R.defaults.rules, {}), env: {}, slice: 0.1 });
  assert.ok(all.length === 2 || all.length === 1, 'CCC trades too little by default');
  assert.deepEqual(O.suggestAdditions(model, E.buildPortfolio([], 1000, model), { env: {} }), []);
});

test('describing a mix gives risk, concentration and, with views, the return the views expect', () => {
  const a = assets(1, 0);
  const pf = O.weightedPortfolio(a, [0.1, 0.2, 0.3, 0.3], 1e6);
  near(pf.cashW, 0.1, 1e-12);
  const d = O.describe(model, pf, { views: { AAA: 10, DDD: 20 } });
  near(d.expected, 0.1 * 10 + 0.3 * 20, 1e-9);
  assert.equal(d.top.sym, 'CCC', 'the first of the largest weights');
  assert.equal(d.holdings, 4);
  near(d.sector.w, 0.3, 1e-9);
  assert.equal(O.describe(model, pf).expected, null);
  near(d.vol, E.portfolioRisk(model, pf).vol, 1e-12);
});

test('the bounds on one share come from the position limit, days to sell, the minimum trading value and the excluded list; a kept share is fixed', () => {
  const nav = 400000;
  const c = (limits = {}, extra = {}) => ({ rules: U.resolveLimits(R.defaults.rules, { limits, ...extra }), participation: 20 });
  const u = (sym, extra = {}) => { const s = shares.find(x => x.sym === sym); return { sym, s, w: 0.05, ...extra }; };
  const a = O.assetBounds(c({ max_position_pct: 10 }), u('DDD'), nav);
  assert.equal(a.lo, 0); near(a.hi, 0.10, 1e-12); assert.equal(a.why, null);
  // days to sell: 5 days at 20% of CCC's 2,000,000 rupees a day is 2,000,000 rupees, 5% of a 40-million portfolio; the smaller of that and the position limit applies
  near(O.assetBounds(c({ max_position_pct: 100 }), u('CCC'), 4e7).hi, 5 * 0.2 * 2e6 / 4e7, 1e-12);
  near(O.assetBounds(c({ max_position_pct: 3 }), u('CCC'), 4e7).hi, 0.03, 1e-12);
  near(O.assetBounds(c({ max_position_pct: 100 }), u('CCC'), nav).hi, 1, 1e-12, 'a small portfolio can hold all of it');
  assert.deepEqual(O.assetBounds(c({}, { blocked: ['AAA'] }), u('AAA'), nav), { lo: 0, hi: 0, why: 'excluded' });
  const thin = O.assetBounds(c({ min_adv_value: 1e9 }), u('AAA'), nav); assert.equal(thin.hi, 0); assert.equal(thin.why, 'thin');
  assert.deepEqual(O.assetBounds(c(), u('AAA', { keep: true, w: 0.07 }), nav), { lo: 0.07, hi: 0.07, why: 'kept' });
  // a rule that is switched off no longer bounds the share
  assert.equal(O.assetBounds(c({}, { off: { max_position_pct: true, max_days_to_sell: true } }), u('AAA'), nav).hi, 1);
});
