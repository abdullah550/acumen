/* Holdings: what the person owns. Typed in or pasted here, kept in this browser only, never sent anywhere. */
import { h, replace, download } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import { S } from '../../lib/store.js';
import { linkProps } from '../../lib/router.js';
import { icon } from '../../lib/icons.js';
import { parseHoldings, lotsFromJournal, sampleBook, cleanDate } from '../../lib/desk/book.js';
import { card, banner, chip, field, sheet, ask, toast, chgSpan } from '../kit.js';
import { sectionTitle } from '../../screens/common.js';
import * as E from '../../lib/desk/engine.js';
import { pkr, pc, spc } from './ctx.js';
import { TH, dash, numberInput, noteLine, symbolList } from './parts.js';

/* ------------------------------------------------------------------ getting holdings in */
let pasteSeq = 0;
export function importPanel(ctx, ui, { compact = false } = {}) {
  const B = ctx.Book;
  const ta = h('textarea', { id: 'dk-paste' + (++pasteSeq), class: 'input mono dk-paste', rows: compact ? 5 : 6, 'aria-label': 'Holdings, one per line', placeholder: 'OGDC, 500, 118.50, 2025-03-12\nHUBC  1200  95.10\nLUCK\t100\t1050.25' });
  const out = h('div', { class: 'stack tight' });
  const replaceBox = h('input', { type: 'checkbox' });
  const commit = lots => {
    try { if (replaceBox.checked) B.replace({ lots, cash: B.cash() }); else B.addLots(lots); } catch (e) { return toast(e.message); }
    toast(`${lots.length} holding line${lots.length === 1 ? '' : 's'} saved on this device`);
    ui.redraw();
  };
  const read = () => {
    replace(out);
    const { lots, errors } = parseHoldings(ta.value);
    if (!lots.length && !errors.length) { out.append(banner('info', 'Paste one line per holding: the share symbol, how many shares, and your average cost.')); return; }
    if (!errors.length) return commit(lots);
    out.append(banner('warn', h('b', null, `${errors.length} line${errors.length === 1 ? '' : 's'} could not be read: `), h('ul', { class: 'dk-errs' }, ...errors.slice(0, 6).map(e => h('li', null, `Line ${e.line}: ${e.why}`)))));
    if (lots.length) out.append(h('div', null, h('button', { class: 'btn primary', type: 'button', onclick: () => commit(lots) }, `Add the ${lots.length} good line${lots.length === 1 ? '' : 's'}`)));
  };
  const fileIn = h('input', { type: 'file', accept: '.json,.csv,.txt,application/json,text/csv,text/plain', hidden: true, 'aria-label': 'Choose a backup or CSV file' });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files && fileIn.files[0]; fileIn.value = '';
    if (!f) return;
    try {
      const text = await f.text();
      if (/\.json$/i.test(f.name) || text.trim().startsWith('{')) { const n = B.importData(JSON.parse(text)); toast(`${n} holding line${n === 1 ? '' : 's'} restored`); ui.redraw(); } else { ta.value = text; read(); }
    } catch (e) { toast(String(e.message || e)); }
  });
  const fromJournal = lotsFromJournal(S.get('journal'));
  return h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', { for: ta.id }, 'Paste from your broker statement or a spreadsheet'), ta),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', type: 'button', onclick: read }, icon('plus'), 'Add holdings'),
      h('label', { class: 'check' }, replaceBox, 'Replace what I have now'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => fileIn.click() }, icon('upload'), 'From a file'), fileIn),
    out,
    fromJournal.length ? h('div', { class: 'row wrap dk-alt' }, h('span', { class: 'fs-sm ink-2' }, `${fromJournal.length} open PSX position${fromJournal.length === 1 ? '' : 's'} in My positions.`),
      h('button', { class: 'btn sm', type: 'button', onclick: () => { try { B.addLots(fromJournal); toast('Brought in from My positions'); ui.redraw(); } catch (e) { toast(e.message); } } }, 'Bring them in')) : null,
    noteLine('Columns: symbol, number of shares, average cost per share, and optionally the date you bought. Commas, tabs, semicolons or spaces all work; a header line is skipped. Cash goes in its own box on the Holdings tab.'));
}

export function onboarding(ctx, ui) {
  const sample = () => {
    const { lots, cash } = sampleBook(ctx.model, 1000000);
    ctx.Book.replace({ lots, cash });
    toast('Sample portfolio loaded. Replace it with your own whenever you like.');
    ui.redraw();
  };
  return h('div', { class: 'stack loose' },
    banner('info', h('b', null, 'Your holdings stay on this device. '), 'They are saved in this browser only and are never sent to Acumen, GitHub or anyone else. Clear the browser’s site data and they are gone, so download a backup now and then.'),
    h('div', { class: 'grid c2 top' },
      card({ title: 'Add what you own', body: importPanel(ctx, ui) }),
      card({ title: 'Or look around first', body: h('div', { class: 'stack' },
        h('p', { class: 'fs-sm ink-2' }, 'A sample portfolio of nine of the most traded PSX shares shows every screen with real figures. One position is deliberately larger than the default limit so you can see how a breach looks.'),
        h('div', null, h('button', { class: 'btn', type: 'button', onclick: sample }, icon('layers'), 'Load a sample portfolio')),
        h('hr', { class: 'divider' }),
        h('div', { class: 'ic-l' }, 'What you get'),
        h('ul', { class: 'bul' }, ...[
          'Volatility, value at risk and beta for the whole portfolio, and where the risk comes from.',
          'Stress tests: a market crash, a rate shock, a rupee slide, and the worst past months replayed on today’s holdings.',
          'Limits on position size, sector, cash, risk and liquidity, checked before you trade.',
          'A Risk Radar for unusual moves, volume, price levels and exposure.',
        ].map(t => h('li', null, icon('check'), t)))) })));
}

/* ------------------------------------------------------------------ the holdings table */
export function holdingsTab(ctx, ui) {
  const c = ctx.calc();
  const { pf, participation } = c;
  const B = ctx.Book;
  const root = h('div', { class: 'stack loose' });
  const liq = E.liquidity(pf, participation);
  const days = new Map(liq.rows.map(r => [r.sym, r.days]));
  const totalPl = pf.positions.reduce((a, p) => a + (p.pl || 0), 0);
  const known = pf.positions.filter(p => p.pl != null);
  const costOfKnown = known.reduce((a, p) => a + p.costValue, 0);

  if (pf.unknown.length) root.append(banner('warn', h('b', null, 'Not in Acumen’s PSX data: '), pf.unknown.map(u => u.sym).join(', '), '. They are kept but left out of every figure. Fix the symbol (for example OGDC, not OGDCL) or remove the line.',
    h('span', null, ' '), h('button', { class: 'btn sm', type: 'button', onclick: async () => { if (await ask({ title: 'Remove unknown symbols?', text: pf.unknown.map(u => u.sym).join(', '), confirm: 'Remove', danger: true })) { for (const l of B.lots().filter(l => pf.unknown.some(u => u.sym === String(l.sym).toUpperCase()))) B.removeLot(l.id); ui.redraw(); } } }, 'Remove them')));

  const cashIn = numberInput({ value: B.cash() || '', placeholder: '0', min: 0, ariaLabel: 'Cash in PKR', width: '150px', onChange: v => { B.setCash(v == null ? 0 : v); ui.redraw(); } });
  const rows = pf.positions.map(p => {
    const d = days.get(p.sym);
    return h('tr', null,
      h('td', null, h('div', { class: 'scr-id' }, h('a', { class: 'sym', ...linkProps('/i/' + p.id) }, p.sym), h('div', { class: 'nm', title: p.name }, p.name))),
      h('td', { class: 'r' }, F.int(p.qty)),
      h('td', { class: 'r hide-s' }, p.cost == null ? dash() : F.num(p.cost, 2)),
      h('td', { class: 'r' }, F.num(p.px, 2)),
      h('td', { class: 'r' }, F.isNum(p.s.ret && p.s.ret[0]) ? chgSpan(p.s.ret[0], 1) : dash()),
      h('td', { class: 'r' }, pkr(p.value)),
      h('td', { class: 'r' }, pc(p.w * 100)),
      h('td', { class: 'r' }, p.pl == null ? dash() : h('div', { class: 'dk-pl' }, chgSpan(p.pl, 0, { text: F.num(p.pl, 0, { sign: true }) }), h('span', { class: 'muted' }, spc(p.plPct)))),
      h('td', { class: 'r hide-s' }, Number.isFinite(d) ? (d < 0.1 ? '<0.1' : F.num(d, d < 10 ? 1 : 0)) : dash()),
      h('td', { class: 'r' }, h('button', { class: 'icon-btn', type: 'button', title: `Edit ${p.sym}`, 'aria-label': `Edit ${p.sym}`, onclick: () => editLots(ctx, ui, p.sym) }, icon('edit'))));
  });
  const table = h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, TH('Share'), TH('Shares', 'r'), TH('Average cost', 'r hide-s'), TH('Price', 'r'), TH('Today', 'r'), TH('Value (PKR)', 'r'), TH('Weight', 'r'), TH('Gain or loss (PKR)', 'r', 'Against what you paid'), TH('Days to sell', 'r hide-s', `At ${participation}% of the share’s daily traded value`), TH('', 'r'))),
    h('tbody', null, ...rows)));

  root.append(
    h('div', { class: 'stats dk-stats' },
      h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Shares'), h('div', { class: 'v sm' }, pkr(pf.invested)), h('div', { class: 's' }, `${pf.positions.length} holding${pf.positions.length === 1 ? '' : 's'}`)),
      h('div', { class: 'stat' }, h('div', { class: 'label' }, h('label', { for: 'dk-cash' }, 'Cash (PKR)')), (cashIn.id = 'dk-cash', cashIn), h('div', { class: 's' }, `${pc(pf.cashW * 100)} of the portfolio`)),
      h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Total value'), h('div', { class: 'v sm' }, pkr(pf.nav))),
      h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Gain or loss on cost'), h('div', { class: 'v sm' }, known.length ? chgSpan(totalPl, 0, { text: pkr(totalPl) }) : dash()), h('div', { class: 's' }, known.length && costOfKnown > 0 ? spc(totalPl / costOfKnown * 100) + ' on ' + pkr(costOfKnown) : 'Add average costs to see this'))),
    h('section', { class: 'stack' }, sectionTitle('Your holdings', h('div', { class: 'row wrap' },
      h('button', { class: 'btn', type: 'button', onclick: () => addSheet(ctx, ui) }, icon('plus'), 'Add a holding'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => moreSheet(ctx, ui) }, icon('more'), 'Import, export')), 'Prices are the latest in the data, or live prices when they are on. Lots bought at different prices are combined into one average.'),
      card({ flush: true, body: rows.length ? table : h('p', { class: 'muted fs-sm', style: { padding: '16px' } }, 'No priced holdings yet.') })));
  return root;
}

/* ------------------------------------------------------------------ sheets */
export function addSheet(ctx, ui, preset = {}) {
  const sym = h('input', { class: 'input mono', type: 'text', list: symbolList(ctx), autocomplete: 'off', autocapitalize: 'characters', value: preset.sym || '', placeholder: 'OGDC' });
  const qty = h('input', { class: 'input mono', type: 'text', inputmode: 'numeric', placeholder: '500' });
  const cost = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', placeholder: 'Optional, e.g. 118.50' });
  const date = h('input', { class: 'input mono', type: 'text', placeholder: '2025-03-12 or 12/03/2025' });
  const stop = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', placeholder: 'Optional price level' });
  const hint = h('div', { class: 'fs-xs muted', role: 'status' });
  const fill = () => { const s = ctx.model.bySym.get(String(sym.value).trim().toUpperCase().replace(/^PSX:/, '')); const r = !s && ctx.bySym.get(String(sym.value).trim().toUpperCase()); hint.textContent = s ? `${s.name} · ${F.num(s.px, 2)} PKR` : r ? `${r.name} · ${F.num(r.px, 2)} PKR (thinly traded)` : sym.value ? 'Not found in Acumen’s PSX data' : ''; };
  sym.addEventListener('input', fill); fill();
  const sh = sheet({ title: 'Add a holding', body: h('form', { class: 'stack', onsubmit: e => {
    e.preventDefault();
    if (date.value && !cleanDate(date.value)) return toast('Date should look like 2025-03-12 or 12/03/2025');
    try { ctx.Book.addLot({ sym: sym.value, qty: qty.value, cost: cost.value, date: date.value, stop: stop.value }); } catch (err) { return toast(err.message); }
    sh.close(); toast(`${String(sym.value).toUpperCase()} added`); ui.redraw();
  } },
  field('Share symbol', sym, null), hint, field('Number of shares', qty), field('Average cost per share (PKR)', cost), field('Date bought', date), field('Your stop level, if you use one', stop),
  h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn', type: 'button', onclick: () => sh.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Add holding'))) });
  setTimeout(() => sym.focus(), 30);
}

export function editLots(ctx, ui, symbol) {
  const B = ctx.Book;
  const body = h('div', { class: 'stack' });
  const draw = () => {
    const lots = B.lots().filter(l => String(l.sym).toUpperCase() === symbol);
    replace(body,
      lots.length ? h('div', { class: 'stack' }, ...lots.map(l => {
        const f = (label, val, key, ph) => { const inp = h('input', { class: 'input mono', type: 'text', value: val == null ? '' : String(val), placeholder: ph || '', 'aria-label': `${label} for this lot` });
          inp.addEventListener('change', () => { try { B.updateLot(l.id, { [key]: inp.value }); draw(); } catch (e) { toast(e.message); inp.value = val == null ? '' : String(val); } }); return field(label, inp); };
        return h('div', { class: 'dk-lot' }, h('div', { class: 'dk-lot-g' }, f('Shares', l.qty, 'qty'), f('Cost', l.cost, 'cost', 'PKR'), f('Date', l.date, 'date', 'YYYY-MM-DD'), f('Stop', l.stop, 'stop', 'PKR')),
          h('button', { class: 'btn sm danger', type: 'button', onclick: () => { B.removeLot(l.id); draw(); } }, icon('trash'), 'Remove this lot'));
      })) : h('p', { class: 'muted' }, 'No lots left for this share.'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn', type: 'button', onclick: () => { sh.close(); addSheet(ctx, ui, { sym: symbol }); } }, icon('plus'), 'Add another lot'),
        h('button', { class: 'btn ghost danger', type: 'button', onclick: async () => { if (await ask({ title: `Remove all of ${symbol}?`, text: 'Every lot of this share is deleted from this device.', confirm: 'Remove', danger: true })) { for (const l of lots) B.removeLot(l.id); sh.close(); ui.redraw(); } } }, 'Remove the whole position')),
      noteLine('A lot is one purchase. Costs and dates feed the gain or loss, and a sale in the trade check takes from the oldest lot first.'));
  };
  const sh = sheet({ title: `${symbol}: your lots`, body, onClose: () => ui.redraw() });
  draw();
}

function moreSheet(ctx, ui) {
  const B = ctx.Book;
  const sh = sheet({ title: 'Import and export', body: h('div', { class: 'stack' },
    importPanel(ctx, { redraw: () => { sh.close(); ui.redraw(); } }, { compact: true }),
    h('hr', { class: 'divider' }),
    h('div', { class: 'ic-l' }, 'Take a copy'),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn', type: 'button', onclick: () => { if (!download(`acumen-holdings-${new Date().toISOString().slice(0, 10)}.csv`, B.exportCsv(), 'text/csv')) toast('Could not start the download'); } }, icon('download'), 'Holdings as CSV'),
      h('button', { class: 'btn', type: 'button', onclick: () => { if (!download(`acumen-risk-desk-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(B.exportData(), null, 2), 'application/json')) toast('Could not start the download'); } }, icon('download'), 'Full backup (JSON)')),
    noteLine('The backup holds your holdings, cash, limits and price levels. Restore it with “From a file”. Nothing leaves this device unless you send the file yourself.'),
    h('hr', { class: 'divider' }),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await ask({ title: 'Delete all Risk Desk data?', text: 'Holdings, cash, your limits, price levels and the alert history are deleted from this device. A backup file you downloaded earlier is not affected.', confirm: 'Delete everything', danger: true })) { B.reset(); sh.close(); ui.redraw(); } } }, icon('trash'), 'Delete all Risk Desk data')) });
}
