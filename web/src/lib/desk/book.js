/* The holdings book: what the person owns, the limits they set, their price levels and the log of alerts. It lives in this browser only (localStorage)
   and is never sent anywhere. Everything that parses or builds lots is a pure function; the `Book` object is the only thing that touches storage. */

import { uid } from '../util.js';

const KEY = 'acumen.desk.v1';
const fresh = () => ({ v: 1, lots: [], cash: 0, rules: { limits: {}, off: {}, blocked: [] }, levels: [], log: [], muted: {}, settings: { participation: 20, horizon: 21 }, updated: null });

let mem = null;
const subs = new Set();

function load() {
  if (mem) return mem;
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { raw = null; }
  const f = fresh();
  mem = raw && typeof raw === 'object' ? { ...f, ...raw, rules: { ...f.rules, ...(raw.rules || {}) }, settings: { ...f.settings, ...(raw.settings || {}) } } : f;
  for (const k of ['lots', 'levels', 'log']) if (!Array.isArray(mem[k])) mem[k] = [];
  return mem;
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* storage unavailable: the book lives for this visit only */ } }
function touch() { mem.updated = new Date().toISOString(); save(); subs.forEach(fn => fn()); }

export const cleanSym = s => String(s || '').trim().toUpperCase().replace(/^PSX:/, '');
const SYM_RX = /^[A-Z0-9]{1,12}$/;

/* "2025-03-12", "12/03/2025" or "12-03-2025" (day first, as in Pakistan) to "2025-03-12"; null when it is not a date. */
export function cleanDate(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; } else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) { d = +m[1]; mo = +m[2]; y = +m[3]; } else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const num = x => { const t = String(x ?? '').replace(/,/g, '').trim(); return t === '' ? NaN : Number(t); };

/* A lot from loose input, or a thrown Error saying what is wrong. */
export function normaliseLot(l) {
  const sym = cleanSym(l.sym);
  if (!SYM_RX.test(sym)) throw new Error(`“${l.sym}” is not a share symbol`);
  const qty = Math.floor(num(l.qty));
  if (!(qty > 0)) throw new Error(`Quantity for ${sym} must be a whole number above zero`);
  const cost = l.cost === '' || l.cost == null ? null : num(l.cost);
  if (cost != null && !(cost >= 0)) throw new Error(`Cost for ${sym} must be a number`);
  const date = l.date ? cleanDate(l.date) : null;
  if (l.date && !date) throw new Error(`Date for ${sym} should look like 2025-03-12 or 12/03/2025`);
  const stop = l.stop === '' || l.stop == null ? null : num(l.stop);
  return { id: l.id || uid(), sym, qty, cost, date, stop: Number.isFinite(stop) && stop > 0 ? stop : null, note: l.note ? String(l.note).slice(0, 80) : '' };
}

/* How one pasted row is divided: tabs, semicolons, commas right after the symbol, otherwise spaces (so "OGDC 500 1,050.25" keeps its thousands comma). */
const delimOf = line => (line.includes('\t') ? '\t' : line.includes(';') ? ';' : /^[^\s,]+\s*,/.test(line) ? ',' : null);

/* Split a row at the delimiter, but not inside double quotes, so a cost exported as "1,050.25" stays one field. */
function splitRow(line, delim) {
  if (!delim) return line.split(/\s+/).map(x => x.replace(/^"|"$/g, ''));
  const out = []; let cur = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; } else if (c === delim && !quoted) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

/* Pasted rows from a broker statement or a spreadsheet: symbol, quantity, average cost, optional date and note. Commas, tabs, semicolons or spaces. */
export function parseHoldings(text) {
  const lots = []; const errors = [];
  const lines = String(text || '').split(/\r?\n/);
  let first = true;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const f = splitRow(line, delimOf(line)).map(x => x.trim());
    if (first) { // a header row names its columns and has no number among them
      first = false;
      if (f.length > 1 && !Number.isFinite(num(f[1])) && (/^(symbol|ticker|scrip|script|stock|share|company|name|code|instrument)/i.test(f[0]) || !f.slice(1).some(x => Number.isFinite(num(x))))) return;
    }
    try { lots.push(normaliseLot({ sym: f[0], qty: f[1], cost: f[2], date: f[3], note: f.slice(4).join(' ') })); } catch (e) { errors.push({ line: i + 1, text: line.slice(0, 60), why: e.message }); }
  });
  return { lots, errors };
}

/* Open long PSX positions of the trade journal, as lots. */
export function lotsFromJournal(journal) {
  return (journal || []).filter(t => t && t.status === 'open' && t.market === 'psx' && t.dir !== 'short' && t.qty > 0 && t.sym)
    .map(t => normaliseLot({ sym: t.sym, qty: t.qty, cost: t.entry, date: t.opened, stop: t.stop, note: 'From My positions' }));
}

/* A worked example: the most traded shares, at most two per sector, with one position and one sector deliberately over the default limits. */
export function sampleBook(model, nav = 1000000) {
  const shares = model.R.shares.filter(s => s.px > 0 && s.adv > 0).slice().sort((a, b) => b.adv - a.adv);
  const per = {}; const pick = [];
  for (const s of shares) {
    if ((per[s.sec] || 0) >= 2) continue;
    per[s.sec] = (per[s.sec] || 0) + 1; pick.push(s);
    if (pick.length >= 9) break;
  }
  const weights = [0.16, 0.12, 0.11, 0.10, 0.09, 0.09, 0.08, 0.08, 0.07];
  const asof = new Date(model.R.asof + 'T00:00:00Z');
  const lots = pick.map((s, i) => {
    const d = new Date(asof - (45 + i * 37) * 86400000).toISOString().slice(0, 10);
    return normaliseLot({ id: `sample${i}`, sym: s.sym, qty: Math.max(1, Math.floor(nav * weights[i] / s.px)), cost: Math.round(s.px * (1 + ((i % 5) - 2) * 0.05) * 100) / 100, date: d, note: 'Sample' });
  });
  const spent = lots.reduce((a, l) => a + l.qty * s_px(model, l.sym), 0);
  return { lots, cash: Math.max(0, Math.round(nav - spent)) };
}
const s_px = (model, sym) => (model.bySym.get(sym) || {}).px || 0;

export const Book = {
  get: () => load(),
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  lots: () => load().lots,
  addLot(l) { const lot = normaliseLot(l); load().lots.push(lot); touch(); return lot; },
  addLots(list) { const m = load(); for (const l of list) m.lots.push(normaliseLot(l)); touch(); return list.length; },
  updateLot(id, patch) { const m = load(); const i = m.lots.findIndex(l => l.id === id); if (i < 0) return null; m.lots[i] = normaliseLot({ ...m.lots[i], ...patch, id }); touch(); return m.lots[i]; },
  removeLot(id) { const m = load(); m.lots = m.lots.filter(l => l.id !== id); touch(); },
  clearLots() { load().lots = []; touch(); },
  replace({ lots, cash }) { const m = load(); m.lots = lots.map(normaliseLot); m.cash = Number.isFinite(cash) && cash > 0 ? cash : 0; touch(); },
  cash: () => load().cash || 0,
  setCash(x) { const v = num(x); load().cash = Number.isFinite(v) && v > 0 ? v : 0; touch(); },
  rules: () => load().rules,
  setLimit(id, v) { const m = load(); if (Number.isFinite(v)) m.rules.limits[id] = v; else delete m.rules.limits[id]; touch(); },
  setOff(id, off) { const m = load(); if (off) m.rules.off[id] = true; else delete m.rules.off[id]; touch(); },
  setBlocked(list) { load().rules.blocked = [...new Set(list.map(cleanSym).filter(s => SYM_RX.test(s)))]; touch(); },
  resetRules() { load().rules = { limits: {}, off: {}, blocked: [] }; touch(); },
  settings: () => load().settings,
  setSetting(k, v) { load().settings[k] = v; touch(); },
  levels: () => load().levels,
  addLevel({ sym, dir, px, note }) {
    const s = cleanSym(sym); const p = num(px);
    if (!SYM_RX.test(s) || !(p > 0) || !['above', 'below'].includes(dir)) throw new Error('Give a share, a direction and a price');
    const lv = { id: uid(), sym: s, dir, px: p, note: note ? String(note).slice(0, 80) : '', created: new Date().toISOString().slice(0, 10), muted: false };
    load().levels.push(lv); touch(); return lv;
  },
  removeLevel(id) { const m = load(); m.levels = m.levels.filter(l => l.id !== id); touch(); },
  muteLevel(id, muted) { const m = load(); const l = m.levels.find(x => x.id === id); if (l) { l.muted = !!muted; touch(); } },
  log: () => load().log,
  /* Remember when each alert first appeared and when it cleared. Returns key -> first-seen time. Writes only when something changed. */
  recordAlerts(alerts, now) {
    const m = load(); let changed = false;
    const active = new Map(m.log.filter(e => !e.resolved).map(e => [e.key, e]));
    const seen = new Set();
    for (const a of alerts) {
      seen.add(a.key);
      const e = active.get(a.key);
      if (e) { if (e.sev !== a.sev || e.title !== a.title) { e.sev = a.sev; e.title = a.title; changed = true; } } else { const ne = { key: a.key, kind: a.kind, sym: a.sym || null, sev: a.sev, title: a.title, first: now, resolved: null }; m.log.push(ne); active.set(a.key, ne); changed = true; }
    }
    for (const e of m.log) if (!e.resolved && !seen.has(e.key)) { e.resolved = now; changed = true; }
    if (m.log.length > 300) { m.log = [...m.log.filter(e => !e.resolved), ...m.log.filter(e => e.resolved).slice(-(300 - m.log.filter(e => !e.resolved).length))]; changed = true; }
    if (changed) save();
    return new Map(m.log.filter(e => !e.resolved).map(e => [e.key, e.first]));
  },
  mute(key, until) { const m = load(); m.muted[key] = until; touch(); },
  unmute(key) { const m = load(); delete m.muted[key]; touch(); },
  isMuted: (key, today) => { const u = load().muted[key]; return !!u && u >= today; },
  exportData() { const m = load(); return { app: 'acumen', kind: 'desk-data', version: 1, exported_at: new Date().toISOString(), lots: m.lots, cash: m.cash, rules: m.rules, levels: m.levels, settings: m.settings }; },
  importData(obj, { replace = false } = {}) {
    if (!obj || obj.app !== 'acumen' || obj.kind !== 'desk-data') throw new Error('Not an Acumen Risk Desk file');
    const m = load();
    const lots = (obj.lots || []).map(normaliseLot);
    let added = lots.length;
    if (replace) { m.lots = lots; m.cash = Number(obj.cash) > 0 ? Number(obj.cash) : 0; } else { added = 0; const have = new Set(m.lots.map(l => l.id)); for (const l of lots) if (!have.has(l.id)) { m.lots.push(l); added++; } if (!(m.cash > 0) && Number(obj.cash) > 0) m.cash = Number(obj.cash); }
    if (obj.rules && typeof obj.rules === 'object') m.rules = { limits: { ...m.rules.limits, ...(obj.rules.limits || {}) }, off: { ...m.rules.off, ...(obj.rules.off || {}) }, blocked: [...new Set([...(m.rules.blocked || []), ...((obj.rules.blocked) || [])])] };
    if (Array.isArray(obj.levels)) { const have = new Set(m.levels.map(l => l.id)); for (const l of obj.levels) if (l && l.id && !have.has(l.id)) m.levels.push(l); }
    touch();
    return added;
  },
  exportCsv() {
    const q = v => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
    return ['symbol,quantity,average_cost,date,note', ...load().lots.map(l => [l.sym, l.qty, l.cost ?? '', l.date ?? '', q(l.note || '')].join(','))].join('\n');
  },
  reset() { mem = fresh(); touch(); },
  _forget() { mem = null; }, // tests
};
