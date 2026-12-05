/* Performance attribution: why the portfolio gained or lost, in the same terms the risk model uses.
   Two views of the holdings:
   - over a period (a day to a year): what the shares you hold today did, in points of the portfolio, split into the market, the rupee, sector moves and what the
     shares did on their own, and set against a market proxy by sector weight and share picking (Brinson-Fachler);
   - since you bought: the gain or loss on what you paid, split the same way.
   The split is exact: the four parts always add to the total, the last one (the shares themselves) being what the first three do not explain.
   Everything works from today's holdings. Shares already sold are not in the book, so they are not here, and prices are price changes only (no dividends). */
import { buildPortfolio } from './engine.js';

export const PARTS = [
  { id: 'mkt', label: 'The market', tip: 'What each share would have done just by moving with the market, given how strongly it normally follows it.' },
  { id: 'fx', label: 'The rupee', tip: 'What the move in USD/PKR did to each share, given how it normally reacts to the rupee.' },
  { id: 'sec', label: 'Sector moves', tip: 'What each share’s sector did beyond the market, given how closely the share follows its sector.' },
  { id: 'own', label: 'The shares themselves', tip: 'What is left once those three are taken out: each company’s own news and moves, and how well the shares were picked.' },
];

const split = (s, mv) => {
  const m = Number.isFinite(s.b[0]) ? s.b[0] : 1; const x = Number.isFinite(s.b[1]) ? s.b[1] : 0;
  const hasSec = s.sf >= 0 && Number.isFinite(s.b[2]);
  return { mkt: m * mv.f[0], fx: x * mv.f[1], sec: hasSec ? s.b[2] * mv.f[s.sf] : 0 };
};

/* How far every factor moved after a date (up to the last day in the series), in percent, compounded day by day. `covered` is false when the series
   starts after the date, in which case the move is only partly known. */
export function factorMoves(model, after) {
  const S = model.R.series; const K = model.K;
  const g = new Float64Array(K).fill(1); let days = 0;
  if (S && Array.isArray(S.dates)) {
    for (let t = 0; t < S.dates.length; t++) {
      if (!(S.dates[t] > after)) continue;
      days++;
      for (let k = 0; k < K; k++) g[k] *= 1 + S.f[k][t] / 1e4; // the series is in basis points (0.01%) a day
    }
  }
  return { f: Array.from(g, v => (v - 1) * 100), days, covered: !!(S && S.dates && S.dates.length && after >= S.dates[0]) };
}

/* The moves the model itself publishes for a window (market, rupee, each sector beyond the market), so that the figures here agree with the ones shown
   elsewhere; null when the data has none. */
function publishedMoves(model, key) {
  const fw = model.R.fwin && model.R.fwin[key];
  if (!fw || !Number.isFinite(fw.mkt) || !Number.isFinite(fw.fx)) return null;
  const f = new Array(model.K).fill(0); f[0] = fw.mkt; f[1] = fw.fx;
  model.R.factors.names.forEach((n, k) => { if (k >= 2 && fw.sec && Number.isFinite(fw.sec[n])) f[k] = fw.sec[n]; });
  return { f, days: null, covered: true };
}

const zero = () => ({ mkt: 0, fx: 0, sec: 0, own: 0 });
const addTo = (a, b) => { for (const k of ['mkt', 'fx', 'sec', 'own']) a[k] += b[k] || 0; return a; };
const scale = (a, f) => ({ mkt: a.mkt * f, fx: a.fx * f, sec: a.sec * f, own: a.own * f });

/* ------------------------------------------------------------------ over a period */
/* What today's holdings did between the start and the end of one of the model's windows (key '1d' … '1y').
   A lot bought inside the window counts from the day it was bought, at what was paid; the money for it is treated as sitting in the shares at the start,
   so the sector weights add up. Lots bought before the window, or with no date, are taken to have been held all through it. Cash earns nothing here.
   Amounts are in PKR; `points` are percentage points of the portfolio's value at the start of the window. */
export function windowAttribution({ model, lots, cash, key, env = {} }) {
  const R = model.R; const wi = R.windows.keys.indexOf(key);
  if (wi < 0) return null;
  const [start, end] = R.windows.dates[key];
  const pf = buildPortfolio(lots, cash, model, env);
  if (!pf.positions.length) return null;
  const mvWin = publishedMoves(model, key) || factorMoves(model, start);
  const cache = new Map(); const from = d => { if (!cache.has(d)) cache.set(d, factorMoves(model, d)); return cache.get(d); };
  const rows = []; const missing = [];
  for (const p of pf.positions) {
    const s = p.s; const r = Array.isArray(s.ret) ? s.ret[wi] : null;
    let startVal = 0; let gain = 0; let noHistory = false; let bought = false;
    const parts = zero();
    for (const l of p.lots) {
      const q = Number(l.qty); const cost = Number(l.cost);
      if (l.date && l.date > start && cost > 0) {
        const cap = q * cost; const pt = split(s, from(l.date));
        startVal += cap; gain += q * (p.px - cost); bought = true;
        parts.mkt += cap * pt.mkt / 100; parts.fx += cap * pt.fx / 100; parts.sec += cap * pt.sec / 100;
      } else if (Number.isFinite(r) && r > -100) {
        const v1 = q * p.px; const v0 = v1 / (1 + r / 100); const pt = split(s, mvWin);
        startVal += v0; gain += v1 - v0;
        parts.mkt += v0 * pt.mkt / 100; parts.fx += v0 * pt.fx / 100; parts.sec += v0 * pt.sec / 100;
      } else { noHistory = true; startVal += q * p.px; }
    }
    parts.own = gain - parts.mkt - parts.fx - parts.sec;
    if (noHistory) missing.push(p.sym);
    rows.push({ sym: p.sym, name: p.name, sector: p.sec, px: p.px, qty: p.qty, startVal, gain, parts, noHistory, bought, ret: startVal > 0 ? gain / startVal * 100 : null });
  }
  const nav0 = rows.reduce((a, r) => a + r.startVal, 0) + pf.cash;
  const total = zero(); let gain = 0;
  for (const r of rows) { r.startW = nav0 > 0 ? r.startVal / nav0 : 0; r.points = scale(r.parts, nav0 > 0 ? 100 / nav0 : 0); r.contrib = nav0 > 0 ? r.gain / nav0 * 100 : 0; addTo(total, r.points); gain += r.gain; }
  rows.sort((a, b) => Math.abs(b.contrib) - Math.abs(a.contrib));
  return { key, start, end, rows, cash: pf.cash, nav0, nav1: pf.nav, gain, ret: nav0 > 0 ? gain / nav0 * 100 : 0, points: total, missing, unknown: pf.unknown, moves: { mkt: mvWin.f[0], fx: mvWin.f[1] }, covered: mvWin.covered };
}

/* ------------------------------------------------------------------ against the market proxy */
/* Brinson-Fachler: the gap to the market proxy (every share in the model, weighted by free-float value) split into what holding different sector weights
   (and cash) did, what choosing different shares within a sector did, and the two together. Points of return; they add to portfolio minus proxy exactly. */
export function brinson(att, R) {
  const b = R.bench;
  if (!att || !b || !b.w || !b.ret || !b.ret[att.key] || !(att.nav0 > 0)) return null;
  const wsum = Object.values(b.w).reduce((a, v) => a + v, 0);
  if (!(wsum > 0)) return null;
  const Wb = new Map(Object.entries(b.w).map(([s, v]) => [s, v / wsum]));
  const sectorRet = s => (Number.isFinite(b.ret[att.key][s]) ? b.ret[att.key][s] : null);
  let Rb = 0; for (const [s, w] of Wb) Rb += w * (sectorRet(s) ?? 0);
  const mine = new Map();
  for (const r of att.rows) { const o = mine.get(r.sector) || { start: 0, gain: 0, syms: [] }; o.start += r.startVal; o.gain += r.gain; o.syms.push(r.sym); mine.set(r.sector, o); }
  const lines = [];
  for (const sec of new Set([...Wb.keys(), ...mine.keys()])) {
    const m = mine.get(sec);
    const wp = m ? m.start / att.nav0 : 0; const wb = Wb.get(sec) || 0;
    if (!wp && !wb) continue;
    const rb = sectorRet(sec) ?? Rb;
    const rp = m && m.start > 0 ? m.gain / m.start * 100 : rb;
    lines.push({ sector: sec, wp, wb, rp, rb, alloc: (wp - wb) * (rb - Rb), pick: wb * (rp - rb), both: (wp - wb) * (rp - rb), syms: m ? m.syms : [] });
  }
  const wc = att.cash / att.nav0;
  if (wc > 0) lines.push({ sector: 'Cash', cash: true, wp: wc, wb: 0, rp: 0, rb: 0, alloc: wc * (0 - Rb), pick: 0, both: 0, syms: [] });
  for (const l of lines) l.total = l.alloc + l.pick + l.both;
  lines.sort((a, c) => Math.abs(c.total) - Math.abs(a.total));
  const sum = k => lines.reduce((a, l) => a + l[k], 0);
  return { label: b.label, bench: Rb, portfolio: att.ret, active: att.ret - Rb, lines, alloc: sum('alloc'), pick: sum('pick'), both: sum('both'), cashEffect: wc > 0 ? wc * (0 - Rb) : 0 };
}

/* ------------------------------------------------------------------ since you bought */
/* The gain or loss on what was paid, split the same way, from each lot's purchase date. A lot with no cost is left out (its gain is unknown); a lot with no date,
   or bought before the factor history begins, cannot be split and its gain is shown apart. Amounts in PKR. */
export function sinceAttribution({ model, lots, cash, env = {} }) {
  const pf = buildPortfolio(lots, cash, model, env);
  if (!pf.positions.length) return null;
  const cache = new Map(); const from = d => { if (!cache.has(d)) cache.set(d, factorMoves(model, d)); return cache.get(d); };
  const rows = []; let skipped = 0;
  for (const p of pf.positions) {
    const parts = zero(); let cost = 0; let value = 0; let gain = 0; let unsplit = 0; let noCost = 0;
    for (const l of p.lots) {
      const q = Number(l.qty); const c = Number(l.cost);
      if (!(c > 0)) { noCost++; skipped++; continue; }
      const cap = q * c; const g = q * (p.px - c);
      cost += cap; value += q * p.px; gain += g;
      const mv = l.date ? from(l.date) : null;
      if (mv && mv.covered) {
        const pt = split(p.s, mv); const part = { mkt: cap * pt.mkt / 100, fx: cap * pt.fx / 100, sec: cap * pt.sec / 100 };
        part.own = g - part.mkt - part.fx - part.sec; addTo(parts, part);
      } else unsplit += g;
    }
    if (!(cost > 0)) { rows.push({ sym: p.sym, name: p.name, sector: p.sec, qty: p.qty, px: p.px, cost: null, value: p.value, gain: null, pct: null, parts: zero(), unsplit: 0, noCost, first: p.first }); continue; }
    rows.push({ sym: p.sym, name: p.name, sector: p.sec, qty: p.qty, px: p.px, cost, value, gain, pct: gain / cost * 100, parts, unsplit, noCost, first: p.first });
  }
  const known = rows.filter(r => r.gain != null);
  const total = zero(); let gain = 0; let cost = 0; let unsplit = 0;
  for (const r of known) { addTo(total, r.parts); gain += r.gain; cost += r.cost; unsplit += r.unsplit; }
  known.sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain));
  const rest = rows.filter(r => r.gain == null);
  return { rows: [...known, ...rest], parts: total, gain, cost, ret: cost > 0 ? gain / cost * 100 : null, unsplit, skipped, unknown: pf.unknown, nav: pf.nav };
}
