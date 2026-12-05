/* Optimizer: the mix of shares that suits the aim you choose inside your own limits, the trades that get there with their costs, and how many shares
   one new position can be. Aladdin's portfolio construction and position sizing, for a PSX share portfolio. The working is in lib/desk/optimize.js. */
import { h, replace, copyText } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import * as U from '../../lib/desk/rules.js';
import * as O from '../../lib/desk/optimize.js';
import { card, banner, field, toast, select, chip } from '../kit.js';
import { icon } from '../../lib/icons.js';
import { sectionTitle } from '../../screens/common.js';
import { pkr, pc, spc } from './ctx.js';
import { TH, numberInput, noteLine, symbolList } from './parts.js';

const BIND = { risk: 'the loss you accept if the stop is hit', cash: 'your cash', size: 'the size cap', blocked: 'the share being on your excluded list', price: 'a missing price', limit: 'a limit' };
const bindText = id => BIND[id] || (U.RULE_BY_ID[id] ? `your limit on “${U.RULE_BY_ID[id].label.toLowerCase()}”` : id);
const cleanSym = v => String(v || '').trim().toUpperCase().replace(/^PSX:/, '');

export function optimizerTab(ctx, ui) {
  const st = ui.state.opt || (ui.state.opt = { method: 'minvar', extra: [], keep: [], views: {}, cash: null, vol: null, size: { sym: '', entry: '', stop: '', risk: 0.5, auto: true } });
  const root = h('div', { class: 'stack loose' });
  root.append(
    banner('info', h('b', null, 'A starting point, not a recommendation. '), 'The optimizer works from the risk model, which looks backward and cannot see news. It finds the mix of the shares you choose that best meets the aim you pick without breaking your own limits, and lists the trades it would take, with the cost of making them.'),
    rebalanceSection(ctx, ui, st), sizingSection(ctx, ui, st));
  return root;
}

/* ------------------------------------------------------------------ the shares the optimizer may use, and the limits on each */
function bounds(c, u, nav) {
  const { limits, off, blocked } = c.rules; const on = id => !off[id];
  let hi = on('max_position_pct') ? limits.max_position_pct / 100 : 1;
  if (on('max_days_to_sell') && u.s.adv > 0) hi = Math.min(hi, limits.max_days_to_sell * (c.participation / 100) * u.s.adv / nav);
  if (blocked.includes(u.sym) || (on('min_adv_value') && !(u.s.adv >= limits.min_adv_value))) hi = 0;
  if (u.keep) return { lo: u.w, hi: u.w, why: 'kept' };
  return { lo: 0, hi, why: hi === 0 ? (blocked.includes(u.sym) ? 'excluded' : 'thin') : null };
}

function universe(ctx, st, c) {
  const out = []; const seen = new Set();
  for (const p of c.pf.positions) { out.push({ sym: p.sym, s: p.s, px: p.px, sec: p.sec, held: true, w: p.w, keep: st.keep.includes(p.sym) }); seen.add(p.sym); }
  for (const sym of st.extra) {
    if (seen.has(sym)) continue;
    const s = ctx.model.bySym.get(sym); if (!s) continue;
    out.push({ sym, s, px: ctx.priceOf(s.id) || s.px, sec: s.sec, held: false, w: 0, keep: false }); seen.add(sym);
  }
  return out;
}

/* ------------------------------------------------------------------ rebalance */
function rebalanceSection(ctx, ui, st) {
  const c0 = ctx.calc(); const R = ctx.R;
  const lim = c0.rules.limits; const off = c0.rules.off;
  const costPct = (R.defaults.costs && R.defaults.costs.round_trip_pct) || 0.6;
  const out = h('div', { class: 'stack' });
  const listId = symbolList(ctx);
  const m = O.METHODS.find(x => x.id === st.method) || O.METHODS[0];
  const defCash = Math.round(Math.min(Math.max(c0.pf.cashW * 100, off.min_cash_pct ? 0 : lim.min_cash_pct), off.max_cash_pct ? 100 : lim.max_cash_pct) * 10) / 10;
  const cashPct = st.cash == null ? defCash : st.cash;
  const nowRisk = c0.risk;
  const targetVol = st.vol == null ? Math.round(nowRisk.vol * 10) / 10 : st.vol;

  const methodBox = h('div', { class: 'stack tight' });
  const hint = h('p', { class: 'muted fs-sm dk-note' }, m.hint);
  const methodSel = select(O.METHODS.map(x => ({ value: x.id, label: x.label })), st.method, v => { st.method = v; ui.redraw(); }, { 'aria-label': 'What the optimizer aims for' });
  methodBox.append(field('Aim', methodSel), hint);

  const cashIn = numberInput({ value: cashPct, min: 0, max: 100, ariaLabel: 'Cash to keep, percent', onChange: v => { st.cash = v; ui.redraw(); } });
  const volIn = numberInput({ value: targetVol, min: 1, max: 200, ariaLabel: 'Volatility to stay under, percent a year', onChange: v => { st.vol = v; ui.redraw(); } });
  const addIn = h('input', { class: 'input mono', type: 'text', list: listId, autocomplete: 'off', autocapitalize: 'characters', placeholder: 'OGDC', 'aria-label': 'Add a share' });
  const addOne = () => {
    const sym = cleanSym(addIn.value); if (!sym) return;
    if (!ctx.model.bySym.get(sym)) return toast(`${sym} is not in the risk model (too thinly traded or unknown)`);
    if (c0.rules.blocked.includes(sym)) return toast(`${sym} is on your excluded list`);
    if (!st.extra.includes(sym) && !c0.pf.positions.some(p => p.sym === sym)) st.extra.push(sym);
    addIn.value = ''; ui.redraw();
  };
  addIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addOne(); } });
  const liquid = () => {
    const have = new Set([...c0.pf.positions.map(p => p.sym), ...st.extra]);
    const top = ctx.R.shares.filter(s => !have.has(s.sym) && !c0.rules.blocked.includes(s.sym) && s.adv >= Math.max(lim.min_adv_value, 1)).sort((a, b) => b.adv - a.adv).slice(0, 20);
    st.extra.push(...top.map(s => s.sym)); toast(`${top.length} actively traded shares added`); ui.redraw();
  };
  const diversify = () => {
    const sg = O.suggestAdditions(ctx.model, c0.pf, { rules: c0.rules, env: ctx.env, slice: 0.05, count: 6 });
    const add = sg.filter(x => !st.extra.includes(x.sym)).map(x => x.sym); st.extra.push(...add);
    toast(add.length ? `Added ${add.join(', ')}, the shares that would lower your risk most` : 'Nothing new to suggest'); ui.redraw();
  };
  const controls = h('div', { class: 'stack' },
    h('div', { class: 'dk-opt-grid' },
      methodBox,
      field('Cash to keep (% of the portfolio)', cashIn, `You hold ${pc(c0.pf.cashW * 100)} now; your limits allow ${off.min_cash_pct ? 0 : lim.min_cash_pct}% to ${off.max_cash_pct ? 100 : lim.max_cash_pct}%.`),
      st.method === 'views' ? field('Stay under this volatility (% a year)', volIn, `You are at ${pc(nowRisk.vol)} now.`) : null),
    h('div', { class: 'row wrap dk-opt-add' },
      h('div', { class: 'grow' }, field('Add a share to choose from', addIn)),
      h('button', { class: 'btn', type: 'button', onclick: addOne }, icon('plus'), 'Add'),
      h('button', { class: 'btn', type: 'button', onclick: diversify, title: 'Adds the shares that would lower your volatility most if you moved 5% of the portfolio into them' }, 'Add diversifiers'),
      h('button', { class: 'btn', type: 'button', onclick: liquid, title: 'Adds the 20 shares with the most daily trading that you do not hold' }, 'Add 20 most traded')));

  // ---- the work
  const run = () => {
    const c = ctx.calc(); const nav = c.pf.nav;
    if (!(nav > 0)) return replace(out, noteLine('Add holdings or cash first.'));
    const uni = universe(ctx, st, c);
    const assets = uni.map(u => { const b = bounds(c, u, nav); return { sym: u.sym, s: u.s, px: u.px, sec: u.sec, lo: b.lo, hi: b.hi, why: b.why }; });
    const budget = 1 - cashPct / 100;
    const sectorCap = c.rules.off.max_sector_pct ? null : c.rules.limits.max_sector_pct / 100;
    const views = {}; for (const u of uni) { const v = st.views[u.sym]; if (Number.isFinite(v)) views[u.sym] = v; }
    const univ = universeTable(ctx, ui, st, uni, assets, c);
    const res = O.optimize({ model: ctx.model, assets, method: st.method, budget, sectorCap, views, targetVol });
    if (!res.ok) return replace(out, univ, failure(res, assets, c, budget, st));
    const plan = O.planTrades({ model: ctx.model, lots: c.b.lots, cash: c.b.cash, assets, w: res.w, env: ctx.env, costPct, participation: c.participation, sectorCap, date: c.today });
    const ev = U.evaluate({ model: ctx.model, pf: plan.after, rules: c.rules, participation: c.participation });
    const now = O.describe(ctx.model, c.pf, { views }); const after = O.describe(ctx.model, plan.after, { views });
    replace(out, univ,
      res.note ? banner('info', res.note) : null,
      plan.shortfall ? banner('warn', 'The sales and cash do not quite cover the purchases after costs, so a little less is bought than the plan wants.') : null,
      headline(now, after, plan, st),
      compareCard(c, ev, now, after, views),
      tradesCard(ctx, c, plan, res, assets),
      noteLine(`Costs assume ${F.num(costPct, 1)}% for a round trip (buy and sell), half on each trade. Trades smaller than 0.5% of the portfolio are left out unless a limit needs them. Days to trade assume you take ${F.num(c.participation, 0)}% of each share’s daily trading. Nothing here is placed or saved: use the list to place the orders yourself, then record them on the Holdings tab.`));
  };
  run();
  return h('section', { class: 'stack' }, sectionTitle('Rebalance within your limits', null, 'Choose an aim and the shares to use. The position size, sector, cash and liquidity limits come from the Limits tab; the shares you keep stay as they are.'), card({ body: controls }), out);
}

/* ------------------------------------------------------------------ what the optimizer is working with */
function universeTable(ctx, ui, st, uni, assets, c) {
  const views = st.method === 'views';
  const tbl = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, TH('Share'), TH('Now', 'r'), TH('Most allowed', 'r', 'The most the optimizer may hold: your position limit, or less where the share trades too little to sell within your days-to-sell limit'), TH('Keep as it is'), views ? TH('Your view, % a year', 'r', 'The return you expect from this share over a year. The optimizer has no forecasts of its own: Acumen found no reliable edge in predicting returns.') : null, TH(''))),
    h('tbody', null, ...uni.map((u, i) => {
      const a = assets[i];
      const keep = h('input', { type: 'checkbox', checked: u.keep, disabled: !u.held, 'aria-label': `Keep ${u.sym} as it is`, onchange: e => { st.keep = e.target.checked ? [...st.keep, u.sym] : st.keep.filter(x => x !== u.sym); ui.redraw(); } });
      const view = views ? numberInput({ value: Number.isFinite(st.views[u.sym]) ? st.views[u.sym] : '', min: -100, max: 300, width: '84px', placeholder: '0', ariaLabel: `Return you expect from ${u.sym}, percent a year`, onChange: v => { if (v == null) delete st.views[u.sym]; else st.views[u.sym] = v; ui.redraw(); } }) : null;
      const rm = u.held ? null : h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': `Remove ${u.sym}`, onclick: () => { st.extra = st.extra.filter(x => x !== u.sym); ui.redraw(); } }, icon('x'));
      const cap = a.why === 'kept' ? 'as now' : a.why === 'excluded' ? 'none (excluded)' : a.why === 'thin' ? 'none (trades too little)' : pc(a.hi * 100);
      return h('tr', null, h('td', null, h('b', { class: 'sym' }, u.sym), h('span', { class: 'nm' }, ' ' + u.sec + (u.held ? '' : ' · new'))), h('td', { class: 'r' }, u.held ? pc(u.w * 100) : F.NA), h('td', { class: 'r' }, cap), h('td', null, keep), views ? h('td', { class: 'r' }, view) : null, h('td', { class: 'r' }, rm));
    })));
  const n = uni.filter(u => !u.held).length;
  return card({ title: `Shares the optimizer may use (${uni.length}${n ? `, ${n} new` : ''})`, flush: true, body: h('div', { class: 'tbl-wrap' }, tbl) });
}

function failure(res, assets, c, budget, st) {
  const msg = res.reason === 'caps' ? [`With these shares and limits, at most ${pc(res.max * 100)} of the portfolio can be invested; you asked for ${pc(budget * 100)}.`, ` Add more shares (each can hold at most ${pc(c.rules.limits.max_position_pct)}), raise a limit on the Limits tab, or keep more cash.`]
    : res.reason === 'floors' || res.reason === 'sector floors' ? ['The shares you chose to keep already take more than your limits allow.', ' Un-tick one of them, or raise the limit.']
      : res.reason === 'no views' ? ['Enter the return you expect from at least one share, in the “Your view” column.', ' The optimizer has no forecasts of its own.']
        : ['There is nothing to optimize with these choices.', ''];
  void st;
  return banner('warn', h('b', null, msg[0]), msg[1]);
}

/* ------------------------------------------------------------------ the result in words and numbers */
function headline(now, after, plan, st) {
  const buys = plan.rows.filter(r => r.side === 'buy').sort((a, b) => b.value - a.value).slice(0, 3).map(r => r.sym);
  const sells = plan.rows.filter(r => r.side === 'sell').sort((a, b) => a.value - b.value).slice(0, 3).map(r => r.sym);
  if (!buys.length && !sells.length) return banner('info', h('b', null, 'Nothing worth changing. '), 'Within your limits and the costs of trading, your holdings are already close to this aim.');
  const dv = after.vol - now.vol;
  const move = [sells.length ? `selling ${sells.join(', ')}` : null, buys.length ? `buying ${buys.join(', ')}` : null].filter(Boolean).join(' and ');
  const exp = st.method === 'views' && F.isNum(now.expected) && F.isNum(after.expected) ? ` Your views expect ${F.num(after.expected, 1)}% a year instead of ${F.num(now.expected, 1)}%.` : '';
  return banner(dv <= 0 ? 'info' : 'warn', h('b', null, `${dv <= 0 ? 'Lowers' : 'Raises'} volatility from ${pc(now.vol)} to ${pc(after.vol)} a year, `), `by ${move}. It costs about ${pkr(plan.cost)} to trade (${F.num(plan.cost / plan.nav * 100, 2)}% of the portfolio).${exp}`);
}

function compareCard(c, ev, now, after, views) {
  const has = Object.keys(views).length > 0;
  const rows = [
    ['Volatility, per year', pc(now.vol), pc(after.vol), after.vol - now.vol, true],
    ['Value at risk, 1 day (95%)', pc(now.var, 2), pc(after.var, 2), after.var - now.var, true],
    ['Beta to the KSE-100', F.num(now.beta, 2), F.num(after.beta, 2), after.beta - now.beta, true],
    ['Effective number of holdings', F.num(now.effN, 1), F.num(after.effN, 1), after.effN - now.effN, false],
    ['Holdings', F.int(now.holdings), F.int(after.holdings), after.holdings - now.holdings, null],
    ['Largest position', `${now.top.sym} ${pc(now.top.w * 100)}`, `${after.top.sym} ${pc(after.top.w * 100)}`, after.top.w - now.top.w, true],
    ['Largest sector', `${now.sector.name} ${pc(now.sector.w * 100)}`, `${after.sector.name} ${pc(after.sector.w * 100)}`, after.sector.w - now.sector.w, true],
    ['Cash', pc(now.cashW * 100), pc(after.cashW * 100), after.cashW - now.cashW, null],
    ['Limits breached', F.int(c.compliance.summary.breach), F.int(ev.summary.breach), ev.summary.breach - c.compliance.summary.breach, true],
    has ? ['Return your views expect, per year', F.isNum(now.expected) ? pc(now.expected) : F.NA, F.isNum(after.expected) ? pc(after.expected) : F.NA, (after.expected || 0) - (now.expected || 0), false] : null,
  ].filter(Boolean);
  const tone = (d, lowerIsBetter) => (lowerIsBetter == null || Math.abs(d) < 1e-9 ? '' : (d < 0) === lowerIsBetter ? 'up' : 'down');
  const change = (k, d, lower) => {
    if (Math.abs(d) < 1e-9) return F.NA;
    const dec = k === 'Holdings' || k === 'Limits breached' ? 0 : k === 'Beta to the KSE-100' || k.includes('Value at risk') ? 2 : 1;
    const text = k.startsWith('Largest') || k === 'Cash' ? spc(d * 100) : F.num(d, dec, { sign: true });
    return h('span', { class: ['chg', tone(d, lower)] }, text);
  };
  const line = ([k, a, b, d, lower]) => h('tr', null, h('td', null, k), h('td', { class: 'r' }, a), h('td', { class: 'r' }, h('b', null, b)), h('td', { class: 'r' }, change(k, d, lower)));
  const left = ev.results.filter(r => r.status === 'breach');
  const foot = left.length
    ? banner('warn', h('b', null, 'Still over after the trades: '), left.map(r => r.label.toLowerCase()).join('; ') + '. Add shares or loosen a limit if you want these gone too.')
    : noteLine('Every limit that is switched on is met after the trades.');
  return card({ title: 'Now and after the trades', flush: true, body: h('div', null,
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, TH('Measure'), TH('Now', 'r'), TH('After', 'r'), TH('Change', 'r'))),
      h('tbody', null, ...rows.map(line)))),
    h('div', { class: 'dk-pad' }, foot)) });
}

function tradesCard(ctx, c, plan, res, assets) {
  const rows = plan.rows.filter(r => r.side !== 'hold').sort((a, b) => (a.side === b.side ? Math.abs(b.value) - Math.abs(a.value) : a.side === 'sell' ? -1 : 1));
  const slow = rows.filter(r => r.days > c.rules.limits.max_days_to_sell);
  const text = () => ['Acumen rebalance (' + c.today + ')', ...rows.map(r => `${r.side.toUpperCase()} ${F.int(Math.abs(r.dq))} ${r.sym} @ ${F.num(r.px, 2)}  (PKR ${F.int(Math.abs(r.value))})`), `Buys PKR ${F.int(plan.bought)}, sales PKR ${F.int(plan.sold)}, costs about PKR ${F.int(plan.cost)}`].join('\n');
  void res; void assets;
  if (!rows.length) return card({ title: 'Trades', body: noteLine('No trades.') });
  return card({ title: `Trades (${rows.length})`, flush: true,
    actions: h('button', { class: 'btn sm', type: 'button', onclick: async () => toast((await copyText(text())) ? 'Trade list copied' : 'Could not copy; select the table instead') }, icon('copy'), 'Copy list'),
    body: h('div', null,
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, TH('Share'), TH('Action'), TH('Shares', 'r'), TH('Price (PKR)', 'r'), TH('Value (PKR)', 'r'), TH('Weight', 'r', 'Share of the portfolio, now and after'), TH('Days to trade', 'r', 'At your share of daily trading'))),
        h('tbody', null, ...rows.map(r => h('tr', null,
          h('td', null, h('b', { class: 'sym' }, r.sym), h('span', { class: 'nm' }, ' ' + r.sec)),
          h('td', null, chip(r.side === 'buy' ? 'Buy' : 'Sell', r.side === 'buy' ? 'up' : 'down')),
          h('td', { class: 'r' }, F.int(Math.abs(r.dq))), h('td', { class: 'r' }, F.num(r.px, 2)), h('td', { class: 'r' }, F.int(Math.abs(r.value))),
          h('td', { class: 'r' }, `${pc(r.curW * 100)} → ${pc(r.tgtW * 100)}`),
          h('td', { class: 'r' }, r.days > 0 ? (r.days < 0.1 ? 'under a day' : F.num(r.days, 1)) : F.NA)))))),
      h('div', { class: 'dk-pad' },
        h('div', { class: 'row wrap fs-sm' }, h('span', null, h('span', { class: 'muted' }, 'Buy '), h('b', null, pkr(plan.bought))), h('span', null, h('span', { class: 'muted' }, 'Sell '), h('b', null, pkr(plan.sold))), h('span', null, h('span', { class: 'muted' }, 'Costs '), h('b', null, pkr(plan.cost))), h('span', null, h('span', { class: 'muted' }, 'Turnover '), h('b', null, pc(plan.turnover * 100, 0))), h('span', null, h('span', { class: 'muted' }, 'Cash after '), h('b', null, pkr(plan.cashAfter)))),
        slow.length ? banner('warn', h('b', null, 'Slow to trade: '), slow.map(r => `${r.sym} (${F.num(r.days, 1)} days)`).join(', ') + `. Spread these over more than ${F.num(c.rules.limits.max_days_to_sell, 0)} days or take a bigger share of the day’s trading.`) : null)) });
}

/* ------------------------------------------------------------------ how many shares */
function sizingSection(ctx, ui, st) {
  const z = st.size;
  const out = h('div', { class: 'stack' });
  const listId = symbolList(ctx);
  const symIn = h('input', { class: 'input mono', type: 'text', list: listId, autocomplete: 'off', autocapitalize: 'characters', value: z.sym, placeholder: 'OGDC', 'aria-label': 'Share symbol' });
  const entryIn = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', value: z.entry, placeholder: 'Price', 'aria-label': 'Entry price' });
  const stopIn = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', value: z.stop, placeholder: 'optional', 'aria-label': 'Stop price' });
  const riskIn = h('input', { class: 'input mono', type: 'text', inputmode: 'decimal', value: z.risk, 'aria-label': 'Loss you accept, percent of the portfolio' });
  const px = () => { const sym = cleanSym(symIn.value); const s = ctx.model.bySym.get(sym); if (s) return ctx.priceOf(s.id) || s.px; const r = ctx.bySym.get(sym); return r ? ctx.priceOf(r.id) || r.px : null; };
  const num = el => Number(String(el.value).replace(/,/g, '')) || 0;
  const info = h('div', { class: 'fs-xs muted', role: 'status' });
  const sync = () => { const sym = cleanSym(symIn.value); const s = ctx.model.bySym.get(sym); const p = px(); info.textContent = !sym ? '' : s ? `${s.name} · last ${F.num(p, 2)} PKR` : p ? `Thinly traded · last ${F.num(p, 2)} PKR · treated as market-like with extra risk of its own` : 'Not found in Acumen’s PSX data'; if (p && z.auto) entryIn.value = String(p); };
  symIn.addEventListener('input', () => { z.sym = symIn.value; sync(); });
  symIn.addEventListener('change', () => { z.sym = symIn.value; z.auto = true; sync(); });
  entryIn.addEventListener('input', () => { z.entry = entryIn.value; z.auto = false; });
  stopIn.addEventListener('input', () => { z.stop = stopIn.value; });
  riskIn.addEventListener('input', () => { z.risk = riskIn.value; });
  const go = () => {
    const c = ctx.calc(); const sym = cleanSym(symIn.value);
    if (!sym) return replace(out, banner('warn', 'Enter a share symbol.'));
    const entry = num(entryIn) || px() || 0; const stop = num(stopIn) || null; const riskPct = num(riskIn);
    if (!(entry > 0) && !ctx.model.bySym.get(sym) && !ctx.bySym.get(sym)) return replace(out, banner('warn', `${sym} is not in Acumen’s PSX data. Check the symbol (a company that changed its name has a new one).`));
    if (!(riskPct > 0)) return replace(out, banner('warn', 'Enter how much of the portfolio you accept losing on this trade, for example 0.5.'));
    if (stop && stop >= entry) return replace(out, banner('warn', 'A stop for a purchase must be below the price you pay.'));
    const r = O.sizePosition({ model: ctx.model, lots: c.b.lots, cash: c.b.cash, rules: c.rules, env: ctx.env, participation: c.participation, sym, entry, stop, riskPct });
    if (!r.ok) return replace(out, banner('warn', r.reason === 'unknown' ? `${sym} is not in Acumen’s PSX data.` : 'Check the price.'));
    const set = r.binding === 'risk' ? 'The loss you accept sets this size.' : `Your limits set this size: ${bindText(r.binding)}. On the loss you accept alone it would be ${F.int(r.riskQty)} shares.`;
    const cost = r.value * (((ctx.R.defaults.costs && ctx.R.defaults.costs.round_trip_pct) || 0.6) / 200);
    const check = r.qty > 0 ? h('button', { class: 'btn', type: 'button', onclick: () => { ui.state.trade = { sym, side: 'buy', qty: String(r.qty), price: String(entry), auto: false }; ui.go('limits'); } }, 'Check this trade on the Limits tab') : null;
    replace(out,
      r.qty > 0 ? h('div', { class: 'dk-result' }, h('div', { class: 'dk-big' }, F.int(r.qty), h('span', { class: 'fs-sm muted' }, ' shares')), h('div', { class: 'dk-big-s' }, `${pkr(r.value)} · ${pc(r.weight * 100)} of the portfolio`, h('br'), `about ${pkr(cost)} to buy`))
        : banner('bad', h('b', null, `You cannot buy any ${sym} without breaking a limit. `), `Stopped by ${bindText(r.binding)}.`),
      r.qty > 0 ? h('p', { class: 'fs-sm ink-2' }, set) : null,
      r.qty > 0 ? h('p', { class: 'fs-sm ink-2' }, r.basis === 'stop' ? `If it falls to your stop (${F.num(stop, 2)}, ${F.num(r.distPct, 1)}% below), you lose ${pkr(r.atRisk)}, which is ${pc(r.atRiskPct, 2)} of the portfolio.` : `With no stop, the size rests on a bad week: a fall of ${F.num(r.distPct, 1)}% (two standard deviations over five days) would cost ${pkr(r.atRisk)}, ${pc(r.atRiskPct, 2)} of the portfolio.`) : null,
      r.sim && r.qty > 0 ? banner('info', h('b', null, 'Limits stay met. '), r.sim.after.ev.summary.breach ? `${r.sim.after.ev.summary.breach} limit${r.sim.after.ev.summary.breach === 1 ? ' is' : 's are'} still over from before this trade.` : 'No limit is over after it.') : null,
      check);
  };
  sync();
  return h('section', { class: 'stack' }, sectionTitle('How many shares?', null, 'Position sizing: the number of shares whose loss, if your stop is hit, is the share of the portfolio you accept losing, then cut back to what your limits allow.'),
    card({ body: h('div', { class: 'stack' },
      h('div', { class: 'dk-size' }, field('Share', symIn), field('Price (PKR)', entryIn), field('Stop (PKR)', stopIn, 'Where you would sell at a loss'), field('Loss you accept (% of portfolio)', riskIn)),
      info,
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'button', onclick: go }, 'Work out the size')),
      out) }));
}
