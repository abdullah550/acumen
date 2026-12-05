/* Limits: the rules the portfolio must live within (position size, sector, cash, risk, liquidity), and the check a trade must pass before you make it.
   Aladdin's compliance engine, with limits the person sets for themselves. */
import { h, replace } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import { uid } from '../../lib/util.js';
import * as U from '../../lib/desk/rules.js';
import { card, banner, seg, field, toggle, toast, ask, explain } from '../kit.js';
import { icon } from '../../lib/icons.js';
import { sectionTitle } from '../../screens/common.js';
import { pkr, pc } from './ctx.js';
import { TH, statusChip, meter, ruleText, numberInput, symbolList } from './parts.js';

const GROUP_NOTE = {
  Concentration: 'Stops one share or one sector from deciding the result.',
  Cash: 'Keeps some money back, and stops too much sitting idle.',
  Risk: 'Caps on how much the portfolio can swing or lose, from the risk model.',
  Liquidity: 'Makes sure you can get out of what you hold.',
};
const BIND = { blocked: 'the share is on your excluded list', price: 'a missing price', cash: 'your cash', size: 'the size cap', limit: 'a limit' };

export function limitsTab(ctx, ui) {
  const c = ctx.calc();
  const { compliance: ev, pf } = c;
  const root = h('div', { class: 'stack loose' });
  const sm = ev.summary;
  root.append(
    sm.breach ? banner('bad', h('b', null, `${sm.breach} limit${sm.breach === 1 ? ' is' : 's are'} breached. `), ev.results.filter(r => r.status === 'breach').map(r => r.label).join('; ') + '.')
      : sm.warn ? banner('warn', h('b', null, `${sm.warn} limit${sm.warn === 1 ? ' is' : 's are'} close. `), 'Nothing is over, but a normal move could tip it.')
        : banner('info', h('b', null, 'Every limit is met. '), `${sm.ok} rule${sm.ok === 1 ? '' : 's'} checked.`),
    tradeSection(ctx, ui),
    rulesSection(ctx, ui, ev),
    blockedSection(ctx, ui, c),
    h('p', { class: 'fineprint' }, 'Limits are yours: they start from Acumen’s defaults and every figure can be changed or switched off. Nothing here is enforced anywhere; it is a check you run on yourself, the way an institution’s compliance system checks a portfolio manager.'));
  void pf;
  return root;
}

/* ------------------------------------------------------------------ the rules */
function itemsLine(r) {
  if (!r.items || !r.items.length) return null;
  const f = i => (r.unit === '%' ? pc(i.value) : r.unit === ' days' ? `${F.num(i.value, 1)} days` : r.unit === ' PKR' ? pkr(i.value) : String(i.value));
  return h('div', { class: 'row wrap dk-items' }, h('span', { class: 'muted fs-xs' }, 'Over: '), ...r.items.slice(0, 6).map(i => h('span', { class: 'chip outline' }, `${i.label} ${f(i)}`)), r.items.length > 6 ? h('span', { class: 'muted fs-xs' }, `and ${r.items.length - 6} more`) : null);
}

function ruleRow(ctx, ui, r) {
  const B = ctx.Book;
  const lim = numberInput({ value: r.limit, min: 0, ariaLabel: `${r.label}: limit`, width: '104px', onChange: v => { if (v != null) { B.setLimit(r.id, v); ui.redraw(); } } });
  const sw = toggle(r.disabled ? 'Off' : 'On', !r.disabled, on => { B.setOff(r.id, !on); ui.redraw(); });
  return h('div', { class: ['dk-rule', r.status] },
    h('div', { class: 'dk-rule-m' },
      h('div', { class: 'row wrap' }, h('b', null, r.label), statusChip(r.status), explain(r.hint)),
      meter(r),
      h('div', { class: 'row wrap fs-sm' }, h('span', null, h('span', { class: 'muted' }, 'Now '), h('b', null, ruleText(r))), r.at && r.status !== 'ok' ? h('span', { class: 'muted' }, `(${r.at})`) : null),
      itemsLine(r)),
    h('div', { class: 'dk-rule-c' }, h('div', { class: 'stack tight' }, h('div', { class: 'ic-l' }, r.kind === 'max' ? 'At most' : 'At least'), h('div', { class: 'row' }, lim, h('span', { class: 'muted fs-xs' }, r.unit.trim()))), sw));
}

function rulesSection(ctx, ui, ev) {
  const B = ctx.Book;
  const hasOwn = Object.keys(B.rules().limits).length || Object.keys(B.rules().off).length;
  return h('section', { class: 'stack' }, sectionTitle('Your limits', hasOwn ? h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (await ask({ title: 'Back to the defaults?', text: 'Your own limits are replaced by Acumen’s defaults. Your excluded-share list is cleared too.', confirm: 'Reset limits' })) { B.resetRules(); ui.redraw(); } } }, icon('refresh'), 'Back to defaults') : null, 'Change a figure or switch a rule off. The meter shows where you are, the tick shows the limit.'),
    ...U.GROUPS.map(g => {
      const rs = ev.results.filter(r => r.group === g && r.id !== 'blocked');
      if (!rs.length) return null;
      return card({ title: g, info: GROUP_NOTE[g], body: h('div', { class: 'stack dk-rules' }, ...rs.map(r => ruleRow(ctx, ui, r))) });
    }));
}

function blockedSection(ctx, ui, c) {
  const B = ctx.Book;
  const hit = c.pf.positions.filter(p => c.rules.blocked.includes(p.sym));
  const inp = h('input', { class: 'input mono', type: 'text', autocomplete: 'off', value: (B.rules().blocked || []).join(', '), placeholder: 'e.g. ENGRO, HUBC', 'aria-label': 'Excluded shares' });
  inp.addEventListener('change', () => { B.setBlocked(inp.value.split(/[\s,;]+/).filter(Boolean)); ui.redraw(); });
  return h('section', { class: 'stack' }, sectionTitle('Shares you never want to hold', null, 'A restricted list, as a fund would keep: names you will not buy, for any reason (ethics, a conflict, a past loss). A holding on it counts as a breach, and the trade check refuses to buy it.'),
    card({ body: h('div', { class: 'stack' }, field('Share symbols, separated by commas', inp), hit.length ? banner('bad', h('b', null, 'You hold ' + hit.map(p => p.sym).join(', ') + ', which you excluded.')) : null) }));
}

/* ------------------------------------------------------------------ check a trade before making it */
function tradeSection(ctx, ui) {
  const B = ctx.Book;
  const t = ui.state.trade || (ui.state.trade = { sym: '', side: 'buy', qty: '', price: '', auto: true });
  const out = h('div', { class: 'stack' });
  const listId = symbolList(ctx);
  const symIn = h('input', { class: 'input mono', type: 'text', list: listId, autocomplete: 'off', autocapitalize: 'characters', value: t.sym, placeholder: 'OGDC', 'aria-label': 'Share symbol' });
  const qtyIn = h('input', { class: 'input mono', type: 'text', inputmode: 'numeric', value: t.qty, placeholder: 'Shares', 'aria-label': 'Number of shares' });
  const pxIn = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', value: t.price, placeholder: 'Price', 'aria-label': 'Price per share' });
  const info = h('div', { class: 'fs-xs muted', role: 'status' });
  const cleanSym = () => String(symIn.value).trim().toUpperCase().replace(/^PSX:/, '');
  const modelPx = () => { const s = ctx.model.bySym.get(cleanSym()); if (s) return ctx.priceOf(s.id) || s.px; const r = ctx.bySym.get(cleanSym()); return r ? ctx.priceOf(r.id) || r.px : null; };
  const syncInfo = () => {
    const sym = cleanSym(); const s = ctx.model.bySym.get(sym); const r = !s && ctx.bySym.get(sym);
    const px = modelPx();
    info.textContent = !sym ? '' : s ? `${s.name} · last ${F.num(px, 2)} PKR` : r ? `${r.name} · last ${F.num(px, 2)} PKR · thinly traded: treated as market-like with extra risk of its own` : 'Not found in Acumen’s PSX data';
    if (px && (t.auto || !pxIn.value)) { pxIn.value = String(px); t.auto = true; }
  };
  symIn.addEventListener('input', () => { t.sym = symIn.value; syncInfo(); });
  symIn.addEventListener('change', () => { t.sym = symIn.value; t.auto = true; syncInfo(); });
  qtyIn.addEventListener('input', () => { t.qty = qtyIn.value; });
  pxIn.addEventListener('input', () => { t.price = pxIn.value; t.auto = false; });
  const side = seg([{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }], t.side, v => { t.side = v; out.replaceChildren(); }, { sm: true, label: 'Buy or sell' });

  const trade = () => ({ sym: cleanSym(), side: t.side, qty: Math.floor(Number(String(qtyIn.value).replace(/,/g, ''))) || 0, price: Number(String(pxIn.value).replace(/,/g, '')) || modelPx() || 0, date: ctx.calc().today });
  const need = tr => (!tr.sym ? 'Enter a share symbol.' : !(ctx.model.bySym.get(tr.sym) || ctx.bySym.get(tr.sym)) ? `${tr.sym} is not in Acumen’s PSX data.` : null);

  const check = () => {
    const tr = trade(); const bad = need(tr);
    if (bad) return replace(out, banner('warn', bad));
    if (!(tr.qty > 0)) return replace(out, banner('warn', 'Enter how many shares.'));
    const c = ctx.calc();
    const sim = U.simulateTrade({ model: ctx.model, lots: B.lots(), cash: B.cash(), rules: c.rules, trade: tr, env: ctx.env, participation: c.participation });
    if (!(sim.applied > 0)) return replace(out, banner('warn', tr.side === 'sell' ? `You hold no ${tr.sym} to sell.` : 'Check the price and number of shares.'));
    const value = sim.applied * tr.price; const cost = value * ((ctx.R.defaults.costs && ctx.R.defaults.costs.round_trip_pct) || 0.6) / 200;
    const byIdB = new Map(sim.before.ev.results.map(r => [r.id, r]));
    const changed = sim.after.ev.results.filter(r => { const b = byIdB.get(r.id); return r.status !== 'ok' || !b || b.status !== r.status || Math.abs((b.value ?? 0) - (r.value ?? 0)) > 1e-6; });
    const nb = sim.newBreaches;
    const ws = [...sim.worse.map(r => r.label.toLowerCase()), ...sim.over.filter(o => !sim.worse.some(w => w.id === o.id) || o.why === 'new').map(o => `${o.item} ${o.why === 'new' ? 'goes over' : 'goes further over'} the ${o.label.toLowerCase()} limit`)];
    const verdict = nb.length ? banner('bad', h('b', null, `This ${tr.side} would breach ${nb.length} limit${nb.length === 1 ? '' : 's'}: `), nb.map(r => r.label.toLowerCase()).join('; ') + '.')
      : ws.length ? banner('warn', h('b', null, 'It makes things worse: '), ws.join('; ') + '.')
        : sim.fixed.length ? banner('info', h('b', null, 'It fixes ' + (sim.fixed.length === 1 ? 'a breach: ' : sim.fixed.length + ' breaches: ')), sim.fixed.map(r => r.label.toLowerCase()).join('; ') + '.')
          : banner('info', h('b', null, 'No new breach. '), 'Every limit stays as it was.');
    const rb = sim.before.risk, ra = sim.after.risk;
    const d = (a, b, fmt) => `${fmt(a)} → ${fmt(b)}`;
    const short = sim.applied < tr.qty;
    replace(out, verdict,
      short ? banner('info', `You hold ${F.int(sim.applied)} ${tr.sym}, so only ${F.int(sim.applied)} shares are sold.`) : null,
      h('div', { class: 'stats dk-stats' },
        h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Trade value'), h('div', { class: 'v sm' }, pkr(value)), h('div', { class: 's' }, `about ${pkr(cost)} to deal`)),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Cash after'), h('div', { class: ['v sm', sim.cashAfter < 0 && 'dk-neg'] }, pkr(sim.cashAfter)), h('div', { class: 's' }, `${pc(sim.after.pf.cashW * 100)} of the portfolio`)),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Volatility, per year'), h('div', { class: 'v sm' }, d(rb.vol, ra.vol, v => pc(v, 1))), h('div', { class: 's' }, 'before → after')),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Value at risk, 1 day'), h('div', { class: 'v sm' }, d(rb.var95, ra.var95, v => pc(v, 2))), h('div', { class: 's' }, 'before → after')),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, 'Beta'), h('div', { class: 'v sm' }, d(rb.beta, ra.beta, v => F.num(v, 2))), h('div', { class: 's' }, 'before → after'))),
      changed.length ? card({ title: 'Limits that change or are not met', flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, TH('Limit'), TH('Before', 'r'), TH('After', 'r'), TH('Limit', 'r'), TH('After the trade'))),
        h('tbody', null, ...changed.map(r => { const b = byIdB.get(r.id); return h('tr', null, h('td', null, r.label), h('td', { class: 'r' }, b ? ruleText(b) : F.NA), h('td', { class: 'r' }, h('b', null, ruleText(r))), h('td', { class: 'r' }, r.id === 'blocked' ? F.NA : ruleText(r, 'limit')), h('td', null, statusChip(r.status))); })))) }) : null,
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'button', onclick: () => record(tr, sim) }, icon('check'), 'Record this trade in my holdings'), h('span', { class: 'muted fs-xs' }, 'Only changes the list on this device; it does not place an order.')));
  };

  const record = async (tr, sim) => {
    const short = sim.cashAfter < 0;
    if (!(await ask({ title: `Record this ${tr.side} of ${F.int(sim.applied)} ${tr.sym}?`, text: `Your holdings on this device change as if you had made the trade at ${F.num(tr.price, 2)} PKR.` + (short ? ' It costs more than your cash; the shortfall is not tracked, so cash becomes zero.' : ''), confirm: 'Record it' }))) return;
    const ap = U.applyTrade(B.lots(), B.cash(), { ...tr, qty: sim.applied });
    B.replace({ lots: ap.lots.map(l => (l.id === 'whatif' ? { ...l, id: uid() } : l)), cash: ap.cash });
    t.qty = ''; toast('Holdings updated'); ui.redraw();
  };

  const maxBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
    const tr = trade(); const bad = need(tr);
    if (bad) return replace(out, banner('warn', bad));
    if (t.side === 'sell') { const held = B.lots().filter(l => String(l.sym).toUpperCase() === tr.sym).reduce((a, l) => a + l.qty, 0); qtyIn.value = String(held); t.qty = qtyIn.value; return check(); }
    const c = ctx.calc();
    const mb = U.maxBuy({ model: ctx.model, lots: B.lots(), cash: B.cash(), rules: c.rules, sym: tr.sym, price: tr.price, env: ctx.env, participation: c.participation });
    const why = BIND[mb.binding] || (U.RULE_BY_ID[mb.binding] ? U.RULE_BY_ID[mb.binding].label.toLowerCase() : mb.binding);
    if (!(mb.qty > 0)) return replace(out, banner('bad', h('b', null, `You cannot buy any ${tr.sym} without breaking a limit. `), `Stopped by ${why}.`));
    qtyIn.value = String(mb.qty); t.qty = qtyIn.value;
    check();
    out.prepend(banner('info', h('b', null, `Largest purchase that breaks no limit and worsens none: ${F.int(mb.qty)} shares (${pkr(mb.qty * tr.price)}). `), `The next share would break ${why}.`));
  } }, 'Largest buy that breaks nothing');

  syncInfo();
  return h('section', { class: 'stack' }, sectionTitle('Check a trade before you make it', null, 'Pre-trade compliance: see every limit and the portfolio’s risk before and after the trade.'),
    card({ body: h('div', { class: 'stack' },
      h('div', { class: 'dk-trade' }, field('Share', symIn), h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Buy or sell'), side), field('Shares', qtyIn), field('Price (PKR)', pxIn)),
      info,
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'button', onclick: check }, 'Check this trade'), maxBtn),
      out) }));
}

