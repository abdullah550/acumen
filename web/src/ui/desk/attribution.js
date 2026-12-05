/* Performance attribution: why the portfolio gained or lost. Over a period (the market, the rupee, sector moves and the shares themselves, and the gap to a
   market proxy by sector weight and share picking) or since you bought. Aladdin's performance attribution, for a PSX share portfolio. The working is in lib/desk/attribution.js. */
import { h, replace } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import * as A from '../../lib/desk/attribution.js';
import { card, banner, seg } from '../kit.js';
import { hbars } from '../charts.js';
import { sectionTitle } from '../../screens/common.js';
import { pkr, pc } from './ctx.js';
import { TH, noteLine } from './parts.js';

const SHORT = { '1d': '1D', '1w': '1W', '1m': '1M', '3m': '3M', '6m': '6M', ytd: 'YTD', '1y': '1Y' };
const pts = (v, d = 2) => (F.isNum(v) ? `${F.num(v, d, { sign: true })} pts` : F.NA);
const sgn = (v, d = 2) => h('span', { class: ['chg', F.dirClass(Math.abs(v) < 0.005 ? 0 : v)] }, F.num(v, d, { sign: true }));
const money = v => (F.isNum(v) ? h('span', { class: ['chg', F.dirClass(Math.abs(v) < 0.5 ? 0 : v)] }, F.num(v, 0, { sign: true })) : F.NA);
const fmtDate = d => (d ? F.date(d) : F.NA);

export function attributionTab(ctx, ui) {
  const st = ui.state.attr || (ui.state.attr = { view: '1m' });
  const root = h('div', { class: 'stack loose' });
  const body = h('div', { class: 'stack loose' });
  const R = ctx.R;
  const keys = (R.windows && R.windows.keys) || [];
  if (st.view !== 'since' && !keys.includes(st.view)) st.view = keys.includes('1m') ? '1m' : 'since';
  const since = h('button', { class: 'pill-toggle', type: 'button', 'aria-pressed': String(st.view === 'since'), title: 'The gain or loss on what you paid, from the day you bought each lot' }, 'Since I bought');
  const win = seg(keys.map(k => ({ value: k, label: SHORT[k] || k, title: R.windows.labels[k] })), st.view === 'since' ? null : st.view, v => { st.view = v; since.setAttribute('aria-pressed', 'false'); paint(); }, { label: 'Period' });
  since.addEventListener('click', () => { st.view = 'since'; since.setAttribute('aria-pressed', 'true'); win.set(null); paint(); });
  const paint = () => replace(body, st.view === 'since' ? sinceView(ctx) : windowView(ctx, st.view));
  root.append(
    sectionTitle('Why the portfolio moved', null, 'What drove the gain or loss: the market, the rupee, sector moves, or the shares themselves. Pick a period, or see the result since you bought.'),
    h('div', { class: 'row wrap' }, win, since),
    body);
  paint();
  return root;
}

/* ------------------------------------------------------------------ the drivers, in words and bars */
function driverBars(parts, fmt, extra) {
  const items = A.PARTS.map(p => ({ label: p.label, value: parts[p.id], text: fmt(parts[p.id], p.id), tip: p.tip }));
  if (extra) items.push(extra);
  const max = Math.max(...items.map(i => Math.abs(i.value)), 1e-9);
  return hbars(items, { signed: true, labelW: 150, max });
}

const biggest = parts => A.PARTS.map(p => ({ ...p, v: parts[p.id] })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];

/* ------------------------------------------------------------------ over a period */
function windowView(ctx, key) {
  const c = ctx.calc(); const R = ctx.R;
  const att = A.windowAttribution({ model: ctx.model, lots: c.b.lots, cash: c.b.cash, key, env: ctx.env });
  if (!att) return noteLine('Add holdings on the Holdings tab to see what moved them.');
  const bf = A.brinson(att, R);
  const label = R.windows.labels[key] || key;
  const up = att.ret >= 0;
  const lead = biggest(att.points);
  const parts = A.PARTS.map(p => `${p.label.toLowerCase()} ${pts(att.points[p.id], 1)}`).join(', ');
  const vs = bf ? `The market proxy ${bf.bench >= 0 ? 'gained' : 'lost'} ${pc(Math.abs(bf.bench))}, so you ${bf.active >= 0 ? 'beat' : 'trailed'} it by ${F.num(Math.abs(bf.active), 1)} points.` : null;
  const headline = banner(up ? 'info' : 'warn',
    h('b', null, `Over ${label.toLowerCase()} (${fmtDate(att.start)} to ${fmtDate(att.end)}) your holdings ${up ? 'gained' : 'lost'} ${pc(Math.abs(att.ret), 2)}, ${pkr(Math.abs(att.gain))}.`),
    ' ' + [vs, `The biggest driver was ${lead.label.toLowerCase()} (${pts(lead.v, 1)}).`, `In full: ${parts}.`].filter(Boolean).join(' '));
  const missing = att.missing.length ? banner('warn', h('b', null, 'No price history for this period: '), `${att.missing.join(', ')}. ${att.missing.length === 1 ? 'It is' : 'They are'} counted as unchanged.`) : null;
  const unknown = att.unknown.length ? banner('warn', h('b', null, 'Not in Acumen’s data: '), `${att.unknown.map(u => u.sym).join(', ')}, so left out.`) : null;
  return h('div', { class: 'stack loose' }, headline, missing, unknown,
    h('div', { class: 'grid c2 top' },
      card({ title: 'Where it came from', info: 'Points of the portfolio: 1 point is 1% of what the whole portfolio, cash included, was worth at the start of the period. The four parts add up to the total.', body: h('div', { class: 'stack' },
        driverBars(att.points, v => pts(v)),
        h('div', { class: 'row between fs-sm' }, h('b', null, 'Total'), h('b', null, `${pts(att.ret)} · ${F.num(att.gain, 0, { sign: true })} PKR`)),
        noteLine(`The market moved ${F.num(att.moves.mkt, 1, { sign: true })}% and the rupee ${F.num(att.moves.fx, 1, { sign: true })}% over the period; each share picks up the part of that its history says it follows.`)) }),
      bf ? card({ title: `Against the market proxy (${pc(bf.bench, 2)})`, info: bf.label, body: h('div', { class: 'stack' },
        driverBarsBF(bf),
        h('div', { class: 'row between fs-sm' }, h('b', null, bf.active >= 0 ? 'Ahead by' : 'Behind by'), h('b', null, pts(bf.active))),
        noteLine('The proxy is every share Acumen models, weighted by free-float value with no share above 5%. It is not the official KSE-100 weighting, so treat the comparison as a guide.')) }) : null),
    holdingTable(att),
    bf ? sectorTable(bf) : null,
    noteLine('Only the shares you hold today are explained; sales are not in the book. Price changes only: dividends you received are not counted. A lot bought during the period counts from the day you bought it, and the money for it is treated as already invested at the start. Cash earns nothing here.'));
}

function driverBarsBF(bf) {
  const items = [
    { label: 'Weights and cash', value: bf.alloc, text: pts(bf.alloc), tip: 'Holding cash and holding more or less of each sector than the proxy does. Cash costs points when the market rises.' },
    { label: 'Choosing shares', value: bf.pick + bf.both, text: pts(bf.pick + bf.both), tip: 'Doing better or worse than the proxy’s own sector, share by share (the picking effect plus its overlap with the weights).' }];
  return hbars(items, { signed: true, labelW: 150, max: Math.max(...items.map(i => Math.abs(i.value)), 1e-9) });
}

function holdingTable(att) {
  const tbl = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, TH('Share'), TH('Weight at start', 'r'), TH('Return', 'r'), TH('Added', 'r', 'Points of the portfolio this share added or took off'),
      ...A.PARTS.map(p => TH(p.label.replace('The shares themselves', 'The share itself'), 'r', p.tip)))),
    h('tbody', null, ...att.rows.map(r => h('tr', null,
      h('td', null, h('b', { class: 'sym' }, r.sym), h('span', { class: 'nm' }, ' ' + r.sector + (r.bought ? ' · bought in this period' : '') + (r.noHistory ? ' · no history' : ''))),
      h('td', { class: 'r' }, pc(r.startW * 100)),
      h('td', { class: 'r' }, r.ret == null ? F.NA : sgn(r.ret, 1)),
      h('td', { class: 'r' }, h('b', null, sgn(r.contrib))),
      ...A.PARTS.map(p => h('td', { class: 'r' }, sgn(r.points[p.id])))))));
  return card({ title: 'Each holding (points of the portfolio)', flush: true, body: h('div', { class: 'tbl-wrap' }, tbl) });
}

function sectorTable(bf) {
  const show = bf.lines.slice(0, 8); const rest = bf.lines.slice(8);
  const row = (name, l) => h('tr', null,
    h('td', null, name),
    h('td', { class: 'r' }, pc(l.wp * 100)), h('td', { class: 'r' }, l.cash ? F.NA : pc(l.wb * 100)),
    h('td', { class: 'r' }, l.cash ? F.NA : (l.wp > 0 ? sgn(l.rp, 1) : F.NA)), h('td', { class: 'r' }, l.cash ? F.NA : sgn(l.rb, 1)),
    h('td', { class: 'r' }, sgn(l.alloc)), h('td', { class: 'r' }, sgn(l.pick + l.both)), h('td', { class: 'r' }, h('b', null, sgn(l.total))));
  const other = rest.length ? rest.reduce((a, l) => ({ wp: a.wp + l.wp, wb: a.wb + l.wb, alloc: a.alloc + l.alloc, pick: a.pick + l.pick, both: a.both + l.both, total: a.total + l.total, rp: 0, rb: 0 }), { wp: 0, wb: 0, alloc: 0, pick: 0, both: 0, total: 0 }) : null;
  const tbl = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, TH('Sector'), TH('You', 'r', 'Share of your portfolio at the start'), TH('Proxy', 'r', 'Share of the market proxy'), TH('Your return', 'r'), TH('Proxy return', 'r'),
      TH('Weights', 'r', 'Effect of holding more or less of the sector than the proxy (cash is its own row)'), TH('Picking', 'r', 'Effect of your shares doing better or worse than the sector'), TH('Total', 'r'))),
    h('tbody', null, ...show.map(l => row(l.cash ? 'Cash' : l.sector, l)),
      other ? h('tr', null, h('td', null, `${rest.length} other sectors`), h('td', { class: 'r' }, pc(other.wp * 100)), h('td', { class: 'r' }, pc(other.wb * 100)), h('td', { class: 'r' }, F.NA), h('td', { class: 'r' }, F.NA), h('td', { class: 'r' }, sgn(other.alloc)), h('td', { class: 'r' }, sgn(other.pick + other.both)), h('td', { class: 'r' }, h('b', null, sgn(other.total)))) : null,
      h('tr', { class: 'tfoot' }, h('td', null, h('b', null, 'Total')), h('td', { class: 'r' }, pc(100)), h('td', { class: 'r' }, pc(100)), h('td', { class: 'r' }, sgn(bf.portfolio, 1)), h('td', { class: 'r' }, sgn(bf.bench, 1)), h('td', { class: 'r' }, sgn(bf.alloc)), h('td', { class: 'r' }, sgn(bf.pick + bf.both)), h('td', { class: 'r' }, h('b', null, sgn(bf.active))))));
  return card({ title: 'Sector by sector against the proxy (points)', flush: true, body: h('div', { class: 'tbl-wrap' }, tbl) });
}

/* ------------------------------------------------------------------ since you bought */
function sinceView(ctx) {
  const c = ctx.calc();
  const sn = A.sinceAttribution({ model: ctx.model, lots: c.b.lots, cash: c.b.cash, env: ctx.env });
  if (!sn || !(sn.cost > 0)) return noteLine(sn ? 'None of your holdings has a cost entered, so there is no gain to explain. Add the price you paid on the Holdings tab.' : 'Add holdings on the Holdings tab to see what moved them.');
  const up = sn.gain >= 0;
  const split = sn.parts; const lead = biggest(split);
  const bits = A.PARTS.map(p => `${p.label.toLowerCase()} ${F.num(split[p.id], 0, { sign: true })}`).join(', ');
  const headline = banner(up ? 'info' : 'warn',
    h('b', null, `You are ${up ? 'up' : 'down'} ${pkr(Math.abs(sn.gain))} (${pc(Math.abs(sn.ret))}) on the ${pkr(sn.cost)} you paid.`),
    ` Counting from the day you bought each lot, the biggest driver was ${lead.label.toLowerCase()} (PKR ${F.num(lead.v, 0, { sign: true })}). In full, in PKR: ${bits}${Math.abs(sn.unsplit) >= 0.5 ? `, not split ${F.num(sn.unsplit, 0, { sign: true })}` : ''}.`);
  const extra = Math.abs(sn.unsplit) >= 0.5 ? { label: 'Not split (no date)', value: sn.unsplit, text: F.num(sn.unsplit, 0, { sign: true }), tip: 'Lots with no purchase date, or bought before the factor history begins (about two years back), cannot be split.' } : null;
  const tbl = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, TH('Share'), TH('Since'), TH('Cost (PKR)', 'r'), TH('Value (PKR)', 'r'), TH('Gain (PKR)', 'r'), TH('Gain', 'r'),
      ...A.PARTS.map(p => TH(p.label.replace('The shares themselves', 'The share itself'), 'r', p.tip)), extra ? TH('Not split', 'r') : null)),
    h('tbody', null, ...sn.rows.map(r => h('tr', null,
      h('td', null, h('b', { class: 'sym' }, r.sym), h('span', { class: 'nm' }, ' ' + r.sector + (r.noCost ? ` · ${r.noCost} lot${r.noCost === 1 ? '' : 's'} with no cost` : ''))),
      h('td', null, r.first ? fmtDate(r.first) : F.NA),
      h('td', { class: 'r' }, r.cost == null ? F.NA : F.int(r.cost)), h('td', { class: 'r' }, F.int(r.value)),
      h('td', { class: 'r' }, r.gain == null ? F.NA : h('b', null, money(r.gain))), h('td', { class: 'r' }, r.pct == null ? F.NA : sgn(r.pct, 1)),
      ...A.PARTS.map(p => h('td', { class: 'r' }, r.gain == null ? F.NA : money(r.parts[p.id]))),
      extra ? h('td', { class: 'r' }, r.gain == null || Math.abs(r.unsplit) < 0.5 ? F.NA : money(r.unsplit)) : null))));
  return h('div', { class: 'stack loose' }, headline,
    sn.skipped ? banner('warn', h('b', null, `${sn.skipped} lot${sn.skipped === 1 ? ' has' : 's have'} no cost entered, `), 'so their gain is not counted. Add the price paid on the Holdings tab.') : null,
    sn.unknown.length ? banner('warn', h('b', null, 'Not in Acumen’s data: '), `${sn.unknown.map(u => u.sym).join(', ')}, so left out.`) : null,
    card({ title: 'Where the gain or loss came from (PKR)', info: 'Each lot’s gain is split from the day it was bought: how much of it the market, the rupee and the sector explain given how the share usually follows them, and what is left is the share itself.', body: h('div', { class: 'stack' },
      driverBars(split, v => F.num(v, 0, { sign: true }), extra),
      h('div', { class: 'row between fs-sm' }, h('b', null, 'Total gain or loss'), h('b', null, `${F.num(sn.gain, 0, { sign: true })} PKR · ${F.num(sn.ret, 1, { sign: true })}% on cost`))) }),
    card({ title: 'Each holding', flush: true, body: h('div', { class: 'tbl-wrap' }, tbl) }),
    noteLine('This is the gain on the shares you still hold, on what you paid: it does not include dividends, or the profit or loss on shares already sold. The percentage is on cost, not a yearly rate; the split is an estimate from the risk model.'));
}
