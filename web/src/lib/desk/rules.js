/* The compliance engine: limits on position size, sector, cash, risk and liquidity, checked against the holdings, and checked again on a trade
   before it is made. Limits start from the configuration (risk.json "defaults") and are the person's to change. Pure functions. */

import { buildPortfolio, portfolioRisk, stressTest, liquidity, sectorWeights } from './engine.js';

export const RULES = [
  { id: 'max_position_pct', label: 'Largest single position', kind: 'max', unit: '%', group: 'Concentration', hint: 'No one share may be more than this share of the portfolio.' },
  { id: 'max_sector_pct', label: 'Largest sector', kind: 'max', unit: '%', group: 'Concentration', hint: 'No one sector may be more than this share of the portfolio.' },
  { id: 'min_positions', label: 'Number of holdings', kind: 'min', unit: '', group: 'Concentration', hint: 'At least this many different shares, so no one company decides the result.' },
  { id: 'min_cash_pct', label: 'Cash at least', kind: 'min', unit: '%', group: 'Cash', hint: 'Cash kept back for opportunities and for bad days.' },
  { id: 'max_cash_pct', label: 'Cash at most', kind: 'max', unit: '%', group: 'Cash', hint: 'Cash beyond this is money not working.' },
  { id: 'max_vol_pct', label: 'Volatility, per year', kind: 'max', unit: '%', group: 'Risk', hint: 'How much the portfolio typically swings in a year, from the risk model.' },
  { id: 'max_var_pct', label: 'One-day value at risk (95%)', kind: 'max', unit: '%', group: 'Risk', hint: 'On 1 day in 20 the portfolio would lose at least this much.' },
  { id: 'max_beta', label: 'Beta to the KSE-100', kind: 'max', unit: '', group: 'Risk', hint: 'How much the portfolio moves for each 1% move of the market.' },
  { id: 'max_stress_loss_pct', label: 'Loss if the market falls 20%', kind: 'max', unit: '%', group: 'Risk', hint: 'The stress test on the Stress tests tab, with a 20% market fall.' },
  { id: 'max_days_to_sell', label: 'Days to sell the slowest holding', kind: 'max', unit: ' days', group: 'Liquidity', hint: 'Selling no more than the share of a day’s trading set under Liquidity.' },
  { id: 'min_adv_value', label: 'Daily trading of each holding', kind: 'min', unit: ' PKR', group: 'Liquidity', hint: 'Every holding should trade at least this much value a day, so it can be sold.' },
];
export const RULE_BY_ID = Object.fromEntries(RULES.map(r => [r.id, r]));
export const GROUPS = ['Concentration', 'Cash', 'Risk', 'Liquidity'];

const FALLBACK = { max_position_pct: 10, max_sector_pct: 30, min_cash_pct: 5, max_cash_pct: 50, min_positions: 8, max_vol_pct: 25, max_var_pct: 2.5, max_beta: 1.2, max_stress_loss_pct: 25, max_days_to_sell: 5, min_adv_value: 1000000, warn_at: 0.9 };

/* The limits in force: the configured defaults with the person's own values on top. `off` switches a rule off without losing its value. */
export function resolveLimits(defaults, mine) {
  const lim = { ...FALLBACK, ...(defaults || {}) };
  const own = (mine && mine.limits) || {};
  for (const k of Object.keys(own)) if (Number.isFinite(own[k])) lim[k] = own[k];
  return { limits: lim, off: { ...((mine && mine.off) || {}) }, blocked: ((mine && mine.blocked) || []).map(s => String(s).toUpperCase()) };
}

export function statusOf(kind, value, limit, warnAt = 0.9) {
  if (!Number.isFinite(value) || !Number.isFinite(limit)) return 'off';
  if (kind === 'max') return value > limit + 1e-9 ? 'breach' : value >= limit * warnAt ? 'warn' : 'ok';
  return value < limit - 1e-9 ? 'breach' : value <= limit / warnAt ? 'warn' : 'ok';
}

/* Check every rule. `ctx` carries what the checks share, so a caller that has computed risk or stress already does not repeat it. */
export function evaluate({ model, pf, rules, participation = 20, risk, crash }) {
  const { limits, off, blocked } = rules;
  const P = pf.positions;
  if (!P.length) return { results: [], summary: { breach: 0, warn: 0, ok: 0 }, empty: true, limits };
  const rk = risk || portfolioRisk(model, pf, { horizon: 1 });
  const loss = crash != null ? crash : -stressTest(model, pf, { mkt: -20, fx: null, rate: 0 }).pct;
  const liq = liquidity(pf, participation);
  const secs = sectorWeights(pf);
  const warnAt = limits.warn_at || 0.9;
  const out = [];
  const add = (id, value, items = [], extra = {}) => {
    const def = RULE_BY_ID[id];
    const limit = limits[id];
    const disabled = !!off[id];
    const status = disabled ? 'off' : statusOf(def.kind, value, limit, warnAt);
    out.push({ ...def, limit, value, status, disabled, items, headroom: Number.isFinite(value) ? (def.kind === 'max' ? limit - value : value - limit) : null, ...extra });
  };
  const top = P.reduce((a, p) => (p.w > a.w ? p : a), P[0]);
  add('max_position_pct', top.w * 100, P.filter(p => p.w * 100 > limits.max_position_pct + 1e-9).map(p => ({ label: p.sym, value: p.w * 100 })), { at: top.sym });
  add('max_sector_pct', secs[0].w * 100, secs.filter(s => s.w * 100 > limits.max_sector_pct + 1e-9).map(s => ({ label: s.sec, value: s.w * 100 })), { at: secs[0].sec });
  add('min_positions', P.length);
  add('min_cash_pct', pf.cashW * 100);
  add('max_cash_pct', pf.cashW * 100);
  add('max_vol_pct', rk.vol);
  add('max_var_pct', rk.var95);
  add('max_beta', rk.beta);
  add('max_stress_loss_pct', loss);
  const slow = liq.rows.filter(r => r.days > limits.max_days_to_sell).sort((a, b) => b.days - a.days);
  add('max_days_to_sell', Number.isFinite(liq.worst) ? liq.worst : 1e9, slow.map(r => ({ label: r.sym, value: r.days })), { at: liq.rows.reduce((a, r) => (r.days > a.days ? r : a), liq.rows[0]).sym });
  const thin = P.filter(p => (p.s.adv || 0) < limits.min_adv_value).sort((a, b) => (a.s.adv || 0) - (b.s.adv || 0));
  const lowest = P.reduce((a, p) => ((p.s.adv || 0) < (a.s.adv || 0) ? p : a), P[0]);
  add('min_adv_value', lowest.s.adv || 0, thin.map(p => ({ label: p.sym, value: p.s.adv || 0 })), { at: lowest.sym });
  const hit = P.filter(p => blocked.includes(p.sym));
  out.push({ id: 'blocked', label: 'Shares you excluded', kind: 'max', unit: '', group: 'Concentration', hint: 'Shares you listed as not allowed in this portfolio.', limit: 0, value: hit.length, status: hit.length ? 'breach' : 'ok', disabled: false, items: hit.map(p => ({ label: p.sym, value: p.w * 100 })), headroom: null });
  const summary = { breach: 0, warn: 0, ok: 0 };
  for (const r of out) if (r.status in summary) summary[r.status]++;
  return { results: out, summary, empty: false, limits };
}

/* ---------------------------------------------------------------- what-if trades */
/* Apply a trade to the lots and cash. A purchase is a new lot at the trade price; a sale takes from the oldest lots first. Cash may go negative:
   that is the shortfall the person would have to fund, and the cash rules will say so. */
export function applyTrade(lots, cash, { sym, side, qty, price, date }) {
  sym = String(sym).toUpperCase();
  const q = Math.max(0, Math.floor(Number(qty) || 0));
  if (!q || !(price > 0)) return { lots: lots.map(l => ({ ...l })), cash, qty: 0 };
  if (side === 'sell') {
    let left = q;
    const mine = lots.filter(l => String(l.sym).toUpperCase() === sym).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const taken = new Map();
    for (const l of mine) { if (left <= 0) break; const t = Math.min(l.qty, left); taken.set(l.id, t); left -= t; }
    const sold = q - left;
    const next = lots.map(l => (taken.has(l.id) ? { ...l, qty: l.qty - taken.get(l.id) } : { ...l })).filter(l => l.qty > 0);
    return { lots: next, cash: cash + sold * price, qty: sold };
  }
  return { lots: [...lots.map(l => ({ ...l })), { id: 'whatif', sym, qty: q, cost: price, date: date || null }], cash: cash - q * price, qty: q };
}

/* The shares or sectors a trade newly pushes over a limit, or pushes further over one they were already over. A breach already in place elsewhere
   (another share over the size limit, say) must not hide them. Rules that are newly broken as a whole are reported by `newBreaches` instead. */
function offenders(before, after, skip) {
  const was = new Map(before.ev.results.map(r => [r.id, r]));
  const out = [];
  for (const r of after.ev.results) {
    if (r.disabled || skip.has(r.id) || !r.items || !r.items.length) continue;
    const old = new Map((((was.get(r.id) || {}).items) || []).map(i => [i.label, i.value]));
    for (const i of r.items) {
      const v = old.get(i.label);
      if (v === undefined) out.push({ id: r.id, label: r.label, item: i.label, value: i.value, limit: r.limit, why: 'new' });
      else if (r.kind === 'max' ? i.value > v + 1e-9 : i.value < v - 1e-9) out.push({ id: r.id, label: r.label, item: i.label, value: i.value, limit: r.limit, why: 'deeper' });
    }
  }
  return out;
}

/* Before and after a trade: every rule, the risk, and which rules the trade newly breaks or fixes. */
export function simulateTrade({ model, lots, cash, rules, trade, env, participation = 20 }) {
  const before = buildPortfolio(lots, cash, model, env);
  const ap = applyTrade(lots, cash, trade);
  const after = buildPortfolio(ap.lots, ap.cash, model, env);
  const run = pf => {
    const risk = portfolioRisk(model, pf, { horizon: 1 });
    return { pf, risk, ev: evaluate({ model, pf, rules, participation, risk }) };
  };
  const b = run(before), a = run(after);
  const byId = new Map(b.ev.results.map(r => [r.id, r]));
  const newBreaches = [], fixed = [], worse = [];
  for (const r of a.ev.results) {
    const was = byId.get(r.id);
    const wasStatus = was ? was.status : 'ok';
    if (r.status === 'breach' && wasStatus !== 'breach') newBreaches.push(r);
    else if (r.status !== 'breach' && wasStatus === 'breach') fixed.push(r);
    else if (r.status === 'breach' && was && Math.abs(r.value - was.value) > 1e-9 && ((r.kind === 'max' && r.value > was.value) || (r.kind === 'min' && r.value < was.value))) worse.push(r);
  }
  const over = offenders(b, a, new Set(newBreaches.map(r => r.id)));
  return { before: b, after: a, applied: ap.qty, cashAfter: ap.cash, newBreaches, fixed, worse, over, ok: !newBreaches.length && !worse.length && !over.length };
}

/* What stops a trade from being clean: a rule it newly breaks, a breach it deepens, a share or sector it pushes over a limit. Worst first.
   Without `useCash` the cash minimum is left out (the buyer is counting on selling something to pay for it). */
export function blockers(sim, useCash = true) {
  const keep = r => useCash || r.id !== 'min_cash_pct';
  return [...sim.newBreaches.filter(keep), ...sim.worse.filter(keep), ...sim.over.filter(keep)];
}

/* The most shares of `sym` that can be bought without a new breach (and without spending more than the cash, unless `useCash` is false). */
export function maxBuy({ model, lots, cash, rules, sym, price, env, participation = 20, useCash = true, cap = 5e8 }) {
  sym = String(sym).toUpperCase();
  if (rules.blocked.includes(sym)) return { qty: 0, binding: 'blocked' };
  if (!(price > 0)) return { qty: 0, binding: 'price' };
  const nav = buildPortfolio(lots, cash, model, env).nav;
  const hi = Math.floor(Math.min(useCash ? cash / price : Infinity, Math.max(nav, cash) * 3 / price, cap / price));
  const fits = q => (q <= 0 ? true : blockers(simulateTrade({ model, lots, cash, rules, trade: { sym, side: 'buy', qty: q, price }, env, participation }), useCash).length === 0);
  if (hi <= 0) return { qty: 0, binding: useCash ? 'cash' : 'price' };
  if (fits(hi)) return { qty: hi, binding: useCash ? 'cash' : 'size' };
  let lo = 0, up = hi;
  while (up - lo > 1) { const mid = Math.floor((lo + up) / 2); if (fits(mid)) lo = mid; else up = mid; }
  const s = simulateTrade({ model, lots, cash, rules, trade: { sym, side: 'buy', qty: lo + 1, price }, env, participation });
  const first = blockers(s, useCash)[0];
  return { qty: lo, binding: first ? first.id : 'limit' };
}
