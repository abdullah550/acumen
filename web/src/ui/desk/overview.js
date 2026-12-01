/* Overview: how risky is the portfolio, where does the risk come from, and what is the market doing. All of it from the risk model's numbers. */
import { h } from '../../lib/dom.js';
import { linkProps } from '../../lib/router.js';
import * as F from '../../lib/fmt.js';
import * as E from '../../lib/desk/engine.js';
import { card, stat, banner, chip, seg } from '../kit.js';
import { stackBar } from '../charts.js';
import { sectionTitle } from '../../screens/common.js';
import { pkr, pc, spc } from './ctx.js';
import { bar, TH, noteLine } from './parts.js';

const HORIZONS = [{ value: 1, label: '1 day' }, { value: 5, label: '1 week' }, { value: 21, label: '1 month' }];
const HLAB = { 1: 'day', 5: 'week', 21: 'month' };

export function overviewTab(ctx, ui) {
  const c = ctx.calc();
  const { pf } = c;
  const horizon = Number(c.b.settings.horizon) || 1;
  const risk = horizon === 1 ? c.risk : E.portfolioRisk(ctx.model, pf, { horizon });
  const root = h('div', { class: 'stack loose' });
  const hl = HLAB[horizon] || `${horizon} days`;
  const beta = risk.beta;
  const sp = risk.split;

  const horizonSel = seg(HORIZONS, horizon, v => { ctx.Book.setSetting('horizon', v); ui.redraw(); }, { sm: true, label: 'Risk horizon' });
  root.append(
    banner('info', h('b', null, `Your portfolio is worth ${pkr(pf.nav)}. `),
      `In a typical year it swings about ${pc(risk.vol, 0)} either way. On 1 ${hl} in 20 it should lose ${pc(risk.var95)} or more (${pkr(pf.nav * risk.var95 / 100)})`,
      F.isNum(beta) ? `, and it moves about ${F.num(beta, 2)}% for each 1% the KSE-100 moves.` : '.'),
    h('div', { class: 'row between wrap' }, h('div', { class: 'ic-l' }, 'Risk figures for'), horizonSel),
    h('div', { class: 'stats dk-stats' },
      stat('Portfolio value', pkr(pf.nav), `${pkr(pf.invested)} in shares · ${pc(pf.cashW * 100, 0)} cash`, { small: true }),
      stat('Volatility, per year', pc(risk.vol), 'typical swing, one standard deviation', { small: true, info: 'How much the value typically moves in a year, from the risk model: each holding’s link to the market, the rupee and its sector, plus its own ups and downs, all combined with the way they move together.' }),
      stat(`Value at risk, 1 ${hl}`, pc(risk.var95), `${pkr(pf.nav * risk.var95 / 100)} · 1 ${hl} in 20`, { small: true, info: `The loss that is exceeded on only 1 ${hl} in 20, assuming ordinary (bell-shaped) swings. Real bad days can be worse than the curve: see the replay line below.` }),
      stat(`Average loss on the worst ${hl}s`, pc(risk.es95), `${pkr(pf.nav * risk.es95 / 100)} · expected shortfall`, { small: true, info: 'On the worst 1 in 20 periods, the average loss. It is always larger than the value at risk.' }),
      stat('Beta to the KSE-100', F.isNum(beta) ? F.num(beta, 2) : F.NA, F.isNum(beta) ? `${F.num(beta * 10, 1)}% for a 10% market move` : null, { small: true }),
      stat('Real number of holdings', F.isNum(risk.effN) ? F.num(risk.effN, 1) : F.NA, `${pf.positions.length} listed · ${F.isNum(risk.divRatio) ? `diversification ${F.num(risk.divRatio, 2)}×` : ''}`, { small: true, info: 'If every holding were the same size this would equal the number of holdings; a few big positions pull it down. Diversification is the average holding’s volatility divided by the portfolio’s: above 1 means the holdings offset each other.' })));

  if (pf.unknown.length) root.append(banner('warn', h('b', null, `${pf.unknown.length === 1 ? 'One holding is' : pf.unknown.length + ' holdings are'} not valued: `), pf.unknown.map(u => u.sym).join(', '), '. The symbol is not in Acumen’s PSX data, so it is left out of every figure here. Check the spelling on the Holdings tab.'));
  const synth = pf.positions.filter(p => p.s.synthetic);
  if (synth.length) root.append(banner('info', h('b', null, 'Thinly traded: '), synth.map(p => p.sym).join(', '), ' trade too little for the risk model, so each is treated as moving with the market plus a generous allowance of its own risk.'));

  /* ---- where the risk comes from ---- */
  const parts = [
    { label: 'The market', value: sp.market * 100, color: 'var(--accent)', text: pc(sp.market * 100, 0) },
    { label: 'The rupee', value: Math.max(sp.fx, 0) * 100, color: 'var(--mk-fx)', text: pc(Math.max(sp.fx, 0) * 100, 0) },
    { label: 'Sectors', value: Math.max(sp.sector, 0) * 100, color: 'var(--mk-psx)', text: pc(Math.max(sp.sector, 0) * 100, 0) },
    { label: 'Each company’s own news', value: sp.own * 100, color: 'var(--ink-3)', text: pc(sp.own * 100, 0) },
  ];
  const biggest = parts.slice().sort((a, b) => b.value - a.value)[0];
  const histLine = risk.hist ? `Replaying the last ${F.int(risk.hist.days)} trading days of market and sector moves on today’s holdings gives a 1-in-20 loss of ${pc(risk.hist.var95)} and a worst day of ${pc(risk.hist.worst)} (market and sector moves only; each company’s own news is on top).` : null;
  root.append(h('div', { class: 'grid c2 top' },
    card({ title: 'Where your risk comes from', info: 'Each holding’s ups and downs are split into what it shares with the whole market, with the dollar/rupee rate, with its sector, and what is only its own. The split adds up to 100%.',
      body: h('div', { class: 'stack' },
        stackBar(parts, { height: 14 }),
        h('p', { class: 'fs-sm ink-2' }, `${biggest.label === 'The market' ? 'Mostly the market' : `The biggest part is ${biggest.label.toLowerCase()}`}: ${biggest.text} of the risk. `,
          sp.market + Math.max(sp.fx, 0) + Math.max(sp.sector, 0) > 0.85 ? 'Almost all of it is shared with other shares, so adding more names of the same kind will not reduce it much.' : 'A good part is each company’s own news, which spreads out as you add more names.'),
        histLine ? noteLine(histLine) : null) }),
    card({ title: 'The market right now', info: 'The KSE-100 over the same history the risk model uses.', body: marketBlock(ctx) })));

  /* ---- holdings by weight and by risk ---- */
  root.append(positionsCard(ctx, c, risk));

  /* ---- sectors and pairs ---- */
  const secs = sectorRows(pf);
  root.append(h('div', { class: 'grid c2 top' },
    card({ title: 'By sector', body: secs.length ? h('div', { class: 'stack tight dk-secs' }, ...secs.map(s => h('div', { class: 'dk-sec-row' }, h('span', { class: 'dk-sec-n', title: s.sec }, s.sec), bar(s.w, secs[0].w, s.w * 100 > (c.rules.limits.max_sector_pct || 100) ? 'bad' : 'acc'), h('b', null, pc(s.w * 100))))) : noteLine('No holdings.') }),
    card({ title: 'Holdings that move together', info: 'Correlation from the risk model’s market, rupee and sector links only. Two shares near 1 move almost as one, so together they count as one bet.',
      body: pairsBlock(risk) })));

  root.append(h('p', { class: 'fineprint' }, `Risk model: ${F.int(ctx.R.model.n_shares)} liquid shares, ${ctx.R.model.n_factors} factors (the market, USD/PKR and ${ctx.R.model.n_factors - 2} sectors), fitted on ${F.date(ctx.R.model.from, { year: true })} to ${F.date(ctx.R.model.to, { year: true })}, recent days counting more. Typical fit: the factors explain about ${F.num((ctx.R.model.quality.median_r2 || 0) * 100, 0)}% of a share’s daily swings; the rest is the share’s own. A model estimate from past data, not a forecast or advice. `, h('a', { ...linkProps('/evidence') }, 'How Acumen tests its numbers')));
  return root;
}

function sectorRows(pf) {
  const m = new Map();
  for (const p of pf.positions) m.set(p.sec, (m.get(p.sec) || 0) + p.w);
  return [...m.entries()].map(([sec, w]) => ({ sec, w })).sort((a, b) => b.w - a.w);
}

function marketBlock(ctx) {
  const m = ctx.R.market || {};
  const ratio = m.vol_ratio;
  const regime = !F.isNum(ratio) ? null : ratio >= 1.5 ? ['bad', 'Stormy'] : ratio >= 1.15 ? ['warn', 'Choppier than usual'] : ratio <= 0.8 ? ['up', 'Calmer than usual'] : ['outline', 'Normal'];
  return h('div', { class: 'stack' },
    h('div', { class: 'row wrap' }, regime ? chip(regime[1], regime[0]) : null, chip(`KSE-100 ${spc(m.dd_pct)} from its 52-week high`, 'outline')),
    h('dl', { class: 'kv' },
      h('dt', null, 'Market volatility now'), h('dd', null, pc(m.vol_now)),
      h('dt', null, 'Over the last year'), h('dd', null, pc(m.vol_year)),
      h('dt', null, 'Worst day in the history'), h('dd', null, spc(m.worst && m.worst['1d'])),
      h('dt', null, 'Worst week'), h('dd', null, spc(m.worst && m.worst['5d'])),
      h('dt', null, 'Worst month'), h('dd', null, spc(m.worst && m.worst['21d'])),
      h('dt', null, 'Worst quarter'), h('dd', null, spc(m.worst && m.worst['63d']))),
    noteLine(`History: ${F.date(m.from, { year: true })} to ${F.date(m.to, { year: true })}. The risk figures above already weight recent weeks more, so they rise when the market gets rougher.`));
}

function positionsCard(ctx, c, risk) {
  const { pf, rules } = c;
  const maxW = Math.max(...pf.positions.map(p => p.w), 1e-9);
  const maxR = Math.max(...risk.rc, 1e-9);
  const rows = pf.positions.map((p, i) => {
    const heavy = risk.rc[i] > 0.12 && risk.rc[i] > p.w * 1.5;
    return h('tr', null,
      h('td', null, h('div', { class: 'scr-id' }, h('a', { class: 'sym', ...linkProps('/i/' + p.id) }, p.sym), h('div', { class: 'nm', title: p.name }, p.name))),
      h('td', { class: 'r' }, h('div', { class: 'dk-cell' }, bar(p.w, maxW, p.w * 100 > rules.limits.max_position_pct ? 'bad' : 'acc'), h('b', null, pc(p.w * 100)))),
      h('td', { class: 'r' }, h('div', { class: 'dk-cell' }, bar(risk.rc[i], maxR, heavy ? 'warn' : 'acc'), h('b', null, pc(risk.rc[i] * 100)), heavy ? chip('risk-heavy', 'warn', { title: 'Its share of the risk is well above its share of the money' }) : null)),
      h('td', { class: 'r hide-s' }, F.num(p.s.b[0], 2)),
      h('td', { class: 'r hide-s' }, pc(risk.vols[i] * Math.sqrt(ctx.model.td), 0)));
  });
  return h('section', { class: 'stack' }, sectionTitle('Holdings: money against risk', null, 'A share that carries more of the risk than of the money is a volatile one. Weight is its share of the portfolio’s value, including cash.'),
    card({ flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, TH('Share'), TH('Share of money', 'r'), TH('Share of risk', 'r', 'How much of the portfolio’s total variance this holding accounts for, including how it moves with the others'), TH('Beta', 'r hide-s', 'Move for each 1% move of the KSE-100'), TH('Volatility', 'r hide-s', 'Per year, from the risk model'))),
      h('tbody', null, ...rows))) }));
}

function pairsBlock(risk) {
  const top = risk.pairs.filter(p => p.rho >= 0.5).slice(0, 5);
  if (!top.length) return noteLine(risk.pairs.length ? 'No two holdings move closely together. That is good for diversification.' : 'Add a second holding to see how they move together.');
  return h('div', { class: 'stack tight' }, ...top.map(p => h('div', { class: 'dk-pair' }, h('span', null, h('b', { class: 'sym' }, p.a), ' and ', h('b', { class: 'sym' }, p.b)), h('span', { class: 'row' }, bar(p.rho, 1, p.rho >= 0.85 ? 'warn' : 'acc'), h('b', null, F.num(p.rho, 2))))));
}
