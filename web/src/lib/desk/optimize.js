/* The portfolio optimizer: the weights that make a portfolio less risky or better balanced within the person's own limits, the trades that get
   there, and how many shares a new position can be. Pure functions on the risk model (risk.json) and the holdings; nothing here touches the page.

   Weights are fractions of the portfolio's value, cash included. Variances are percent squared per day, so a portfolio's variance is w'Sw for weights
   w and the covariance S below, and its volatility per year is sqrt(w'Sw * trading days). Every method works only on the shares it is given and
   honours a lower and upper bound per share, a cap per sector and a budget (what is left after the cash the person keeps). */

import { loadings, shareVol, portfolioRisk, buildPortfolio, syntheticShare } from './engine.js';
import { applyTrade, maxBuy, simulateTrade } from './rules.js';

export const METHODS = [
  { id: 'minvar', label: 'Lowest risk', hint: 'The mix with the least swing the risk model can find, within your limits.' },
  { id: 'riskparity', label: 'Balanced risk', hint: 'Every share adds the same amount of risk (risk parity), so no one share decides the result.' },
  { id: 'invvol', label: 'Steadier shares more', hint: 'Each share gets a weight in proportion to how calm it is (inverse volatility).' },
  { id: 'equal', label: 'Equal weight', hint: 'The same share of the portfolio in each share.' },
  { id: 'views', label: 'Best return for my views', hint: 'The highest return by your own return views for the risk you choose.' },
];

const EPS = 1e-9;

/* ------------------------------------------------------------------ covariance */
/* Covariance of daily returns (percent squared) between shares, from the factor model: B F B' + diag(own risk squared). */
export function covariance(model, shares) {
  const n = shares.length; const K = model.K;
  const FB = shares.map(s => { const v = new Array(K).fill(0); for (const [k, b] of loadings(s)) for (let j = 0; j < K; j++) v[j] += b * model.F[k][j]; return v; });
  const S = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let c = 0; for (const [k, b] of loadings(shares[j])) c += FB[i][k] * b;
      if (i === j) c += shares[i].iv * shares[i].iv;
      S[i][j] = c; S[j][i] = c;
    }
  }
  return S;
}

const quad = (S, w) => { let v = 0; for (let i = 0; i < w.length; i++) { let r = 0; for (let j = 0; j < w.length; j++) r += S[i][j] * w[j]; v += w[i] * r; } return v; };
export const annualVol = (S, w, td) => Math.sqrt(Math.max(quad(S, w), 0) * td);

/* ------------------------------------------------------------------ feasibility */
/* A starting point inside every constraint, spread as evenly as the bounds allow; or how much can be held at most. */
function startingPoint({ lo, hi, grp, cap, budget }) {
  const n = lo.length; const w = Float64Array.from(lo);
  const tot = new Map();
  for (let i = 0; i < n; i++) if (grp[i] >= 0) tot.set(grp[i], (tot.get(grp[i]) || 0) + w[i]);
  let rem = budget - w.reduce((a, v) => a + v, 0);
  if (rem < -EPS) return { ok: false, max: w.reduce((a, v) => a + v, 0), reason: 'floors' };
  for (const [g, t] of tot) if (Number.isFinite(cap[g]) && t > cap[g] + EPS) return { ok: false, max: 0, reason: 'sector floors' };
  for (let round = 0; round < 400 && rem > EPS; round++) {
    const open = []; const room = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let r = hi[i] - w[i];
      if (grp[i] >= 0 && Number.isFinite(cap[grp[i]])) r = Math.min(r, cap[grp[i]] - (tot.get(grp[i]) || 0));
      room[i] = r; if (r > EPS) open.push(i);
    }
    if (!open.length) break;
    const share = rem / open.length;
    for (const i of open) {
      let r = hi[i] - w[i];
      if (grp[i] >= 0 && Number.isFinite(cap[grp[i]])) r = Math.min(r, cap[grp[i]] - (tot.get(grp[i]) || 0));
      const d = Math.min(share, r, rem);
      if (d > 0) { w[i] += d; rem -= d; if (grp[i] >= 0) tot.set(grp[i], (tot.get(grp[i]) || 0) + d); }
    }
  }
  if (rem > 1e-7) return { ok: false, max: budget - rem, reason: 'caps' };
  return { ok: true, w };
}

/* ------------------------------------------------------------------ the quadratic programme */
/* Minimise 0.5*gamma*w'Sw - mu'w with the weights adding to `budget`, each between lo and hi, and each sector group at most its cap.
   Weight is moved between two shares at a time (the pair whose swap lowers the objective most), which keeps every constraint true at every step. */
function qp({ S, mu, gamma, lo, hi, grp, cap, budget, w0, maxIter = 6000 }) {
  const n = S.length;
  let w;
  if (w0) w = Float64Array.from(w0); else { const st = startingPoint({ lo, hi, grp, cap, budget }); if (!st.ok) return st; w = st.w; }
  const tot = new Map();
  for (let i = 0; i < n; i++) if (grp[i] >= 0) tot.set(grp[i], (tot.get(grp[i]) || 0) + w[i]);
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let j = 0; j < n; j++) r += S[i][j] * w[j]; g[i] = gamma * r - (mu ? mu[i] : 0); }
  const room = (i, j) => { // the most that can move from j to i
    let r = Math.min(hi[i] - w[i], w[j] - lo[j]);
    if (grp[i] >= 0 && grp[i] !== grp[j] && Number.isFinite(cap[grp[i]])) r = Math.min(r, cap[grp[i]] - (tot.get(grp[i]) || 0));
    return r;
  };
  const move = (i, j, d) => {
    w[i] += d; w[j] -= d;
    if (grp[i] >= 0) tot.set(grp[i], (tot.get(grp[i]) || 0) + d);
    if (grp[j] >= 0) tot.set(grp[j], (tot.get(grp[j]) || 0) - d);
    for (let k = 0; k < n; k++) g[k] += gamma * (S[k][i] - S[k][j]) * d;
  };
  const step = (i, j) => {
    const gap = g[j] - g[i]; if (gap <= 1e-13) return null;
    const r = room(i, j); if (r <= EPS) return null;
    const q = gamma * (S[i][i] + S[j][j] - 2 * S[i][j]);
    const d = q > 1e-15 ? Math.min(r, gap / q) : r;
    return { d, dec: gap * d - 0.5 * q * d * d };
  };
  let iter = 0;
  for (; iter < maxIter; iter++) {
    // the most violating pair first (cheap); when a sector cap blocks it, look at every pair
    let bi = -1, bj = -1;
    for (let k = 0; k < n; k++) {
      if (hi[k] - w[k] > EPS && (bi < 0 || g[k] < g[bi])) bi = k;
      if (w[k] - lo[k] > EPS && (bj < 0 || g[k] > g[bj])) bj = k;
    }
    if (bi < 0 || bj < 0 || bi === bj) break;
    let best = step(bi, bj) && { i: bi, j: bj, ...step(bi, bj) };
    if (!best) {
      for (let j = 0; j < n; j++) {
        if (w[j] - lo[j] <= EPS) continue;
        for (let i = 0; i < n; i++) { if (i === j || hi[i] - w[i] <= EPS) continue; const s = step(i, j); if (s && (!best || s.dec > best.dec)) best = { i, j, ...s }; }
      }
    }
    if (!best || best.dec < 1e-13) break;
    move(best.i, best.j, best.d);
  }
  return { ok: true, w, iterations: iter };
}

/* ------------------------------------------------------------------ the simple methods and the limits on them */
/* Bring raw weights inside the bounds and sector caps, handing what is cut to the shares that still have room, in proportion to their weight. */
export function applyCaps(raw, { lo, hi, grp, cap, budget }) {
  const n = raw.length; const w = Float64Array.from(raw);
  for (let round = 0; round < 200; round++) {
    for (let i = 0; i < n; i++) w[i] = Math.min(Math.max(w[i], lo[i]), hi[i]);
    const tot = new Map();
    for (let i = 0; i < n; i++) if (grp[i] >= 0) tot.set(grp[i], (tot.get(grp[i]) || 0) + w[i]);
    for (const [g, t] of tot) {
      if (!Number.isFinite(cap[g]) || t <= cap[g] + EPS) continue;
      let flex = 0; for (let i = 0; i < n; i++) if (grp[i] === g) flex += w[i] - lo[i];
      const f = flex > 0 ? Math.max((cap[g] - (t - flex)) / flex, 0) : 0;
      for (let i = 0; i < n; i++) if (grp[i] === g) w[i] = lo[i] + (w[i] - lo[i]) * f;
    }
    let rem = budget - w.reduce((a, v) => a + v, 0);
    if (Math.abs(rem) <= 1e-10) break;
    const tot2 = new Map();
    for (let i = 0; i < n; i++) if (grp[i] >= 0) tot2.set(grp[i], (tot2.get(grp[i]) || 0) + w[i]);
    const room = i => (rem > 0 ? Math.min(hi[i] - w[i], grp[i] >= 0 && Number.isFinite(cap[grp[i]]) ? cap[grp[i]] - (tot2.get(grp[i]) || 0) : Infinity) : w[i] - lo[i]);
    const open = []; let wsum = 0;
    for (let i = 0; i < n; i++) if (room(i) > EPS) { open.push(i); wsum += Math.max(w[i], 1e-6); }
    if (!open.length) break;
    for (const i of open) {
      const share = rem * Math.max(w[i], 1e-6) / wsum;
      const d = rem > 0 ? Math.min(share, room(i)) : -Math.min(-share, room(i));
      w[i] += d;
      if (grp[i] >= 0) tot2.set(grp[i], (tot2.get(grp[i]) || 0) + d);
    }
  }
  return w;
}

/* Equal risk contribution without limits (Spinu's convex form, solved one share at a time): y_i * (S y)_i is the same for every share. */
function riskParityRaw(S, budget) {
  const n = S.length;
  let y = new Float64Array(n); let s0 = 0;
  for (let i = 0; i < n; i++) { y[i] = 1 / Math.sqrt(Math.max(S[i][i], 1e-12)); s0 += y[i]; }
  for (let i = 0; i < n; i++) y[i] /= s0;
  for (let it = 0; it < 3000; it++) {
    let worst = 0;
    for (let i = 0; i < n; i++) {
      let others = 0; for (let j = 0; j < n; j++) if (j !== i) others += S[i][j] * y[j];
      const a = Math.max(S[i][i], 1e-12);
      const yi = (-others + Math.sqrt(others * others + 4 * a / n)) / (2 * a);
      worst = Math.max(worst, Math.abs(yi - y[i]) / Math.max(yi, 1e-12)); y[i] = yi;
    }
    if (worst < 1e-10) break;
  }
  const sum = y.reduce((a, v) => a + v, 0);
  return y.map(v => v * budget / sum);
}

/* ------------------------------------------------------------------ what one share may be */
/* The lower and upper weight for a share, from the person's limits: no more than the position limit, no more than can be sold within the days-to-sell limit,
   nothing in a share that is excluded or too thinly traded; a share the person keeps stays where it is. `c` carries { rules, participation }; `u` { sym, s, keep, w }. */
export function assetBounds(c, u, nav) {
  const { limits, off, blocked } = c.rules; const on = id => !off[id];
  let hi = on('max_position_pct') ? limits.max_position_pct / 100 : 1;
  if (on('max_days_to_sell') && u.s.adv > 0) hi = Math.min(hi, limits.max_days_to_sell * (c.participation / 100) * u.s.adv / nav);
  if (blocked.includes(u.sym) || (on('min_adv_value') && !(u.s.adv >= limits.min_adv_value))) hi = 0;
  if (u.keep) return { lo: u.w, hi: u.w, why: 'kept' };
  return { lo: 0, hi, why: hi === 0 ? (blocked.includes(u.sym) ? 'excluded' : 'thin') : null };
}

/* ------------------------------------------------------------------ the optimizer */
/* assets: [{ sym, s (the share's model row), lo, hi (fractions of the portfolio), sec }]; budget: the fraction to be invested.
   sectorCap: the largest fraction in one sector (null for none). method: see METHODS. For 'views', views: { sym: expected return per year, percent }
   and targetVol: the volatility per year, percent, to stay at or under. Returns { ok, w (aligned with assets), binding, note } or { ok: false, reason, max }. */
export function optimize({ model, assets, method, budget, sectorCap = null, views = {}, targetVol = null }) {
  const n = assets.length;
  if (!n) return { ok: false, reason: 'none', max: 0 };
  const shares = assets.map(a => a.s);
  const S = covariance(model, shares);
  const secs = [...new Set(assets.map(a => a.sec))];
  const grp = assets.map(a => secs.indexOf(a.sec));
  const cap = secs.map(() => (Number.isFinite(sectorCap) ? sectorCap : Infinity));
  const lo = assets.map(a => a.lo || 0); const hi = assets.map(a => Math.max(a.hi, a.lo || 0));
  const bounds = { lo, hi, grp, cap, budget };
  const st = startingPoint(bounds);
  if (!st.ok) return { ok: false, reason: st.reason, max: st.max };
  let w; let note = null; let iterations = 0;
  if (method === 'equal') w = applyCaps(new Float64Array(n).fill(budget / n), bounds);
  else if (method === 'invvol') { const v = shares.map(s => 1 / Math.max(shareVol(model, s), 1e-9)); const t = v.reduce((a, x) => a + x, 0); w = applyCaps(v.map(x => x * budget / t), bounds); }
  else if (method === 'riskparity') { const raw = riskParityRaw(S, budget); w = applyCaps(raw, bounds); if (w.some((x, i) => Math.abs(x - raw[i]) > 1e-6)) note = 'Some weights are held at your limits, so the risk is not exactly equal.'; }
  else if (method === 'minvar') { const r = qp({ S, mu: null, gamma: 1, ...bounds }); w = r.w; iterations = r.iterations; }
  else if (method === 'views') {
    const mu = Float64Array.from(assets.map(a => (Number.isFinite(views[a.sym]) ? views[a.sym] : 0) / model.td)); // percent per day
    if (!mu.some(v => v !== 0)) return { ok: false, reason: 'no views', max: budget };
    const solve = (gamma, w0) => qp({ S, mu, gamma, ...bounds, w0 });
    const vol = x => annualVol(S, x, model.td);
    let lowG = 1e-3, highG = 1e5;
    let r = solve(lowG);
    if (Number.isFinite(targetVol) && vol(r.w) > targetVol) {
      const safest = solve(highG, r.w);
      if (vol(safest.w) > targetVol) { r = safest; note = `Even the lowest-risk mix is above ${targetVol.toFixed(1)}% a year, so this is the lowest-risk mix.`; }
      else {
        let best = safest;
        for (let k = 0; k < 24; k++) { const mid = Math.sqrt(lowG * highG); const t = solve(mid, best.w); if (vol(t.w) > targetVol) lowG = mid; else { highG = mid; best = t; } }
        r = best;
      }
    }
    w = r.w; iterations = r.iterations;
  } else return { ok: false, reason: 'method', max: 0 };
  const binding = [];
  const tot = new Map(); for (let i = 0; i < n; i++) tot.set(grp[i], (tot.get(grp[i]) || 0) + w[i]);
  for (let i = 0; i < n; i++) {
    if (w[i] >= hi[i] - 1e-6 && hi[i] > lo[i] + 1e-9) binding.push({ sym: assets[i].sym, why: 'top' });
    else if (w[i] <= lo[i] + 1e-6 && lo[i] > 0) binding.push({ sym: assets[i].sym, why: 'floor' });
    else if (Number.isFinite(cap[grp[i]]) && tot.get(grp[i]) >= cap[grp[i]] - 1e-6) binding.push({ sym: assets[i].sym, why: 'sector' });
  }
  return { ok: true, w, binding, note, iterations, S };
}

/* ------------------------------------------------------------------ describing a set of weights */
/* A portfolio-like object for the engine's risk functions: the shares at these weights (cash is the rest). */
export function weightedPortfolio(assets, w, nav) {
  const positions = assets.map((a, i) => ({ sym: a.sym, name: a.s.name, sec: a.s.sec, id: a.s.id, w: w[i], value: w[i] * nav, px: a.px, s: a.s })).filter(p => p.w > 1e-9);
  const invested = positions.reduce((s, p) => s + p.value, 0);
  return { nav, cash: nav - invested, invested, cashW: nav > 0 ? (nav - invested) / nav : 0, positions, unknown: [] };
}

/* The numbers a person compares: risk, concentration, and expected return from their views (percent per year; null without views). */
export function describe(model, pf, { horizon = 21, views = null } = {}) {
  const risk = portfolioRisk(model, pf, { horizon });
  const secs = new Map(); for (const p of pf.positions) secs.set(p.sec, (secs.get(p.sec) || 0) + p.w);
  const top = pf.positions.reduce((m, p) => (p.w > m.w ? p : m), { w: 0, sym: null });
  const topSec = [...secs.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const exp = views && Object.keys(views).length ? pf.positions.reduce((a, p) => a + p.w * (Number.isFinite(views[p.sym]) ? views[p.sym] : 0), 0) : null;
  return { vol: risk.vol, var: risk.var95, beta: risk.beta, effN: risk.effN, holdings: pf.positions.length, top: { sym: top.sym, w: top.w }, sector: { name: topSec[0], w: topSec[1] }, cashW: pf.cashW, expected: exp, risk };
}

/* ------------------------------------------------------------------ the trades that get there */
/* From the holdings to the target weights: whole shares (never more than the target asks for), small changes skipped, a cost on each trade, and the cash to
   pay for the buys. `assets` carry { sym, s, px, hi }; `w` is the target weight of each; `sectorCap` the most one sector may hold (fraction of the portfolio).
   A small change is left alone unless leaving it would keep a share or a sector over its limit. costPct is the cost of a round trip in percent (each side pays half).
   Returns the rows, the totals, and the holdings after the trades, so that the limits can be checked on the result. */
export function planTrades({ model, lots, cash, assets, w, env, costPct = 0.6, minTradePct = 0.5, participation = 20, sectorCap = null, date = null }) {
  const pf = buildPortfolio(lots, cash, model, env);
  const nav = pf.nav; const side = costPct / 200;
  const cur = new Map(pf.positions.map(p => [p.sym, p]));
  const secNow = new Map(); for (const p of pf.positions) secNow.set(p.sec, (secNow.get(p.sec) || 0) + p.w);
  const capped = Number.isFinite(sectorCap);
  // The weights wanted are shares of what the portfolio is worth once the costs are paid, so the sizes are worked out for that value; the costs follow from
  // the sizes, so it is settled by repeating until the two agree.
  const sized = navEff => {
    const rows = assets.map((a, i) => {
      const p = cur.get(a.sym); const px = p ? p.px : a.px;
      const curQty = p ? p.qty : 0;
      const qty = Math.floor(Math.max(w[i], 0) * navEff / px * (1 - 2e-6));
      return { sym: a.sym, name: a.s.name, sec: a.s.sec, id: a.s.id, px, curQty, curW: p ? p.w : 0, qty, dq: qty - curQty, adv: a.s.adv || 0, hi: a.hi };
    });
    // a change too small to be worth its cost is skipped (a full exit never is); a sale that is needed to get under a limit is never skipped
    const small = r => Math.abs(r.dq) * r.px < (minTradePct / 100) * nav;
    for (const r of rows) {
      if (!r.dq || r.qty === 0 || !small(r)) continue;
      const over = r.dq < 0 && ((Number.isFinite(r.hi) && r.curW > r.hi + 1e-9) || (capped && (secNow.get(r.sec) || 0) > sectorCap + 1e-9));
      if (!over) { r.qty = r.curQty; r.dq = 0; }
    }
    // skipping a sale can leave a sector over its cap once the purchases in it are made: take the excess off those purchases
    if (capped) {
      const tot = new Map();
      for (const r of rows) tot.set(r.sec, (tot.get(r.sec) || 0) + r.qty * r.px / navEff);
      for (const [sec, tt] of tot) {
        let excess = (tt - sectorCap) * navEff;
        for (const r of rows.filter(x => x.sec === sec && x.dq > 0).sort((x, y) => y.dq * y.px - x.dq * x.px)) {
          if (excess <= 1e-6) break;
          const cut = Math.min(r.dq, Math.ceil(excess / r.px));
          r.qty -= cut; r.dq -= cut; excess -= cut * r.px;
        }
      }
    }
    // the buys must be paid for by the cash and the sales; when the rounding and the costs leave too little, buy a little less of everything
    const sells = rows.filter(r => r.dq < 0).reduce((s, r) => s - r.dq * r.px, 0) * (1 - side);
    const buys = rows.filter(r => r.dq > 0).reduce((s, r) => s + r.dq * r.px, 0) * (1 + side);
    if (buys > cash + sells + 1e-6) {
      const f = Math.max((cash + sells) / buys, 0);
      for (const r of rows) if (r.dq > 0) { r.dq = Math.floor(r.dq * f); r.qty = r.curQty + r.dq; }
    }
    return { rows, cost: rows.reduce((s, r) => s + Math.abs(r.dq) * r.px, 0) * side };
  };
  let navEff = nav; let rows = null;
  for (let k = 0; k < 5; k++) {
    const r = sized(navEff); rows = r.rows;
    const next = nav - r.cost;
    if (Math.abs(next - navEff) < 0.5) break;
    navEff = next;
  }
  let curLots = lots.map(l => ({ ...l })); let curCash = cash; let cost = 0; let bought = 0; let sold = 0;
  for (const r of rows.filter(x => x.dq < 0)) { const t = applyTrade(curLots, curCash, { sym: r.sym, side: 'sell', qty: -r.dq, price: r.px }); curLots = t.lots; curCash = t.cash; sold += -r.dq * r.px; cost += -r.dq * r.px * side; }
  for (const r of rows.filter(x => x.dq > 0)) { const t = applyTrade(curLots, curCash, { sym: r.sym, side: 'buy', qty: r.dq, price: r.px, date }); curLots = t.lots; curCash = t.cash; bought += r.dq * r.px; cost += r.dq * r.px * side; }
  const cashAfter = curCash - cost;
  const after = buildPortfolio(curLots, Math.max(cashAfter, 0), model, env);
  for (const r of rows) {
    const q = after.positions.find(p => p.sym === r.sym);
    r.tgtW = q ? q.w : 0; r.value = r.dq * r.px; r.cost = Math.abs(r.value) * side;
    r.days = r.adv > 0 && r.dq ? Math.abs(r.value) / ((participation / 100) * r.adv) : 0;
    r.side = r.dq > 0 ? 'buy' : r.dq < 0 ? 'sell' : 'hold';
  }
  return { rows, nav, bought, sold, cost, turnover: nav > 0 ? (bought + sold) / nav : 0, cashAfter, lots: curLots, after, shortfall: cashAfter < -1e-6 };
}

/* ------------------------------------------------------------------ position sizing */
/* How many shares of `sym`: the number whose loss, if the stop is hit, is `riskPct` of the portfolio (or, without a stop, a two-standard-deviation week),
   cut down to what the limits allow. `binding` says what set the size: 'risk' (the risk budget), 'cash', 'size' or the id of the rule that would break. */
export function sizePosition({ model, lots, cash, rules, env, participation = 20, sym, entry, stop = null, riskPct = 0.5 }) {
  sym = String(sym || '').toUpperCase();
  const row = env && env.rowOf ? env.rowOf(sym) : null;
  const s = model.bySym.get(sym) || (row ? syntheticShare(row, model) : null);
  const pf = buildPortfolio(lots, cash, model, env);
  const nav = pf.nav;
  if (!(entry > 0) || !(nav > 0)) return { ok: false, reason: 'price' };
  const useStop = stop > 0 && stop < entry;
  let distPct; let basis;
  if (useStop) { distPct = (entry - stop) / entry * 100; basis = 'stop'; }
  else if (s) { distPct = 2 * shareVol(model, s) * Math.sqrt(5); basis = 'week'; }
  else return { ok: false, reason: 'unknown' };
  const riskQty = Math.floor((riskPct / 100) * nav / (entry * distPct / 100));
  const cap = maxBuy({ model, lots, cash, rules, sym, price: entry, env, participation });
  const qty = Math.max(Math.min(riskQty, cap.qty), 0);
  const binding = riskQty <= cap.qty ? 'risk' : cap.binding;
  const value = qty * entry;
  const sim = qty > 0 ? simulateTrade({ model, lots, cash, rules, trade: { sym, side: 'buy', qty, price: entry }, env, participation }) : null;
  return { ok: true, qty, riskQty, capQty: cap.qty, binding, value, weight: value / nav, atRisk: qty * entry * distPct / 100, atRiskPct: (qty * entry * distPct / 100) / nav * 100, distPct, basis, nav, sim };
}

/* The shares that would lower the portfolio's volatility most if a slice of it were moved into them: the diversifiers, for people with no idea what to add. */
export function suggestAdditions(model, pf, { rules, env, slice = 0.05, count = 6 } = {}) {
  if (!pf.positions.length) return [];
  const held = new Set(pf.positions.map(p => p.sym));
  const base = portfolioRisk(model, pf, { horizon: 1 }).vol;
  const minAdv = rules ? rules.limits.min_adv_value : 0;
  const out = [];
  for (const s of model.R.shares) {
    if (held.has(s.sym) || (rules && rules.blocked.includes(s.sym)) || !(s.adv >= Math.max(minAdv, 0)) || s.synthetic || !(s.px > 0)) continue;
    const positions = pf.positions.map(p => ({ ...p, w: p.w * (1 - slice) })).concat([{ sym: s.sym, name: s.name, sec: s.sec, id: s.id, w: slice, value: slice * pf.nav, px: s.px, s }]);
    const v = portfolioRisk(model, { ...pf, positions }, { horizon: 1 }).vol;
    out.push({ sym: s.sym, name: s.name, sec: s.sec, adv: s.adv, vol: v, change: v - base, stand: shareVol(model, s) * Math.sqrt(model.td) });
  }
  out.sort((a, b) => a.vol - b.vol);
  return out.slice(0, count);
}
