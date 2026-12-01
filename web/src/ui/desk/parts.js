/* Small pieces the Risk Desk tabs share. */
import { h } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import { chip } from '../kit.js';
import { STATUS, pc } from './ctx.js';
import { fmtRule } from '../../lib/desk/radar.js';

export const kv = (k, v) => h('span', null, h('span', { class: 'muted' }, k + ' '), v);
export const dash = () => h('span', { class: 'muted' }, F.NA);
export const TH = (text, cls, title) => h('th', { class: cls, scope: 'col', title: title || null }, text);

export const statusChip = st => { const m = STATUS[st] || STATUS.off; return chip(m.text, m.tone); };

/* A thin bar: `value` out of `max`, tone up | down | warn | acc. */
export function bar(value, max, tone = 'acc') {
  const w = max > 0 && F.isNum(value) ? Math.max(0, Math.min(100, value / max * 100)) : 0;
  return h('span', { class: ['dk-bar', tone], 'aria-hidden': 'true' }, h('i', { style: { width: w + '%' } }));
}

/* The figure of a rule, in the unit the rule is set in. */
export function ruleText(r, which = 'value') {
  const v = which === 'limit' ? r.limit : r.value;
  if (!F.isNum(v) || v >= 1e8 && r.unit === ' days') return F.NA;
  if (r.id === 'min_positions') return F.int(v);
  if (r.unit === ' days' && v < 0.1) return 'under a day';
  if (r.id === 'max_beta') return F.num(v, 2);
  return fmtRule(v, r.unit);
}

/* A meter for one limit: the fill is the current value, the tick is the limit. */
export function meter(r) {
  const lim = r.limit; const v = F.isNum(r.value) ? r.value : 0;
  const top = Math.max((F.isNum(lim) ? lim : 0) * 1.4, v * 1.08, 1e-9);
  const tone = r.status === 'breach' ? 'bad' : r.status === 'warn' ? 'warn' : r.status === 'off' ? 'off' : 'ok';
  return h('div', { class: 'dk-meter', role: 'img', 'aria-label': `${r.label}: ${ruleText(r)} against a limit of ${ruleText(r, 'limit')}` },
    h('div', { class: 'dk-meter-t' }, h('div', { class: ['dk-meter-f', tone], style: { width: Math.min(100, v / top * 100) + '%' } }), F.isNum(lim) ? h('div', { class: 'dk-meter-l', style: { left: Math.min(100, lim / top * 100) + '%' } }) : null));
}

export function noteLine(...kids) { return h('p', { class: 'muted fs-sm dk-note' }, ...kids); }

/* Loss figures read worse when plain: "Loses 12.4% (PKR 124,000)". */
export const lossText = (pctVal, pnl, pkrFn) => `${pctVal < 0 ? 'Loses' : 'Gains'} ${pc(Math.abs(pctVal))} (${pkrFn(Math.abs(pnl))})`;

export function numberInput({ value, step = 'any', min, max, placeholder, onChange, cls = '', width, ariaLabel }) {
  const el = h('input', { class: ['input mono', cls], type: 'text', inputmode: 'decimal', autocomplete: 'off', value: value == null ? '' : String(value), placeholder: placeholder || null, 'aria-label': ariaLabel || null, style: width ? { width } : null });
  el.addEventListener('change', () => {
    const raw = el.value.replace(/,/g, '').trim();
    if (raw === '') return onChange(null, el);
    const n = Number(raw);
    if (!Number.isFinite(n)) { el.value = value == null ? '' : String(value); return; }
    const c = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    el.value = String(c);
    onChange(c, el);
  });
  void step;
  return el;
}

/* One shared <datalist> of PSX share symbols, so every symbol box can suggest them. */
export function symbolList(ctx) {
  const id = 'dk-syms';
  let dl = document.getElementById(id);
  if (!dl) { dl = h('datalist', { id }); document.body.append(dl); }
  if (!dl.childNodes.length) for (const r of ctx.rows) if (String(r.id).startsWith('PSX:') && (r.kind === 'equity' || r.kind === 'etf')) dl.append(h('option', { value: r.sym }, r.name));
  return id;
}
