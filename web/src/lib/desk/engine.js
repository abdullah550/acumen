/* The Risk Desk's calculations. Pure functions: the model (risk.json) plus the person's holdings in, numbers out; nothing here touches the page.
   Units: a weight is a fraction of the portfolio's value (cash included); returns, volatilities and losses are percent; variances are percent squared per day. */

export const Z95 = 1.6449;
export const ES95 = 2.0627; // expected loss on the worst 5% of days for a normal distribution, in standard deviations

const cache = new WeakMap();

export function indexModel(R) {
  if (!R || !R.ready) return null;
  if (cache.has(R)) return cache.get(R);
  const byId = new Map(); const bySym = new Map();
  for (const s of R.shares) { byId.set(s.id, s); bySym.set(s.sym, s); }
  const med = k => { const v = R.shares.map(s => s[k]).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };
  const m = { R, K: R.factors.names.length, F: R.factors.cov, Fs: R.factors.cov_stress, byId, bySym, td: R.model.trading_days || 250, med: { sx: med('sx'), jx: med('jx') } };
  cache.set(R, m);
  return m;
}

export const loadings = s => {
  const out = [[0, Number.isFinite(s.b[0]) ? s.b[0] : 1], [1, Number.isFinite(s.b[1]) ? s.b[1] : 0]];
  if (s.sf >= 0 && Number.isFinite(s.b[2])) out.push([s.sf, s.b[2]]);
  return out;
};

/* A share the risk model does not cover (too thinly traded): market-like, with a generous allowance for its own risk. */
export function syntheticShare(row, model) {
  return { id: row.id, sym: row.sym, name: row.name, sec: row.sec || 'Other', px: row.px, adv: row.adv || 0, b: [1, 0, null], sf: -1, iv: 3.0, sm: 1, sx: model.med.sx, jm: 1, jx: model.med.jx, rv: 1, rs: 0, ret: [], sig: {}, synthetic: true };
}

/* Group lots by share, value them, and weight them. `priceOf(id)` is a live price or null; `rowOf(sym)` a row of instruments.json or null. */
export function buildPortfolio(lots, cash, model, { priceOf = () => null, rowOf = () => null } = {}) {
  const by = new Map();
  for (const l of lots || []) {
    const sym = String(l.sym || '').toUpperCase();
    const q = Number(l.qty), c = Number(l.cost);
    if (!sym || !(q > 0)) continue;
    const g = by.get(sym) || { sym, qty: 0, costValue: 0, lots: [], first: null };
    g.qty += q; g.costValue += q * (Number.isFinite(c) && c > 0 ? c : 0); g.lots.push(l);
    if (l.date && (!g.first || l.date < g.first)) g.first = l.date;
    by.set(sym, g);
  }
  const positions = []; const unknown = [];
  for (const g of by.values()) {
    let s = model.bySym.get(g.sym) || null;
    if (!s) { const row = rowOf(g.sym); if (row) s = syntheticShare(row, model); }
    if (!s) { unknown.push({ sym: g.sym, qty: g.qty }); continue; }
    const live = priceOf(s.id);
    const px = Number.isFinite(live) && live > 0 ? live : s.px;
    const value = g.qty * px;
    const cost = g.costValue > 0 ? g.costValue / g.qty : null;
    positions.push({ sym: g.sym, id: s.id, name: s.name, sec: s.sec, qty: g.qty, cost, px, value, costValue: g.costValue, pl: cost == null ? null : value - g.costValue, plPct: cost == null ? null : (px / cost - 1) * 100, first: g.first, lots: g.lots, s, w: 0 });
  }
  const invested = positions.reduce((a, p) => a + p.value, 0);
  const c = Number.isFinite(cash) && cash > 0 ? cash : 0;
  const nav = invested + c;
  for (const p of positions) p.w = nav > 0 ? p.value / nav : 0;
  positions.sort((a, b) => b.value - a.value);
  return { nav, cash: c, invested, cashW: nav > 0 ? c / nav : 0, positions, unknown };
}

const mulVec = (F, e) => F.map(row => row.reduce((a, v, j) => a + v * e[j], 0));
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q; const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/* Daily volatility of one share implied by the model, percent. */
export function shareVol(model, s) {
  const L = loadings(s);
  let v = s.iv * s.iv;
  for (const [a, ba] of L) for (const [b, bb] of L) v += ba * bb * model.F[a][b];
  return Math.sqrt(Math.max(v, 0));
}

export function exposure(model, positions) {
  const e = new Array(model.K).fill(0);
  for (const p of positions) for (const [k, b] of loadings(p.s)) e[k] += p.w * b;
  return e;
}

/* Risk of the whole portfolio: volatility, value at risk, beta, where the risk comes from, and which holdings move together. */
export function portfolioRisk(model, pf, { horizon = 1 } = {}) {
  const P = pf.positions;
  const e = exposure(model, P);
  const Fe = mulVec(model.F, e);
  let facVar = 0; for (let k = 0; k < model.K; k++) facVar += e[k] * Fe[k];
  let idioVar = 0; for (const p of P) idioVar += (p.w * p.s.iv) ** 2;
  const totVar = Math.max(facVar + idioVar, 0);
  const sd = Math.sqrt(totVar); // percent of the portfolio, per day
  const contrib = P.map(p => { let c = 0; for (const [k, b] of loadings(p.s)) c += b * Fe[k]; return p.w * (c + p.w * p.s.iv * p.s.iv); });
  const rc = contrib.map(c => (totVar > 0 ? c / totVar : 0));
  let sectorVar = 0; for (let k = 2; k < model.K; k++) sectorVar += e[k] * Fe[k];
  const split = totVar > 0 ? { market: e[0] * Fe[0] / totVar, fx: e[1] * Fe[1] / totVar, sector: sectorVar / totVar, own: idioVar / totVar } : { market: 0, fx: 0, sector: 0, own: 0 };
  const vols = P.map(p => shareVol(model, p.s));
  const wvol = P.reduce((a, p, i) => a + p.w * vols[i], 0);
  const beta = model.F[0][0] > 0 ? Fe[0] / model.F[0][0] : null;
  const sqrtH = Math.sqrt(horizon);
  // The same exposures replayed over the last two years of factor moves: no distribution assumed, but market and sector moves only
  const ser = model.R.series;
  let hist = null;
  if (ser && ser.f && ser.f[0] && P.length) {
    const T = ser.f[0].length; const sys = new Array(T);
    for (let t = 0; t < T; t++) { let a = 0; for (let k = 0; k < model.K; k++) a += e[k] * ser.f[k][t]; sys[t] = a / 100; }
    const sorted = sys.slice().sort((a, b) => a - b);
    const q = quantile(sorted, 0.05);
    hist = { var95: Math.max(-q, 0), worst: -sorted[0], days: T };
  }
  const pairs = [];
  const FB = P.map(p => { const v = new Array(model.K).fill(0); for (const [k, b] of loadings(p.s)) for (let j = 0; j < model.K; j++) v[j] += b * model.F[k][j]; return v; });
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
    let c = 0; for (const [k, b] of loadings(P[j].s)) c += FB[i][k] * b;
    const rho = c / (vols[i] * vols[j]);
    if (Number.isFinite(rho)) pairs.push({ a: P[i].sym, b: P[j].sym, rho, wa: P[i].w, wb: P[j].w });
  }
  pairs.sort((a, b) => b.rho - a.rho);
  const sumW2 = P.reduce((a, p) => a + p.w * p.w, 0);
  return {
    e, sd, vol: sd * Math.sqrt(model.td), var95: Z95 * sd * sqrtH, es95: ES95 * sd * sqrtH, horizon, beta, split, rc, contrib, vols,
    divRatio: sd > 0 ? wvol / sd : null, hist: hist && { ...hist, var95: hist.var95 * sqrtH }, pairs,
    effN: sumW2 > 0 ? (pf.invested / Math.max(pf.nav, 1e-9)) ** 2 / sumW2 : null,
    systematic: totVar > 0 ? facVar / totVar : null,
  };
}

/* ---------------------------------------------------------------- stress */
export function shareMove(model, s, sc) {
  const m = sc.mkt, x = sc.fx;
  let r = 0;
  if (m != null && x != null) r = s.jm * m + s.jx * x;
  else if (m != null) r = s.sm * m;
  else if (x != null) r = s.sx * x;
  if (sc.rate) r += sc.rate * (-model.R.scen.rate.valuation_pct_per_pp * (s.rv ?? 1) + (s.rs ?? 0));
  return r;
}

/* What a scenario does to each holding and to the whole. `horizon` is the number of trading days the stock-specific band covers. */
export function stressTest(model, pf, sc, { horizon = 21 } = {}) {
  const rows = pf.positions.map(p => { const move = shareMove(model, p.s, sc); return { sym: p.sym, id: p.id, sec: p.sec, w: p.w, move, pnl: p.value * move / 100, contrib: p.w * move }; });
  const pnl = rows.reduce((a, r) => a + r.pnl, 0);
  const pct = pf.nav > 0 ? pnl / pf.nav * 100 : 0;
  const band = Math.sqrt(pf.positions.reduce((a, p) => a + (p.w * p.s.iv) ** 2 * horizon, 0));
  const bySector = new Map();
  for (const r of rows) { const g = bySector.get(r.sec) || { sec: r.sec, w: 0, pnl: 0, contrib: 0 }; g.w += r.w; g.pnl += r.pnl; g.contrib += r.contrib; bySector.set(r.sec, g); }
  return { rows, pnl, pct, band, horizon, bySector: [...bySector.values()].sort((a, b) => a.pnl - b.pnl), after: pf.nav + pnl };
}

export function replayMove(model, s, rp) {
  const L = loadings(s);
  let r = L[0][1] * rp.mkt + L[1][1] * rp.fx;
  if (s.sf >= 0 && Number.isFinite(s.b[2])) r += s.b[2] * (rp.sec[s.sec] ?? 0);
  return r;
}

export function replayTest(model, pf, rp) {
  const rows = pf.positions.map(p => { const move = replayMove(model, p.s, rp); return { sym: p.sym, sec: p.sec, w: p.w, move, pnl: p.value * move / 100 }; });
  const pnl = rows.reduce((a, r) => a + r.pnl, 0);
  return { rows, pnl, pct: pf.nav > 0 ? pnl / pf.nav * 100 : 0 };
}

/* The size of shock that would cost `lossPct` percent of the portfolio, one driver at a time. */
export function reverseStress(model, pf, lossPct) {
  let sm = 0, sx = 0, sr = 0;
  const vp = model.R.scen.rate.valuation_pct_per_pp;
  for (const p of pf.positions) { sm += p.w * p.s.sm; sx += p.w * p.s.sx; sr += p.w * (-vp * (p.s.rv ?? 1) + (p.s.rs ?? 0)); }
  const worst21 = model.R.market.worst['21d'];
  const fxWorst = Math.max(0, ...((model.R.scen.replays || []).filter(r => r.kind === 'fx').map(r => r.fx)));
  const market = sm > 1e-9 ? -lossPct / sm : null;
  return {
    sens: { mkt: sm, fx: sx, rate: sr },
    market, fx: sx < -1e-9 ? -lossPct / sx : null, rate: sr < -1e-9 ? -lossPct / sr : null,
    marketVsWorst: market != null && worst21 ? Math.abs(market) / Math.abs(worst21) : null,
    fxVsWorst: sx < -1e-9 && fxWorst > 0 ? (-lossPct / sx) / fxWorst : null,
    fxWorst: fxWorst > 0 ? fxWorst : null,
  };
}

/* Days to sell each holding if you sold a `participation` percent share of its daily traded value, and how much of the portfolio that frees up. */
export function liquidity(pf, participation = 20, advFactor = 1) {
  const rows = pf.positions.map(p => {
    const perDay = (p.s.adv || 0) * advFactor * participation / 100;
    return { sym: p.sym, w: p.w, value: p.value, perDay, days: perDay > 0 ? p.value / perDay : Infinity };
  });
  const total = rows.reduce((a, r) => a + r.value, 0);
  const within = d => (total > 0 ? rows.reduce((a, r) => a + Math.min(r.value, r.perDay * d), 0) / total * 100 : 100);
  const worst = rows.reduce((a, r) => Math.max(a, r.days), 0);
  return { rows, worst, buckets: [1, 3, 5, 10, 20].map(d => ({ d, pct: within(d) })), participation, advFactor };
}

export function sectorWeights(pf) {
  const m = new Map();
  for (const p of pf.positions) m.set(p.sec, (m.get(p.sec) || 0) + p.w);
  return [...m.entries()].map(([sec, w]) => ({ sec, w })).sort((a, b) => b.w - a.w);
}
