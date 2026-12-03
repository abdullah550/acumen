/* Risk Radar: what deserves a look today across the holdings, your own price levels, company events, and the log of when each alert appeared. */
import { h } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import { icon } from '../../lib/icons.js';
import * as A from '../../lib/desk/radar.js';
import { card, banner, chip, seg, field, toast, empty } from '../kit.js';
import { sectionTitle } from '../../screens/common.js';
import { noteLine, symbolList } from './parts.js';

const SEV_TONE = { alert: 'bad', watch: 'warn', info: 'outline' };
const SEV_TEXT = { alert: 'Act on', watch: 'Watch', info: 'For your information' };
const TAB_FOR = { rules: 'limits', overview: 'overview', holdings: 'holdings', stress: 'stress', radar: 'radar' };
const addDays = (iso, n) => new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

export function radarTab(ctx, ui) {
  const c = ctx.calc();
  const dg = A.digest(c.alerts);
  const root = h('div', { class: 'stack loose' });
  root.append(
    dg.alert ? banner('bad', h('b', null, `${dg.alert} thing${dg.alert === 1 ? '' : 's'} to act on`), dg.watch ? `, and ${dg.watch} to watch.` : '.')
      : dg.watch ? banner('warn', h('b', null, `${dg.watch} thing${dg.watch === 1 ? '' : 's'} to watch. `), 'Nothing needs action.')
        : banner('info', h('b', null, 'Nothing unusual. '), 'No limit is breached, no holding is moving oddly, and none of your price levels has been reached.'),
    alertsSection(ctx, ui, c),
    levelsSection(ctx, ui, c),
    eventsSection(ctx, c),
    historySection(ctx, c),
    watchesSection());
  return root;
}

/* ------------------------------------------------------------------ the alerts */
function alertRow(ctx, ui, c, a, muted) {
  const B = ctx.Book;
  const first = c.firstSeen.get(a.key);
  const target = TAB_FOR[a.to];
  return h('div', { class: ['dk-alert', a.sev] },
    h('div', { class: 'dk-alert-h' }, chip(SEV_TEXT[a.sev], SEV_TONE[a.sev]), h('span', { class: 'chip outline' }, A.KIND_LABEL[a.kind] || a.kind), first ? h('span', { class: 'muted fs-xs', title: `First seen ${first}` }, `since ${F.ago(first).replace(' ago', '')}`) : null),
    h('div', { class: 'dk-alert-t' }, a.title),
    a.detail ? h('div', { class: 'fs-sm ink-2' }, a.detail) : null,
    h('div', { class: 'row wrap dk-alert-a' },
      target && target !== 'radar' ? h('button', { class: 'btn sm', type: 'button', onclick: () => ui.go(target) }, 'Open', icon('right')) : null,
      muted ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { B.unmute(a.key); ui.redraw(); } }, 'Unmute')
        : h('button', { class: 'btn sm ghost', type: 'button', title: 'Hide this alert for a week; it comes back if it is still there after that', onclick: () => { B.mute(a.key, addDays(c.now, 7)); toast('Muted for 7 days'); ui.redraw(); } }, icon('bell'), 'Mute for a week')));
}

function alertsSection(ctx, ui, c) {
  const groups = ['alert', 'watch', 'info'].map(s => [s, c.alerts.filter(a => a.sev === s)]).filter(([, l]) => l.length);
  return h('section', { class: 'stack' }, sectionTitle('Alerts', null, 'Each one comes from a number you can see elsewhere on the Desk. Worst first, biggest holding first.'),
    groups.length ? h('div', { class: 'stack' }, ...groups.map(([s, l]) => card({ title: `${SEV_TEXT[s]} (${l.length})`, body: h('div', { class: 'stack dk-alerts' }, ...l.map(a => alertRow(ctx, ui, c, a, false))) })))
      : card({ body: empty('All quiet', 'Nothing needs your attention right now.', 'check') }),
    c.muted.length ? h('details', { class: 'card dk-muted' }, h('summary', null, `${c.muted.length} muted alert${c.muted.length === 1 ? '' : 's'}`), h('div', { class: 'stack dk-alerts', style: { padding: '0 16px 16px' } }, ...c.muted.map(a => alertRow(ctx, ui, c, a, true)))) : null);
}

/* ------------------------------------------------------------------ price levels */
function levelsSection(ctx, ui, c) {
  const B = ctx.Book;
  const symIn = h('input', { class: 'input mono', type: 'text', list: symbolList(ctx), autocomplete: 'off', autocapitalize: 'characters', placeholder: 'OGDC', 'aria-label': 'Share symbol' });
  const pxIn = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', placeholder: 'Price', 'aria-label': 'Price level' });
  const noteIn = h('input', { class: 'input', type: 'text', maxlength: 80, placeholder: 'Optional note, e.g. “re-check the thesis”', 'aria-label': 'Note' });
  let dir = 'below';
  const dirSel = seg([{ value: 'below', label: 'falls to' }, { value: 'above', label: 'rises to' }], dir, v => { dir = v; }, { sm: true, label: 'Direction' });
  const add = e => {
    e.preventDefault();
    try { B.addLevel({ sym: symIn.value, dir, px: String(pxIn.value).replace(/,/g, ''), note: noteIn.value }); } catch (err) { return toast(err.message); }
    toast('Price level saved'); ui.redraw();
  };
  const lv = B.levels();
  const row = l => {
    const s = ctx.model.bySym.get(String(l.sym).toUpperCase()) || ctx.bySym.get(String(l.sym).toUpperCase());
    const px = s ? (ctx.priceOf(s.id) ?? s.px) : null;
    const away = F.isNum(px) && l.px > 0 ? (l.px / px - 1) * 100 : null;
    const hit = F.isNum(px) && (l.dir === 'above' ? px >= l.px : px <= l.px);
    return h('div', { class: 'dk-level' },
      h('div', { class: 'grow' }, h('div', null, h('b', { class: 'sym' }, l.sym), ` ${l.dir === 'above' ? 'rises to' : 'falls to'} `, h('b', null, F.num(l.px, 2)), l.note ? h('span', { class: 'muted' }, ` · ${l.note}`) : null),
        h('div', { class: 'fs-xs muted' }, F.isNum(px) ? `Last ${F.num(px, 2)}${F.isNum(away) ? ` · ${F.num(Math.abs(away), 1)}% ${away >= 0 ? 'above' : 'below'} the price now` : ''}` : 'Price not in the data')),
      hit ? chip('Reached', 'bad') : l.muted ? chip('Muted', 'outline') : null,
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { B.muteLevel(l.id, !l.muted); ui.redraw(); } }, l.muted ? 'Turn on' : 'Mute'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Delete the ${l.sym} level`, onclick: () => { B.removeLevel(l.id); ui.redraw(); } }, icon('trash')));
  };
  return h('section', { class: 'stack' }, sectionTitle('Your price levels', null, 'Tell the radar the prices that matter to you, on any share, held or not. It raises an alert when one is reached.'),
    card({ body: h('div', { class: 'stack' },
      h('form', { class: 'dk-levelform', onsubmit: add }, field('Share', symIn), h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'When it'), dirSel), field('Price (PKR)', pxIn), field('Note', noteIn), h('button', { class: 'btn primary', type: 'submit' }, icon('plus'), 'Add level')),
      lv.length ? h('div', { class: 'stack tight' }, ...lv.map(row)) : noteLine('No price levels yet.')) }));
}

/* ------------------------------------------------------------------ company events */
const EVENT_KIND = { results: 'Results', board: 'Board meeting', dividend: 'Cash dividend', bonus: 'Bonus shares', rights: 'Right shares' };
const signed = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;

function eventsSection(ctx, c) {
  const held = new Set(c.pf.positions.map(p => p.sym));
  const R = ctx.R;
  const today = String(c.today || '').slice(0, 10);
  const away = iso => Math.round((Date.parse(iso.slice(0, 10) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  const when = d => (d === 0 ? 'today' : d > 0 ? `in ${d} day${d === 1 ? '' : 's'}` : `${-d} day${d === -1 ? '' : 's'} ago`);
  const payout = e => e.kind === 'dividend' || e.kind === 'bonus' || e.kind === 'rights';
  const key = e => (payout(e) && e.on ? e.on : e.date); // what is coming sorts above what has been, as a calendar would
  const ev = (R.events || []).filter(e => held.has(e.sym)).sort((a, b) => String(key(b)).localeCompare(String(key(a))) || String(b.date).localeCompare(String(a.date)));
  const detail = e => {
    const lines = [h('div', null, e.title || '')];
    if (e.kind === 'results' && Number.isFinite(e.since)) lines.push(h('div', { class: 'muted' }, `Since the day before: ${signed(e.since)}${Number.isFinite(e.mkt) ? ` (market ${signed(e.mkt)})` : ''}`));
    if (e.kind === 'board' && e.on) lines.push(h('div', { class: 'muted' }, `Meeting on ${F.date(e.on, { year: true })} (${when(away(e.on))})`));
    if (payout(e)) lines.push(h('div', { class: 'muted' }, e.on ? `Books close ${F.date(e.on, { year: true })}${e.end ? ` to ${F.date(e.end, { year: true })}` : ''} (${when(away(e.on))})` : 'Book closure not announced yet'));
    if (e.doc) lines.push(h('div', null, h('a', { href: `https://dps.psx.com.pk/download/document/${encodeURIComponent(e.doc)}.pdf`, target: '_blank', rel: 'noopener' }, 'Notice (PDF)')));
    return lines;
  };
  const upto = [R.events_asof, R.events_payouts_asof].filter(Boolean).sort()[0]; // the older of the two lists: the honest "up to"
  return h('section', { class: 'stack' }, sectionTitle('Company events for what you hold', upto ? chip(`Filings to ${F.date(upto, { year: true })}`, 'outline') : null, 'Results and board-meeting notices from the last month, and dividends, bonus and right shares announced in the last month or still to come, from the Pakistan Stock Exchange.'),
    card({ flush: ev.length > 0, body: ev.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Announced'), h('th', { scope: 'col' }, 'Share'), h('th', { scope: 'col' }, 'Event'), h('th', { scope: 'col' }, 'Detail'))),
      h('tbody', null, ...ev.slice(0, 30).map(e => h('tr', null, h('td', null, F.date(e.date, { year: true })), h('td', null, h('b', { class: 'sym' }, e.sym)), h('td', null, EVENT_KIND[e.kind] || e.kind), h('td', { class: 'wrap' }, ...detail(e)))))))
      : upto ? noteLine('Nothing filed by the companies you hold in the period covered.') : noteLine('Company announcements are not in this data yet. Until they are, the radar cannot warn you about results, board meetings or dividends; check the PSX website for them.') }));
}

/* ------------------------------------------------------------------ the log */
function historySection(ctx, c) {
  const log = ctx.Book.log().slice().reverse().slice(0, 20);
  if (!log.length) return null;
  return h('section', { class: 'stack' }, sectionTitle('Alert history', null, 'An audit trail: when each alert first appeared and when it cleared. Kept on this device.'),
    card({ flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Alert'), h('th', { scope: 'col' }, 'Level'), h('th', { scope: 'col' }, 'First seen'), h('th', { scope: 'col' }, 'Cleared'))),
      h('tbody', null, ...log.map(e => h('tr', null, h('td', { class: 'wrap' }, e.title), h('td', null, chip(SEV_TEXT[e.sev] || e.sev, SEV_TONE[e.sev] || 'outline')), h('td', null, F.dateTime(e.first)), h('td', null, e.resolved ? F.dateTime(e.resolved) : h('span', { class: 'chip warn' }, 'Still active'))))))) }));
}

/* ------------------------------------------------------------------ what it watches */
function watchesSection() {
  const li = t => h('li', null, icon('check'), t);
  return h('details', { class: 'card dk-muted' }, h('summary', null, 'What the radar watches, and when it speaks'),
    h('ul', { class: 'bul', style: { padding: '0 16px 16px' } },
      li('Limits: any of your limits breached (act on) or within 10% of its figure (watch).'),
      li('Price move: a day’s move of 2.5 or more times the share’s usual daily swing (watch), 3.5 or more (act on).'),
      li('Volume: a day with 3 or more times the normal volume (watch), 5 or more (act on).'),
      li('Volatility: the last 20 days at least 1.8 times as volatile as the last year.'),
      li('Price extremes and drawdowns: a 52-week low or high; 25% or more below the 52-week high (watch), 40% (act on).'),
      li('Your cost: 20% or more below what you paid (watch), 35% (act on). Your own stops and price levels when reached.'),
      li('Liquidity: no price for 5 or more days, or no trading on 8 of the last 20 days.'),
      li('Exposure: two holdings that move almost as one (correlation 0.85 or more) and together are 15% or more of the portfolio.'),
      li('The market: volatility 1.5 times its yearly average, or the KSE-100 15% or more below its 52-week high.'),
      li('Company events: results in the last week (with how the share has moved since), board-meeting notices, and book closures for dividends, bonus and right shares in the next two weeks and the last five days, when the filings are in the data.')));
}

