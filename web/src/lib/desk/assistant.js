/* The Risk Desk's assistant: questions about the portfolio in plain English, answered from the same calculations the tabs show.
   It is not a language model. nlu.js works out what is being asked (the numbers, shares, periods and shocks in it); each kind of question is then answered by the
   engine, the rules, the optimizer or the attribution already in the Desk, so an answer here always agrees with the tab it comes from. A question it cannot place
   is said not to be understood. Nothing is sent anywhere. Pure functions.

   answer(question, inputs) -> { intent, title, headline, lines[], table?, notes[], follow[], link?, data }
   inputs: { model, env, lots, cash, rules?, participation?, today?, now?, fmt?, pf?, risk?, compliance?, alerts?, levels? }; whatever is not given is worked out. */
import { buildPortfolio, portfolioRisk, stressTest, replayTest, reverseStress, liquidity, sectorWeights, syntheticShare } from './engine.js';
import { resolveLimits, evaluate, simulateTrade, maxBuy, blockers, RULE_BY_ID } from './rules.js';
import { windowAttribution, sinceAttribution, brinson, PARTS } from './attribution.js';
import { optimize, planTrades, describe, assetBounds, sizePosition, suggestAdditions } from './optimize.js';
import { buildAlerts, digest, fmtRule } from './radar.js';
import { parseTrade, understand } from './nlu.js';

/* ------------------------------------------------------------------ numbers as words */
const MINUS = '−';
const grp = (v, d = 0) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d) => (v > 0 && Number(v.toFixed(d)) !== 0 ? '+' : v < 0 && Number(Math.abs(v).toFixed(d)) !== 0 ? MINUS : '');
export const FMT = {
  pkr: v => (Number.isFinite(v) ? (v < 0 && Math.round(v) !== 0 ? MINUS : '') + 'PKR ' + grp(Math.abs(Math.round(v))) : '—'),
  pc: (v, d = 1) => (Number.isFinite(v) ? (sgn(v, d) === MINUS ? MINUS : '') + grp(Math.abs(v), d) + '%' : '—'),
  spc: (v, d = 1) => (Number.isFinite(v) ? sgn(v, d) + grp(Math.abs(v), d) + '%' : '—'),
  num: (v, d = 1) => (Number.isFinite(v) ? (sgn(v, d) === MINUS ? MINUS : '') + grp(Math.abs(v), d) : '—'),
  pts: (v, d = 1) => (Number.isFinite(v) ? sgn(v, d) + grp(Math.abs(v), d) : '—'),
  int: v => (Number.isFinite(v) ? grp(Math.round(v)) : '—'),
};
const winName = (R, k) => (k === 'ytd' ? 'year to date' : (R.windows.labels && R.windows.labels[k]) || k);
const pxText = v => grp(v, Number.isInteger(v) ? 0 : 2);
const spkr = (f, v) => (Number.isFinite(v) && Math.round(v) > 0 ? '+' : '') + f.pkr(v);
const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const list = a => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
const lower1 = s => s.charAt(0).toLowerCase() + s.slice(1);

const HORIZON = { 1: 'a day', 5: 'a week', 21: 'a month', 63: 'a quarter' };
const horizonText = (h, td) => HORIZON[h] || (h === td ? 'a year' : `${h} trading days`);
const BIND = { risk: 'the loss you accept if the stop is hit', cash: 'your cash', size: 'the size cap', blocked: 'the share being on your excluded list', price: 'a missing price', limit: 'a limit' };
const bindText = id => BIND[id] || (RULE_BY_ID[id] ? `your limit on “${RULE_BY_ID[id].label.toLowerCase()}”` : String(id));

/* ------------------------------------------------------------------ the answer */
const out = (intent, title, headline, o = {}) => ({ intent, title, headline, lines: o.lines || [], table: o.table || null, notes: o.notes || [], follow: o.follow || [], link: o.link || null, tone: o.tone || null, data: o.data || {} });
const table = (head, rows, align) => ({ head, rows, align: align || head.map((_, i) => (i ? 'r' : 'l')) });

export const EXAMPLES = ['How risky is my portfolio?', 'What if the market falls 20%?', 'Why did my portfolio change this month?', 'Am I within my limits?', 'How can I reduce my risk?', 'Any alerts today?', 'Which holding adds the most risk?', 'How much can I lose in a month?'];
const CANON = {
  summary: 'How is my portfolio doing?', value: 'What is my portfolio worth?', cash: 'How much cash do I have?', holdings: 'What do I own?', top: 'What is my biggest position?', sector: 'How is my money split across sectors?',
  risk: 'How risky is my portfolio?', var: 'How much can I lose in a month?', beta: 'What is my beta?', riskcontrib: 'Which holding adds the most risk?', diversify: 'Am I diversified?',
  stress: 'What if the market falls 20%?', reverse: 'What would it take to lose 10%?', replays: 'How would my portfolio do in the worst past periods?', limits: 'Am I within my limits?',
  perf: 'Why did my portfolio change this month?', bestworst: 'What is my best and worst performer?', radar: 'Any alerts today?', liquidity: 'How long would it take to sell everything?',
  reduce: 'How can I reduce my risk?', market: 'How is the market doing?', help: 'What can you do?',
};

function prepare(inp) {
  const model = inp.model;
  const f = { ...FMT, ...(inp.fmt || {}) };
  const lots = inp.lots || []; const cash = Number.isFinite(inp.cash) ? inp.cash : 0;
  const env = inp.env || {};
  const pf = inp.pf || buildPortfolio(lots, cash, model, env);
  const rules = inp.rules || resolveLimits(model.R.defaults.rules, null);
  const participation = inp.participation || (model.R.defaults.liquidity && model.R.defaults.liquidity.participation_pct) || 20;
  const now = inp.now || new Date().toISOString();
  const X = { model, R: model.R, env, f, lots, cash, pf, rules, participation, now, today: inp.today || now.slice(0, 10), alerts: inp.alerts || null };
  let risk = inp.risk || null; let comp = inp.compliance || null;
  X.risk = () => risk || (risk = portfolioRisk(model, pf, { horizon: 1 }));
  X.compliance = () => comp || (comp = evaluate({ model, pf, rules, participation, risk: X.risk() }));
  X.alertList = () => X.alerts || (X.alerts = buildAlerts({ model, pf, risk: X.risk(), compliance: X.compliance(), levels: inp.levels || [], now, priceOf: env.priceOf || (() => null) }));
  X.pos = sym => pf.positions.find(p => p.sym === sym) || null;
  X.share = sym => { const p = X.pos(sym); if (p) return p.s; return model.bySym.get(sym) || (env.rowOf && env.rowOf(sym) ? syntheticShare(env.rowOf(sym), model) : null); };
  X.price = sym => { const p = X.pos(sym); if (p) return p.px; const s = X.share(sym); if (!s) return null; const live = env.priceOf ? env.priceOf(s.id) : null; return Number.isFinite(live) && live > 0 ? live : s.px; };
  X.costPct = (model.R.defaults.costs && model.R.defaults.costs.round_trip_pct) || 0.6;
  return X;
}

const noHoldings = () => out('empty', 'No holdings yet', 'There are no shares in the Desk yet.', { lines: ['Add your holdings on the Holdings tab, by typing them or pasting a list from your broker, then ask again.'], link: { tab: 'holdings', label: 'Open Holdings' }, follow: ['What can you do?'] });
const needs = fn => (e, X, u) => (X.pf.positions.length ? fn(e, X, u) : noHoldings());
const ruleVal = (r, v) => { if (!Number.isFinite(v) || (v >= 1e8 && r.unit === ' days')) return '—'; if (r.id === 'min_positions') return String(Math.round(v)); if (r.unit === ' days' && v < 0.1) return 'under a day'; if (r.id === 'max_beta') return v.toFixed(2); return fmtRule(v, r.unit); };

/* ------------------------------------------------------------------ the portfolio */
const cashOnly = (X) => out('value', 'What your portfolio is worth', `You have ${X.f.pkr(X.cash)} in cash and no shares.`, { follow: ['What can you do?'] });

function value(e, X) {
  const { pf, f, model } = X; const P = pf.positions;
  if (!P.length) return cashOnly(X);
  const lines = [];
  const costed = P.filter(p => p.pl != null);
  if (costed.length) {
    const pl = costed.reduce((a, p) => a + p.pl, 0); const cost = costed.reduce((a, p) => a + p.costValue, 0);
    lines.push(`Against what you paid (${f.pkr(cost)}${costed.length < P.length ? ` for the ${costed.length} shares you gave a cost for` : ''}), the shares are ${pl >= 0 ? 'up' : 'down'} ${f.pkr(Math.abs(pl))} (${f.spc(cost > 0 ? pl / cost * 100 : 0)}).`);
  } else lines.push('Add what you paid on the Holdings tab to see your gain or loss against cost.');
  for (const [key, text] of [['1d', 'Today'], ['1m', 'Over the last month']]) {
    const a = model.R.windows.keys.includes(key) ? windowAttribution({ model, lots: X.lots, cash: X.cash, key, env: X.env }) : null;
    if (a) lines.push(Math.abs(a.ret) < 0.05 ? `${text} your holdings were about flat (${spkr(f, a.gain)}).` : `${text} your holdings ${a.gain >= 0 ? 'gained' : 'lost'} ${f.pc(Math.abs(a.ret))} (${f.pkr(Math.abs(a.gain))}).`);
  }
  return out('value', 'What your portfolio is worth', `Your portfolio is worth ${f.pkr(pf.nav)}: ${f.pkr(pf.invested)} in ${plural(P.length, 'share')} and ${f.pkr(pf.cash)} in cash.`, {
    lines, data: { nav: pf.nav, invested: pf.invested, cash: pf.cash, n: P.length }, follow: ['Why did my portfolio change this month?', 'How risky is my portfolio?', 'What do I own?'], link: { tab: 'holdings', label: 'Open Holdings' },
    notes: ['Values use the latest price the Desk has: live when the market is open, otherwise the last close.'] });
}

function cash(e, X) {
  const { pf, f, rules } = X; const lim = rules.limits; const off = rules.off;
  const lines = [];
  if (pf.nav > 0) {
    const min = off.min_cash_pct ? null : lim.min_cash_pct; const max = off.max_cash_pct ? null : lim.max_cash_pct;
    const w = pf.cashW * 100;
    if (min != null) lines.push(`You keep at least ${f.pc(min)} in cash as a rule${w < min ? `, and you are below it` : `; you are ${f.pc(w - min)} above it`}.`);
    if (max != null) lines.push(`You allow yourself at most ${f.pc(max)} in cash${w > max ? ', and you are over it: money is sitting idle' : ''}.`);
    if (min != null && pf.cash > min / 100 * pf.nav) lines.push(`You could put ${f.pkr(pf.cash - min / 100 * pf.nav)} to work before cash falls to your ${f.pc(min)} minimum.`);
  }
  return out('cash', 'Cash', pf.nav > 0 ? `You hold ${f.pkr(pf.cash)} in cash, ${f.pc(pf.cashW * 100)} of the portfolio.` : 'There is no cash or share recorded yet.',
    { lines, data: { cash: pf.cash, weight: pf.cashW }, follow: ['Am I within my limits?', 'How many shares of the largest holding can I add?', 'How risky is my portfolio?'], link: { tab: 'limits', label: 'Open Limits' } });
}

const holdings = needs((e, X) => {
  const { pf, f } = X; const P = pf.positions;
  const rows = P.slice(0, 14).map(p => [p.sym, f.int(p.qty), grp(p.px, p.px < 100 ? 2 : 1), f.pkr(p.value), f.pc(p.w * 100), p.plPct == null ? '—' : f.spc(p.plPct)]);
  return out('holdings', 'What you own', `You hold ${plural(P.length, 'share')} worth ${f.pkr(pf.invested)}, plus ${f.pkr(pf.cash)} in cash.`, {
    table: table(['Share', 'Quantity', 'Price', 'Value', 'Weight', 'Since cost'], rows), lines: P.length > 14 ? [`…and ${P.length - 14} smaller holdings.`] : [],
    data: { n: P.length, syms: P.map(p => p.sym) }, follow: ['What is my biggest position?', 'How is my money split across sectors?', 'Which holding adds the most risk?'], link: { tab: 'holdings', label: 'Open Holdings' } });
});

const position = (e, X) => {
  const { f, model } = X; const sym = e.syms[0]; const p = X.pos(sym); const s = X.share(sym);
  if (!s) return unknown(e, X);
  const R = model.R; const rk = p ? X.risk() : null;
  const lines = [];
  const ret = Array.isArray(s.ret) ? s.ret : [];
  const moves = ['1d', '1w', '1m', '3m', 'ytd', '1y'].map(k => { const i = R.windows.keys.indexOf(k); return i >= 0 && Number.isFinite(ret[i]) ? `${winName(R, k)} ${f.spc(ret[i])}` : null; }).filter(Boolean);
  const vol = Math.sqrt(Math.max(0, (rk ? rk.vols[X.pf.positions.indexOf(p)] : 0)) ** 2) * Math.sqrt(model.td);
  if (p) {
    lines.push(`It is in ${s.sec}; the price is ${grp(p.px, 2)}.`);
    if (p.pl != null) lines.push(`You paid ${grp(p.cost, 2)} on average: ${Math.abs(p.pl) < 0.5 ? 'unchanged' : `${p.pl >= 0 ? 'up' : 'down'} ${f.pkr(Math.abs(p.pl))} (${f.spc(p.plPct)})`}.`);
    const i = X.pf.positions.indexOf(p);
    lines.push(`It is ${f.pc(rk.rc[i] * 100, 0)} of the portfolio's risk against ${f.pc(p.w * 100, 0)} of its value; on its own it swings about ${f.pc(vol, 0)} a year, with a beta of ${f.num(Number.isFinite(s.b[0]) ? s.b[0] : 1, 2)}.`);
    const lim = X.rules.off.max_position_pct ? null : X.rules.limits.max_position_pct;
    if (lim != null) lines.push(`Your limit on one position is ${f.pc(lim)}; ${sym} is ${p.w * 100 > lim + 1e-9 ? 'over it' : p.w * 100 >= lim * 0.9 ? 'close to it' : 'inside it'}.`);
    const row = liquidity(X.pf, X.participation).rows.find(r => r.sym === sym);
    if (row) lines.push(Number.isFinite(row.days) ? `At ${X.participation}% of its daily trading you could sell it in ${row.days < 0.1 ? 'under a day' : `${f.num(row.days, row.days < 10 ? 1 : 0)} days`}.` : 'It has not been trading, so it cannot be sold at that pace.');
  } else {
    lines.push(`You do not hold ${sym}. It is in ${s.sec}, trades about ${f.pkr(s.adv)} a day, and swings about ${f.pc(Math.sqrt(model.td) * Math.sqrt(s.iv * s.iv + 1), 0)} a year.`);
  }
  if (moves.length) lines.push(`Recent moves: ${moves.join(', ')}.`);
  const sig = s.sig || {};
  if (Number.isFinite(sig.dd)) lines.push(`${sig.lo === 1 ? 'It is at its 52-week low' : sig.hi === 1 ? 'It is at its 52-week high' : `It is ${f.pc(Math.abs(sig.dd), 0)} below its 52-week high`}.`);
  const al = X.alertList().filter(a => a.sym === sym);
  for (const a of al.slice(0, 2)) lines.push(`Alert: ${a.title}.`);
  return out('position', `${sym}${s.name ? ' · ' + s.name : ''}`, p ? `You hold ${f.int(p.qty)} ${sym}, worth ${f.pkr(p.value)}: ${f.pc(p.w * 100)} of the portfolio.` : `${sym} is not in your portfolio.`, {
    lines, data: { sym, held: !!p, weight: p ? p.w : 0, value: p ? p.value : 0 }, follow: [`Can I buy 500 ${sym}?`, p ? `What if ${sym} falls 30%?` : `How many ${sym} can I buy?`, p ? `What if I sell half of my ${sym}?` : 'What do I own?'], link: p ? { tab: 'holdings', label: 'Open Holdings' } : null });
};

const top = needs((e, X) => {
  const { pf, f } = X; const rk = X.risk(); const P = pf.positions;
  const t3 = P.slice(0, 3); const w3 = t3.reduce((a, p) => a + p.w, 0);
  const lim = X.rules.off.max_position_pct ? null : X.rules.limits.max_position_pct;
  const i = P.indexOf(t3[0]);
  return out('top', 'Your biggest positions', `Your biggest position is ${t3[0].sym}: ${f.pc(t3[0].w * 100)} of the portfolio (${f.pkr(t3[0].value)})${lim != null ? `, ${t3[0].w * 100 > lim + 1e-9 ? `over your ${f.pc(lim)} limit` : `inside your ${f.pc(lim)} limit`}` : ''}.`, {
    lines: [`The top ${t3.length} together are ${f.pc(w3 * 100)}.`, `${t3[0].sym} also brings ${f.pc(rk.rc[i] * 100, 0)} of the portfolio's risk.`],
    table: table(['Share', 'Value', 'Weight', 'Share of risk'], t3.map(p => [p.sym, f.pkr(p.value), f.pc(p.w * 100), f.pc(rk.rc[P.indexOf(p)] * 100, 0)])),
    data: { sym: t3[0].sym, weight: t3[0].w, top3: w3 }, follow: ['Am I within my limits?', 'Am I diversified?', 'How is my money split across sectors?'], link: { tab: 'limits', label: 'Open Limits' } });
});

const sector = needs((e, X) => {
  const { pf, f, model } = X; const R = model.R;
  const sw = sectorWeights(pf); const lim = X.rules.off.max_sector_pct ? null : X.rules.limits.max_sector_pct;
  const bw = R.bench && R.bench.w ? R.bench.w : {}; const tot = Object.values(bw).reduce((a, v) => a + v, 0);
  const wb = s => (tot > 0 && bw[s] ? bw[s] / tot * 100 : 0);
  const rowsAll = sw.map(s => [s.sec, f.pc(s.w * 100), f.pc(wb(s.sec)), f.spc(s.w * 100 - wb(s.sec), 1)]);
  const lines = []; let headline;
  if (e.secs.length) {
    const parts = e.secs.map(s => { const w = sw.find(x => x.sec === s); const mine = pf.positions.filter(p => p.sec === s); return { sec: s, w: w ? w.w : 0, mine }; });
    const total = parts.reduce((a, x) => a + x.w, 0);
    headline = total > 0 ? `You have ${f.pc(total * 100)} of the portfolio in ${list(e.secs)}.` : `You hold nothing in ${list(e.secs)}.`;
    for (const x of parts.filter(y => y.w > 0)) lines.push(`${x.sec}: ${x.mine.map(p => `${p.sym} ${f.pc(p.w * 100)}`).join(', ')}. The market proxy holds ${f.pc(wb(x.sec))} there.`);
    if (!parts.some(x => x.w > 0)) lines.push(`The market proxy holds ${f.pc(e.secs.reduce((a, s) => a + wb(s), 0))} in ${list(e.secs)}.`);
  } else {
    headline = `Your largest sector is ${sw[0].sec} at ${f.pc(sw[0].w * 100)}${lim != null ? ` (limit ${f.pc(lim)}${sw[0].w * 100 > lim + 1e-9 ? ', over it' : ''})` : ''}; you hold ${plural(sw.length, 'sector')}.`;
    lines.push(`Compared with the market proxy, you are most overweight in ${(() => { const d = sw.map(s => ({ s: s.sec, d: s.w * 100 - wb(s.sec) })).sort((a, b) => b.d - a.d)[0]; return `${d.s} (${f.pts(d.d)} points)`; })()}.`);
  }
  return out('sector', 'Sectors', headline, { lines, table: table(['Sector', 'You', 'Market proxy', 'Difference'], rowsAll.slice(0, 10)), data: { sectors: sw.map(s => ({ sec: s.sec, w: s.w })) },
    notes: ['The market proxy is every share in the risk model weighted by free-float value, with none above 5%. It stands in for the KSE-100, whose official weights are not published in the data.'],
    follow: ['Am I diversified?', 'Am I within my limits?', 'How can I reduce my risk?'], link: { tab: 'limits', label: 'Open Limits' } });
});

/* ------------------------------------------------------------------ risk */
const risk = needs((e, X) => {
  const { pf, f, model } = X; const rk = X.risk(); const P = pf.positions; const R = model.R;
  const order = P.map((p, i) => ({ p, rc: rk.rc[i] })).sort((a, b) => b.rc - a.rc);
  const sp = rk.split;
  const mv = R.market.vol_year; const rel = Number.isFinite(mv) && mv > 0 ? rk.vol / mv : null;
  const band = rel == null ? '' : rel < 0.8 ? ', calmer than the market' : rel > 1.2 ? ', more volatile than the market' : ', about as volatile as the market';
  const ev = X.compliance().results.find(r => r.id === 'max_vol_pct');
  const lines = [
    `On 1 day in 20 you would lose at least ${f.pc(rk.var95)} (${f.pkr(rk.var95 / 100 * pf.nav)}); over a month, about ${f.pc(rk.var95 * Math.sqrt(21))} (${f.pkr(rk.var95 * Math.sqrt(21) / 100 * pf.nav)}).`,
    `Where it comes from: the market ${f.pc(sp.market * 100, 0)}, the rupee ${f.pc(sp.fx * 100, 0)}, sector moves ${f.pc(sp.sector * 100, 0)}, the companies themselves ${f.pc(sp.own * 100, 0)}.`,
    `Biggest contributors: ${order.slice(0, 3).map(o => `${o.p.sym} (${f.pc(o.rc * 100, 0)} of the risk for ${f.pc(o.p.w * 100, 0)} of the money)`).join(', ')}.`,
  ];
  if (ev && ev.status !== 'off') lines.push(ev.status === 'breach' ? `That is over your ${f.pc(ev.limit)} volatility limit.` : `Your volatility limit is ${f.pc(ev.limit)}; you are ${ev.status === 'warn' ? 'close to it' : 'inside it'}.`);
  return out('risk', 'How risky is your portfolio', `Volatility is ${f.pc(rk.vol)} a year${band}, with a beta of ${f.num(rk.beta, 2)}.`, {
    lines, table: table(['Share', 'Weight', 'Share of risk'], order.slice(0, 5).map(o => [o.p.sym, f.pc(o.p.w * 100), f.pc(o.rc * 100, 0)])),
    data: { vol: rk.vol, var95: rk.var95, es95: rk.es95, beta: rk.beta, split: sp, effN: rk.effN }, tone: ev && ev.status === 'breach' ? 'bad' : null,
    notes: ['Estimated from how the shares moved over the last two years, with recent days counting more. It is a measure of normal swings, not a ceiling: a rare day can be worse.'],
    follow: ['How much can I lose in a month?', 'Which holding adds the most risk?', 'What if the market falls 20%?', 'How can I reduce my risk?'], link: { tab: 'overview', label: 'Open the Overview' } });
});

const varQ = needs((e, X) => {
  const { pf, f, model } = X; const rk = X.risk(); const td = model.td;
  const h = e.horizon || 21;
  const hs = [...new Set([1, 5, 21, 63, h])].sort((a, b) => a - b);
  const row = d => ({ d, v: rk.var95 * Math.sqrt(d), es: rk.es95 * Math.sqrt(d) });
  const r = row(h);
  const lines = [`When it goes badly (the worst 1 in 20), the average loss over ${horizonText(h, td)} is about ${f.pc(r.es)} (${f.pkr(r.es / 100 * pf.nav)}).`];
  if (rk.hist) lines.push(`Replaying the last two years of market and sector moves on today's mix, 1 day in 20 lost at least ${f.pc(rk.hist.var95)} and the worst day lost ${f.pc(rk.hist.worst)}.`);
  lines.push('Losses scale with the square root of time, so a month is about 4.6 times a day.');
  return out('var', 'How much you could lose', `Over ${horizonText(h, td)}, there is roughly a 1 in 20 chance of losing ${f.pc(r.v)} (${f.pkr(r.v / 100 * pf.nav)}) or more.`, {
    lines, table: table(['Period', '1 in 20 loss', 'In rupees', 'Average of the worst'], hs.map(d => { const x = row(d); return [horizonText(d, td), f.pc(x.v), f.pkr(x.v / 100 * pf.nav), f.pc(x.es)]; })),
    data: { horizon: h, var95: r.v, es95: r.es, pkr: r.v / 100 * pf.nav }, notes: ['Value at risk is not a worst case. It says how bad an ordinary bad period is, from the last two years of price behaviour.'],
    follow: ['What if the market falls 20%?', 'What would it take to lose 10%?', 'How can I reduce my risk?'], link: { tab: 'stress', label: 'Open Stress tests' } });
});

const beta = needs((e, X) => {
  const { pf, f } = X; const rk = X.risk(); const lim = X.rules.off.max_beta ? null : X.rules.limits.max_beta;
  const items = pf.positions.map(p => ({ p, b: Number.isFinite(p.s.b[0]) ? p.s.b[0] : 1 })).sort((a, b) => b.p.w * b.b - a.p.w * a.b).slice(0, 3);
  return out('beta', 'Beta to the market', `Your beta is ${f.num(rk.beta, 2)}: when the KSE-100 moves 1%, your portfolio typically moves about ${f.num(rk.beta, 2)}%.`, {
    lines: [`If the market rose 10%, expect roughly ${f.spc(rk.beta * 10)}; if it fell 10%, roughly ${f.spc(-rk.beta * 10)}.`, `Highest contributors to beta: ${items.map(x => `${x.p.sym} (beta ${f.num(x.b, 2)}, ${f.pc(x.p.w * 100, 0)} of the portfolio)`).join(', ')}.`, lim != null ? `Your beta limit is ${f.num(lim, 2)}${rk.beta > lim ? ', and you are over it' : ''}.` : ''].filter(Boolean),
    data: { beta: rk.beta }, follow: ['What if the market falls 20%?', 'How can I reduce my risk?', 'How risky is my portfolio?'], link: { tab: 'overview', label: 'Open the Overview' } });
});

const riskcontrib = needs((e, X) => {
  const { pf, f } = X; const rk = X.risk(); const P = pf.positions;
  const rows = P.map((p, i) => ({ p, rc: rk.rc[i], ratio: p.w > 0 ? rk.rc[i] / p.w : 0 })).sort((a, b) => b.rc - a.rc);
  const t = rows[0];
  return out('riskcontrib', 'Where the risk comes from', `${t.p.sym} is ${f.pc(t.p.w * 100, 0)} of your money but ${f.pc(t.rc * 100, 0)} of your risk.`, {
    lines: [`The top three account for ${f.pc(rows.slice(0, 3).reduce((a, r) => a + r.rc, 0) * 100, 0)} of the risk.`, ...rows.filter(r => r.ratio >= 1.5 && r.p.w >= 0.03).slice(0, 2).map(r => `${r.p.sym} adds ${f.num(r.ratio, 1)} times as much risk as its weight suggests.`)],
    table: table(['Share', 'Weight', 'Share of risk', 'Risk per rupee'], rows.slice(0, 8).map(r => [r.p.sym, f.pc(r.p.w * 100), f.pc(r.rc * 100, 0), `${f.num(r.ratio, 1)}×`])),
    data: { top: t.p.sym, share: t.rc, rows: rows.map(r => ({ sym: r.p.sym, w: r.p.w, rc: r.rc })) }, notes: ['A share’s share of risk counts how it moves with the rest of the portfolio, not just on its own.'],
    follow: ['How can I reduce my risk?', 'Am I diversified?', 'What is my biggest position?'], link: { tab: 'overview', label: 'Open the Overview' } });
});

const diversify = needs((e, X) => {
  const { pf, f } = X; const rk = X.risk(); const n = pf.positions.length;
  const sw = sectorWeights(pf); const pairs = rk.pairs.slice(0, 3);
  const verdict = rk.effN == null ? '' : rk.effN < n * 0.5 ? 'That is concentrated: a few holdings decide the result.' : rk.effN < n * 0.75 ? 'That is moderately concentrated.' : 'That is well spread.';
  const lines = [verdict, `Your biggest sector is ${sw[0].sec} (${f.pc(sw[0].w * 100, 0)}); ${f.pc(rk.systematic * 100, 0)} of your risk comes from market, rupee and sector moves that no amount of share-picking removes.`];
  if (pairs.length) lines.push(`Most alike: ${pairs.map(p => `${p.a} and ${p.b} (correlation ${f.num(p.rho, 2)})`).join('; ')}.`);
  if (Number.isFinite(rk.divRatio)) lines.push(`Diversification ratio ${f.num(rk.divRatio, 2)}: the holdings' own volatilities, averaged, are ${f.num(rk.divRatio, 2)} times the portfolio's.`);
  return out('diversify', 'Diversification', `Your ${plural(n, 'holding')} behave like about ${f.num(rk.effN, 1)} equal, independent ones.`, {
    lines: lines.filter(Boolean), data: { effN: rk.effN, n, pairs: pairs.map(p => [p.a, p.b, p.rho]) }, follow: ['How can I reduce my risk?', 'Which holding adds the most risk?', 'How is my money split across sectors?'], link: { tab: 'optimize', label: 'Open the Optimizer' } });
});

/* ------------------------------------------------------------------ stress */
const rangeOf = R => R.scen.ranges || { mkt: [-50, 30], fx: [-10, 50], rate: [-6, 8] };
const ratePts = (v, f) => (Number.isInteger(v) ? String(Math.abs(v)) : f.num(Math.abs(v), 1));
const scenText = (sc, f, bare) => [sc.mkt != null ? `the KSE-100 ${sc.mkt < 0 ? 'falls' : 'rises'} ${f.pc(Math.abs(sc.mkt), 0)}` : null, sc.fx != null ? `USD/PKR ${sc.fx >= 0 ? 'rises' : 'falls'} ${f.pc(Math.abs(sc.fx), 0)}${sc.fx >= 0 && !bare ? ' (a weaker rupee)' : ''}` : null, sc.rate ? `the policy rate ${sc.rate > 0 ? 'rises' : 'falls'} ${ratePts(sc.rate, f)} points` : null].filter(Boolean);

const stressSet = (X) => {
  const { pf, f, model } = X; const R = model.R;
  const rows = R.scen.presets.map(p => ({ p, r: stressTest(model, pf, { mkt: p.mkt, fx: p.fx, rate: p.rate || 0 }, { horizon: 21 }) }));
  const worst = rows.reduce((a, r) => (r.r.pct < a.r.pct ? r : a), rows[0]);
  return out('stress', 'Stress tests', `The standard scenarios would move your portfolio between ${f.spc(worst.r.pct)} (${worst.p.label}) and ${f.spc(Math.max(...rows.map(r => r.r.pct)))}.`, {
    table: table(['Scenario', 'What happens', 'Your portfolio', 'In rupees'], rows.map(({ p, r }) => [p.label, p.desc, f.spc(r.pct), f.pkr(r.pnl)]), ['l', 'l', 'r', 'r']),
    data: { scenarios: rows.map(({ p, r }) => ({ id: p.id, pct: r.pct, pnl: r.pnl })) }, notes: ['Scenarios are estimates from today’s measured links between each share and the market, the rupee and its sector. They are not forecasts, and the policy-rate effect is an assumption.'],
    follow: ['What if the market falls 20%?', 'What if the rupee falls 15%?', 'What if interest rates rise 3 points?', 'What would it take to lose 10%?'], link: { tab: 'stress', label: 'Open Stress tests' } });
};

const shareShock = (e, X) => {
  const { f } = X; const { sym, pct } = e.shock; const p = X.pos(sym);
  if (!p) return out('stress', `If ${sym} moves`, `You do not hold ${sym}, so a move in it would not change your portfolio.`, { follow: [`Can I buy 500 ${sym}?`, 'What if the market falls 20%?'] });
  const pnl = p.value * pct / 100; const port = p.w * pct;
  return out('stress', `If ${sym} moves ${f.spc(pct, 0)}`, `If ${sym} ${pct < 0 ? 'fell' : 'rose'} ${f.pc(Math.abs(pct), 0)}, your portfolio would ${port < 0 ? 'lose' : 'gain'} ${f.pc(Math.abs(port))} (${f.pkr(Math.abs(pnl))}).`, {
    lines: [`${sym} is ${f.pc(p.w * 100)} of the portfolio. This leaves the other holdings unchanged; in practice they would not be.`], data: { sym, pct, pnl, portfolioPct: port }, follow: ['What if the market falls 20%?', `Can I sell half of my ${sym}?`, 'How risky is my portfolio?'], link: { tab: 'stress', label: 'Open Stress tests' } });
};

const stress = needs((e, X) => {
  if (e.shock) return shareShock(e, X);
  const { pf, f, model } = X; const R = model.R;
  if (!e.scen) return stressSet(X);
  let sc = e.scen; let label = null; const notes = []; const lines = [];
  if (sc.preset) { const p = R.scen.presets.find(x => x.id === sc.preset); if (!p) return stressSet(X); sc = { mkt: p.mkt, fx: p.fx, rate: p.rate || 0, assumed: [] }; label = p.label; }
  const rng = rangeOf(R);
  const lim = (v, r, name) => { if (v == null) return null; const c = Math.min(r[1], Math.max(r[0], v)); if (c !== v) notes.push(`${name} was limited to ${c}, the range the Desk allows.`); return c; };
  const scen = { mkt: lim(sc.mkt, rng.mkt, 'The market move'), fx: lim(sc.fx, rng.fx, 'The USD/PKR move'), rate: sc.rate == null ? 0 : lim(sc.rate, rng.rate, 'The rate move') };
  const res = stressTest(model, pf, { mkt: scen.mkt, fx: scen.fx, rate: scen.rate || 0 }, { horizon: 21 });
  const multi = [scen.mkt != null, scen.fx != null, !!scen.rate].filter(Boolean).length > 1;
  const lead = label && multi ? `In the ${label.toLowerCase()} scenario (${list(scenText(scen, f, true))})` : `If ${list(scenText(scen, f))}`;
  const down = res.pct < 0;
  const worstRows = res.rows.slice().sort((a, b) => a.pnl - b.pnl);
  const movers = (down ? worstRows.filter(r => r.pnl < 0) : worstRows.slice().reverse().filter(r => r.pnl > 0)).slice(0, 3);
  if (movers.length) lines.push(`${down ? 'Hardest hit' : 'Biggest gainers'}: ${movers.map(r => `${r.sym} ${f.spc(r.move, 0)} (${spkr(f, r.pnl)})`).join(', ')}.`);
  if (res.bySector.length > 1) lines.push(`By sector: ${(down ? res.bySector : res.bySector.slice().reverse()).slice(0, 2).map(s => `${s.sec} ${f.pkr(s.pnl)}`).join(', ')}.`);
  lines.push(`On top of this, each company's own news adds roughly ±${f.num(res.band, 1)}% over a month (one standard deviation).`);
  const w21 = R.market.worst && R.market.worst['21d'];
  if (scen.mkt != null && w21 != null && scen.mkt < w21 * 1.05) lines.push(`That is bigger than the worst month in ${f.num(R.market.years, 1)} years of KSE-100 data (${f.spc(w21)}), so read it as a rough order of magnitude.`);
  if (sc.assumed && sc.assumed.length) lines.push(`You did not give a size for ${list(sc.assumed.map(a => ({ mkt: 'the market', fx: 'the rupee', rate: 'the rate' })[a]))}, so I used ${list(sc.assumed.map(a => ({ mkt: '−10%', fx: '+10% on USD/PKR', rate: '+3 points' })[a]))}. Say a number to change it.`);
  if (scen.rate) notes.push('The policy-rate effect is an assumption (shares with higher price-to-earnings lose more, banks gain), not something measured from history.');
  if (scen.mkt != null && scen.fx == null) notes.push('Only the market is shocked: the rupee is left to move the way it typically does when the market moves.');
  notes.push('Estimates from past relationships, not forecasts; the bigger the shock, the less reliable the answer.');
  return out('stress', label ? `Scenario: ${label}` : 'Your scenario', `${lead}, your portfolio would ${down ? 'lose' : 'gain'} about ${f.pc(Math.abs(res.pct))} (${f.pkr(Math.abs(res.pnl))}), leaving ${f.pkr(res.after)}.`, {
    lines, notes, tone: down ? 'down' : 'up', table: table(['Share', 'Weight', 'Move', 'Change (PKR)'], worstRows.slice(0, 6).map(r => [r.sym, f.pc(r.w * 100), f.spc(r.move, 1), f.pkr(r.pnl)])),
    data: { scenario: scen, pct: res.pct, pnl: res.pnl, after: res.after, band: res.band }, follow: ['What would it take to lose 10%?', 'How would my portfolio do in the worst past periods?', 'Am I within my limits?', 'How can I reduce my risk?'], link: { tab: 'stress', label: 'Open Stress tests' } });
});

const reverse = needs((e, X) => {
  const { pf, f, model } = X; const R = model.R;
  const loss = Math.min(90, Math.max(1, e.loss || 10));
  const rv = reverseStress(model, pf, loss);
  const parts = [];
  if (rv.market != null) parts.push(`the KSE-100 falls ${f.pc(Math.abs(rv.market), 1)}${rv.marketVsWorst != null ? ` (${f.num(rv.marketVsWorst, 1)} times the worst month on record, ${f.spc(R.market.worst['21d'])})` : ''}`);
  if (rv.fx != null) parts.push(`USD/PKR rises ${f.pc(Math.abs(rv.fx), 0)}${rv.fxVsWorst != null ? ` (${f.num(rv.fxVsWorst, 1)} times the sharpest rupee fall on record)` : ''}`);
  if (rv.rate != null) parts.push(`the policy rate rises ${ratePts(rv.rate, f)} points${Math.abs(rv.rate) > rangeOf(R).rate[1] ? ' (more than the Desk’s scenarios allow)' : ''}`);
  return out('reverse', `What it takes to lose ${f.pc(loss, 0)}`, parts.length ? `To lose ${f.pc(loss, 0)} of the portfolio, on its own: ${parts.join(', or ')}.` : `No single driver of the three would lose you ${f.pc(loss, 0)}: this portfolio does not fall with the market, a weaker rupee or higher rates on the model's assumptions.`, {
    data: { loss, market: rv.market, fx: rv.fx, rate: rv.rate }, notes: ['Each is one driver moving alone. In a real crisis they move together, so the true threshold is lower.'],
    follow: ['What if the market falls 20%?', 'How would my portfolio do in the worst past periods?', 'How much can I lose in a month?'], link: { tab: 'stress', label: 'Open Stress tests' } });
});

const replays = needs((e, X) => {
  const { pf, f, model } = X; const reps = model.R.scen.replays || [];
  if (!reps.length) return out('replays', 'Past periods', 'There are no past periods in the data yet.', { follow: ['What if the market falls 20%?'] });
  const rows = reps.map(rp => ({ rp, r: replayTest(model, pf, rp) })).sort((a, b) => a.r.pct - b.r.pct);
  const w = rows[0];
  return out('replays', 'The worst past periods', `The worst of the past periods (${w.rp.label.toLowerCase()}, ${w.rp.from} to ${w.rp.to}) would have cost today's portfolio ${f.pc(Math.abs(w.r.pct))} (${f.pkr(Math.abs(w.r.pnl))}).`, {
    table: table(['Period', 'Dates', 'KSE-100', 'Your portfolio'], rows.slice(0, 6).map(({ rp, r }) => [rp.label, `${rp.from} to ${rp.to}`, f.spc(rp.mkt), f.spc(r.pct)]), ['l', 'l', 'r', 'r']),
    data: { worst: { label: w.rp.label, pct: w.r.pct }, rows: rows.map(x => ({ id: x.rp.id, pct: x.r.pct })) }, notes: ['A replay applies the period’s market, rupee and sector moves to today’s holdings. Each company’s own news in that period is not included.'],
    follow: ['What if the market falls 20%?', 'What would it take to lose 10%?', 'How can I reduce my risk?'], link: { tab: 'stress', label: 'Open Stress tests' } });
});

/* ------------------------------------------------------------------ limits and trades */
const STATUS = { ok: 'Within', warn: 'Close', breach: 'Over', off: 'Off' };
const limits = needs((e, X) => {
  const { f } = X; const ev = X.compliance(); const sm = ev.summary; const t = e.t;
  const focus = [[/position/, 'max_position_pct'], [/sector/, 'max_sector_pct'], [/cash/, /(?:at least|minimum|min|keep|must)/.test(t) ? 'min_cash_pct' : 'max_cash_pct'], [/volatil/, 'max_vol_pct'], [/beta/, 'max_beta'], [/\bvar\b|value at risk/, 'max_var_pct'], [/liquid|sell/, 'max_days_to_sell']].find(([re]) => re.test(t));
  const one = focus ? ev.results.find(r => r.id === focus[1]) : null;
  const lines = [];
  for (const r of ev.results.filter(x => x.status === 'breach').slice(0, 4)) lines.push(`${r.label}: ${ruleVal(r, r.value)} against a limit of ${ruleVal(r, r.limit)}${r.items && r.items.length ? ` (${r.items.slice(0, 3).map(i => i.label).join(', ')}${r.items.length > 3 ? ` and ${r.items.length - 3} more` : ''})` : ''}.`);
  for (const r of ev.results.filter(x => x.status === 'warn').slice(0, 3)) lines.push(`Close: ${r.label.toLowerCase()} is ${ruleVal(r, r.value)} against ${ruleVal(r, r.limit)}.`);
  let headline = sm.breach ? `${plural(sm.breach, 'limit is', 'limits are')} broken${sm.warn ? ` and ${sm.warn} close to the line` : ''}.` : sm.warn ? `You are inside all your limits, with ${sm.warn} close to the line.` : 'You are inside all your limits.';
  if (!one && /\b(?:what|which|list|show|see)\b/.test(t)) headline = `You have ${sm.breach + sm.warn + sm.ok} limits switched on: ${sm.breach} broken, ${sm.warn} close to the line, ${sm.ok} fine.`;
  if (one && !one.disabled) headline = `${one.label}: your limit is ${ruleVal(one, one.limit)}; you are at ${ruleVal(one, one.value)}${one.at ? ` (${one.at})` : ''}, ${one.status === 'breach' ? 'over it' : one.status === 'warn' ? 'close to it' : 'inside it'}.`;
  return out('limits', 'Your limits', headline, {
    lines, tone: sm.breach ? 'bad' : sm.warn ? 'warn' : 'up', data: { breach: sm.breach, warn: sm.warn, ok: sm.ok, ids: ev.results.filter(r => r.status === 'breach').map(r => r.id), rule: one ? { id: one.id, value: one.value, limit: one.limit, status: one.status } : null },
    table: table(['Rule', 'Now', 'Limit', 'Status'], ev.results.filter(r => !r.disabled).map(r => [r.label, ruleVal(r, r.value), r.id === 'blocked' ? 'none' : ruleVal(r, r.limit), STATUS[r.status] || r.status])),
    notes: ['The limits start from sensible defaults and are yours to change on the Limits tab.'], follow: ['Can I buy 500 shares of my largest holding?', 'How can I reduce my risk?', 'What is my biggest position?'], link: { tab: 'limits', label: 'Open Limits' } });
});

const priceFor = (X, sym, explicit) => (explicit > 0 ? explicit : X.price(sym));
const clean = (X, e) => { const sym = e.syms[0]; return { sym, share: X.share(sym), p: X.pos(sym) }; };

const trade = (e, X) => {
  const { f, model, env, rules, participation } = X; const { sym, share, p } = clean(X, e); const tr = e.trade;
  if (!share) return unknown(e, X);
  const px = priceFor(X, sym, tr.price);
  if (!(px > 0)) return out('trade', `${sym}`, `I do not have a price for ${sym}. Add one, like “at 120”.`, { follow: [`Can I buy 500 ${sym} at 120?`] });
  let qty = tr.qty; const lines = [];
  if (tr.side === 'sell') {
    if (!p) return out('trade', `Selling ${sym}`, `You do not hold ${sym}, so there is nothing to sell.`, { follow: ['What do I own?'] });
    if (tr.all) qty = p.qty; else if (tr.half) qty = Math.floor(p.qty / 2); else if (tr.frac) qty = Math.floor(p.qty * tr.frac);
    if (qty > p.qty) { lines.push(`You hold ${f.int(p.qty)} ${sym}, so I used that.`); qty = p.qty; }
  } else if (!qty && tr.amount) qty = Math.floor(tr.amount / px);
  if (!(qty > 0)) return tr.side === 'buy' ? maxbuy(e, X) : out('trade', `Selling ${sym}`, `How many ${sym} do you want to sell? You hold ${f.int(p.qty)}. Try “sell 500 ${sym}” or “sell half of my ${sym}”.`, { follow: [`What if I sell half of my ${sym}?`] });
  const sim = simulateTrade({ model, lots: X.lots, cash: X.cash, rules, trade: { sym, side: tr.side, qty, price: px, date: X.today }, env, participation });
  const value = qty * px; const cost = value * X.costPct / 200;
  const bl = blockers(sim); const ok = bl.length === 0;
  const byRule = new Map();
  for (const r of sim.newBreaches) byRule.set(r.id, { r, kind: 'new', items: [] });
  for (const r of sim.worse) if (!byRule.has(r.id)) byRule.set(r.id, { r, kind: 'worse', items: [] });
  for (const o of sim.over) { if (!byRule.has(o.id)) byRule.set(o.id, { r: sim.after.ev.results.find(x => x.id === o.id), kind: 'over', items: [] }); byRule.get(o.id).items.push(o.item); }
  if (/\bshould\b/.test(e.t)) lines.push('I cannot tell you whether you should; this is what it would do to your risk and limits.');
  for (const { r, kind, items } of byRule.values()) {
    if (!r) continue;
    const what = kind === 'new' ? 'It would newly break' : kind === 'worse' ? 'It would make worse' : 'It would push over';
    lines.push(`${what} “${r.label.toLowerCase()}”: ${ruleVal(r, r.value)} against a limit of ${ruleVal(r, r.limit)}${items.length ? ` (${[...new Set(items)].join(', ')})` : ''}.`);
  }
  if (sim.fixed.length) lines.push(`It would fix: ${sim.fixed.map(r => r.label.toLowerCase()).join(', ')}.`);
  if (tr.side === 'buy' && sim.cashAfter < 0) lines.push(`It needs ${f.pkr(-sim.cashAfter)} more than the cash you have; you would have to sell something or add funds.`);
  const b = sim.before; const a = sim.after;
  const maxw = pf => (pf.positions.length ? Math.max(...pf.positions.map(x => x.w)) * 100 : 0);
  const rows = [['Volatility (a year)', f.pc(b.risk.vol), f.pc(a.risk.vol)], ['1-day loss, 1 in 20', f.pc(b.risk.var95), f.pc(a.risk.var95)], ['Beta', f.num(b.risk.beta, 2), f.num(a.risk.beta, 2)], ['Largest position', f.pc(maxw(b.pf)), f.pc(maxw(a.pf))], ['Cash', f.pc(b.pf.cashW * 100), f.pc(a.pf.cashW * 100)], ['Holdings', String(b.pf.positions.length), String(a.pf.positions.length)]];
  return out('trade', `${tr.side === 'buy' ? 'Buying' : 'Selling'} ${sym}`, `${tr.side === 'buy' ? 'Buying' : 'Selling'} ${f.int(qty)} ${sym} at ${pxText(px)} (${f.pkr(value)}) ${ok ? 'stays inside all your limits' : `would break ${plural(byRule.size, 'limit')}`}.`, {
    lines, tone: ok ? 'up' : 'bad', table: table(['', 'Before', 'After'], rows),
    data: { ok, side: tr.side, sym, qty, price: px, value, newBreaches: sim.newBreaches.map(r => r.id), worse: sim.worse.map(r => r.id), over: sim.over.map(o => ({ id: o.id, item: o.item })), fixed: sim.fixed.map(r => r.id), cashAfter: sim.cashAfter, volBefore: b.risk.vol, volAfter: a.risk.vol },
    notes: [`Dealing costs of about ${f.pkr(cost)} (${f.num(X.costPct / 2, 2)}% each way) are not in the limit check. Nothing is placed or saved: record real trades on the Holdings tab.`],
    follow: [`How many ${sym} can I buy?`, 'Am I within my limits?', 'How can I reduce my risk?'], link: { tab: 'limits', label: 'Open the trade check' } });
};

const maxbuy = (e, X) => {
  const { f, model, env, rules, participation } = X; const { sym, share } = clean(X, e);
  if (!share) return unknown(e, X);
  const tr = e.trade || parseTrade(e.t, sym);
  const px = priceFor(X, sym, tr.price);
  if (!(px > 0)) return out('maxbuy', sym, `I do not have a price for ${sym}.`, {});
  const args = { model, lots: X.lots, cash: X.cash, rules, sym, price: px, env, participation };
  const cap = maxBuy({ ...args, useCash: true }); const free = maxBuy({ ...args, useCash: false });
  const lines = [];
  if (cap.qty > 0 && cap.binding === 'cash' && free.qty > cap.qty) lines.push(`Your cash is the limit. If you sold something to raise cash, your limits alone would allow up to ${f.int(free.qty)} (${f.pkr(free.qty * px)}).`);
  else if (cap.qty > 0) lines.push(`One more share than that would break ${bindText(cap.binding)}.`);
  return out('maxbuy', `How much ${sym} you can buy`, cap.qty > 0 ? `You could buy up to ${f.int(cap.qty)} ${sym} (${f.pkr(cap.qty * px)}) at ${pxText(px)} before ${bindText(cap.binding)} stops you.` : `You cannot buy any ${sym} right now without ${cap.binding === 'cash' ? 'more cash' : `breaking ${bindText(cap.binding)}`}.`, {
    lines, data: { sym, qty: cap.qty, binding: cap.binding, qtyByLimits: free.qty, price: px }, follow: [`Can I buy ${Math.max(1, Math.min(cap.qty, 500))} ${sym}?`, 'Am I within my limits?', `What if ${sym} falls 30%?`], link: { tab: 'limits', label: 'Open the trade check' } });
};

const size = (e, X) => {
  const { f, model, env, rules, participation } = X; const { sym, share } = clean(X, e);
  if (!share) return unknown(e, X);
  const tr = e.trade || parseTrade(e.t, sym);
  const entry = priceFor(X, sym, tr.price);
  const stop = e.stop.stop != null ? e.stop.stop : e.stop.stopPct != null && entry ? entry * (1 - e.stop.stopPct / 100) : null;
  const riskPct = e.stop.riskPct != null ? e.stop.riskPct : 0.5;
  const r = sizePosition({ model, lots: X.lots, cash: X.cash, rules, env, participation, sym, entry, stop, riskPct });
  if (!r.ok) return out('size', `Sizing ${sym}`, r.reason === 'price' ? `I need a price for ${sym} to size it.` : `${sym} is not in the risk model, so I cannot size it without a stop. Add one, like “stop at 95”.`, {});
  const lines = [];
  if (r.qty > 0) lines.push(`If it falls ${f.pc(r.distPct)} ${r.basis === 'stop' ? 'to your stop' : '(a typical bad week for it, two standard deviations)'}, you would lose ${f.pkr(r.atRisk)}, ${f.pc(r.atRiskPct, 2)} of the portfolio.`);
  lines.push(r.qty > 0 ? `The size is set by ${bindText(r.binding)}${r.binding !== 'risk' ? `; your risk budget alone would allow ${f.int(r.riskQty)}` : ''}.` : `${bindText(r.binding).replace(/^./, c => c.toUpperCase())} is what stops it${r.riskQty > 0 ? `; your risk budget alone would allow ${f.int(r.riskQty)}` : ''}.`);
  if (e.stop.riskPct == null) lines.push(`I assumed you are willing to lose ${f.pc(riskPct)} of the portfolio on the trade. Say “risking 1%” to change it.`);
  if (r.basis === 'week') lines.push('You gave no stop, so I used a typical bad week for the share as the distance. Add a stop price for a sharper answer.');
  return out('size', `Sizing ${sym}`, r.qty > 0 ? `Buy about ${f.int(r.qty)} ${sym} (${f.pkr(r.value)}, ${f.pc(r.weight * 100)} of the portfolio) at ${pxText(entry)}.` : `The limits leave no room to add ${sym} right now.`, {
    lines, data: { sym, qty: r.qty, riskQty: r.riskQty, capQty: r.capQty, binding: r.binding, atRiskPct: r.atRiskPct, basis: r.basis }, follow: [`Can I buy ${Math.max(1, r.qty)} ${sym}?`, `How many ${sym} can I buy?`, 'Am I within my limits?'], link: { tab: 'optimize', label: 'Open position sizing' } });
};

/* ------------------------------------------------------------------ performance */
const WIN = { '1d': 'today', '1w': 'over the last week', '1m': 'over the last month', '3m': 'over the last three months', '6m': 'over the last six months', ytd: 'so far this year', '1y': 'over the last year' };
const perf = needs((e, X) => {
  const { f, model } = X; const R = model.R;
  let key = e.win;
  if (!key) key = /\b(?:today|yesterday|just now)\b/.test(e.t) ? '1d' : '1m';
  if (key === 'since') {
    const s = sinceAttribution({ model, lots: X.lots, cash: X.cash, env: X.env });
    if (!s || !(s.cost > 0)) return out('perf', 'Since you bought', 'I need what you paid for your shares to say how you have done since buying. Add it on the Holdings tab.', { link: { tab: 'holdings', label: 'Open Holdings' }, follow: ['Why did my portfolio change this month?'] });
    const pt = s.parts;
    return out('perf', 'Since you bought', `Since you bought, your holdings are ${s.gain >= 0 ? 'up' : 'down'} ${f.pc(Math.abs(s.ret))} (${f.pkr(Math.abs(s.gain))}) on the ${f.pkr(s.cost)} you paid.`, {
      lines: [`Of that, the market ${spkr(f, pt.mkt)}, the rupee ${spkr(f, pt.fx)}, sector moves ${spkr(f, pt.sec)}, and the shares themselves ${spkr(f, pt.own)}${s.unsplit ? `; ${spkr(f, s.unsplit)} on lots with no date, or bought before the history starts, cannot be split` : ''}.`,
        ...(() => { const big = s.rows.filter(r => r.gain != null).slice(0, 3); return big.length ? [`Biggest in rupees: ${big.map(r => `${r.sym} ${spkr(f, r.gain)} (${f.spc(r.pct)})`).join(', ')}.`] : []; })()],
      tone: s.gain >= 0 ? 'up' : 'down', data: { key, gain: s.gain, ret: s.ret, cost: s.cost, parts: pt }, notes: ['Price changes only (no dividends), from the purchase dates and prices you recorded.'],
      follow: ['Why did my portfolio change this month?', 'What is my best and worst performer?', 'How risky is my portfolio?'], link: { tab: 'attribution', label: 'Open Attribution' } });
  }
  const a = windowAttribution({ model, lots: X.lots, cash: X.cash, key, env: X.env });
  if (!a) return out('perf', 'Performance', 'There is not enough price history to work that out.', {});
  const bs = brinson(a, R); const pts = a.points; const label = (R.windows.labels && R.windows.labels[key]) || key;
  const flat = Math.abs(a.ret) < 0.05; const shown = r => Math.abs(r.contrib) >= 0.05;
  const helpers = a.rows.filter(r => r.contrib > 0 && shown(r)).slice(0, 2); const drags = a.rows.filter(r => r.contrib < 0 && shown(r)).sort((x, y) => x.contrib - y.contrib).slice(0, 2);
  const lines = [`In points of the portfolio: ${PARTS.map(p => `${lower1(p.label)} ${f.pts(pts[p.id])}`).join(', ')}.`];
  if (helpers.length) lines.push(`Helped most: ${helpers.map(r => `${r.sym} (${f.pts(r.contrib)} points)`).join(', ')}.`);
  if (drags.length) lines.push(`Hurt most: ${drags.map(r => `${r.sym} (${f.pts(r.contrib)} points)`).join(', ')}.`);
  if (bs) lines.push(`The market proxy returned ${f.spc(bs.bench)}, so you ${bs.active >= 0 ? 'beat' : 'trailed'} it by ${f.num(Math.abs(bs.active))} points: sector weights ${f.pts(bs.alloc)}, share picking ${f.pts(bs.pick)}, the two together ${f.pts(bs.both)}.`);
  const asked = /\b(?:down|fall\w*|fell|drop\w*|lost|losing|loss|red|negative|declin\w*)\b/.test(e.t) ? -1 : /\b(?:up|rise|rose|rising|gain\w*|green|positive)\b/.test(e.t) ? 1 : 0;
  if (asked && !flat && asked * Math.sign(a.gain) < 0) lines.unshift(`It actually ${a.gain >= 0 ? 'rose' : 'fell'}, not ${a.gain >= 0 ? 'fell' : 'rose'}.`);
  if (a.missing.length) lines.push(`No price history for ${list(a.missing)}, so ${a.missing.length === 1 ? 'it is' : 'they are'} counted as unchanged.`);
  const when = cap1(WIN[key] || `over ${label}`);
  const vsMkt = bs && /\b(?:beat\w*|outperform\w*|underperform\w*|trail\w*|lag\w*|versus|vs|compared?|benchmark)\b/.test(e.t) && /\b(?:market|kse|index|benchmark)\b/.test(e.t);
  const move = flat ? `were about flat (${spkr(f, a.gain)})` : `${a.gain >= 0 ? 'gained' : 'lost'} ${f.pc(Math.abs(a.ret))} (${f.pkr(Math.abs(a.gain))})`;
  const head = vsMkt ? `${when}, you ${bs.active >= 0 ? 'beat' : 'trailed'} the market proxy by ${f.num(Math.abs(bs.active))} points (${f.spc(a.ret)} against ${f.spc(bs.bench)}).` : `${when} (${a.start} to ${a.end}) your holdings ${move}.`;
  return out('perf', `Performance ${WIN[key] || label}`, head, {
    lines, tone: a.gain >= 0 ? 'up' : 'down', table: table(['Share', 'Weight at start', 'Return', 'Points'], a.rows.slice(0, 6).map(r => [r.sym, f.pc(r.startW * 100), r.ret == null ? '—' : f.spc(r.ret), f.pts(r.contrib, 2)])),
    data: { key, ret: a.ret, gain: a.gain, points: { ...pts }, active: bs ? bs.active : null }, notes: ['Based on the shares you hold today and their price changes (no dividends); shares you already sold are not included, and cash earns nothing here. The four parts add up exactly to the total.', ...(bs ? ['The market proxy is built from the shares in the risk model (weighted by free float, none above 5%), not the official KSE-100 weights.'] : [])],
    follow: ['What is my best and worst performer?', key === '1d' ? 'Why did my portfolio change this month?' : 'Why did my portfolio change this year?', 'How have I done since I bought?', 'How risky is my portfolio?'], link: { tab: 'attribution', label: 'Open Attribution' } });
});

const bestworst = needs((e, X) => {
  const { f, model } = X; const key = e.win && e.win !== 'since' ? e.win : '1m';
  const a = windowAttribution({ model, lots: X.lots, cash: X.cash, key, env: X.env });
  if (!a || !a.rows.length) return out('bestworst', 'Best and worst', 'There is not enough price history to rank your holdings.', {});
  const byC = a.rows.slice().sort((x, y) => y.contrib - x.contrib);
  const best = byC[0]; const worst = byC[byC.length - 1];
  const lines = [];
  const costed = X.pf.positions.filter(p => p.plPct != null).sort((x, y) => y.plPct - x.plPct);
  if (costed.length > 1) lines.push(`Against what you paid: best ${costed[0].sym} (${f.spc(costed[0].plPct)}), worst ${costed[costed.length - 1].sym} (${f.spc(costed[costed.length - 1].plPct)}).`);
  const when = WIN[key] || 'over the period';
  const one = r => `${r.sym} (${r.ret == null ? '—' : f.spc(r.ret)}, ${f.pts(r.contrib, 2)} points)`;
  const ranked = byC.filter(r => r.ret != null);
  const allUp = ranked.length > 0 && ranked.every(r => r.ret >= 0); const allDown = ranked.length > 0 && ranked.every(r => r.ret < 0);
  const wantWorst = /\b(?:worst|losers?|losing|lost|laggards?|weakest|biggest loss\w*|dragging|drag)\b/.test(e.t); const wantBest = /\b(?:best|winners?|gaining|gainers?|strongest|leaders?)\b/.test(e.t);
  let head;
  if (wantWorst && !wantBest) head = allUp ? `None of your holdings fell ${when}; the weakest was ${one(worst)}.` : `Your worst performer ${when} was ${one(worst)}.`;
  else if (wantBest && !wantWorst) head = allDown ? `None of your holdings rose ${when}; the best was ${one(best)}.` : `Your best performer ${when} was ${one(best)}.`;
  else head = allUp ? `None of your holdings fell ${when}: the strongest was ${one(best)} and the weakest ${one(worst)}.` : allDown ? `None of your holdings rose ${when}: the best was ${one(best)} and the worst ${one(worst)}.` : `${cap1(when)}, your best was ${one(best)} and your worst ${one(worst)}.`;
  const top = byC.slice(0, 3); const bottom = byC.slice(-3).filter(r => !top.includes(r));
  return out('bestworst', 'Best and worst', head, {
    lines, table: table(['Share', 'Return', 'Points of portfolio'], [...top, ...bottom].map(r => [r.sym, r.ret == null ? '—' : f.spc(r.ret), f.pts(r.contrib, 2)])),
    data: { key, best: best.sym, worst: worst.sym }, follow: ['Why did my portfolio change this month?', 'How have I done since I bought?', 'Any alerts today?'], link: { tab: 'attribution', label: 'Open Attribution' } });
});

/* ------------------------------------------------------------------ the radar */
const radar = needs((e, X) => {
  const { f } = X; let al = X.alertList(); const t = e.t; const kinds = [];
  if (/\b(?:earnings?|results?|dividends?|bonus|right|board|announce\w*|ex[- ]?(?:date|dividend)|book|clos\w+)\b/.test(t)) kinds.push('event');
  if (/\bvolume\b/.test(t)) kinds.push('volume');
  if (/\b(?:price level|target|stop)\b/.test(t)) kinds.push('price');
  if (/\b(?:52|high|low|extreme)\b/.test(t)) kinds.push('extreme');
  if (e.syms.length) al = al.filter(a => e.syms.includes(a.sym));
  if (kinds.length) al = al.filter(a => kinds.includes(a.kind));
  const dg = digest(al);
  const what = kinds.includes('event') ? 'company events for your holdings' : e.syms.length ? `alerts on ${list(e.syms)}` : 'alerts';
  const headline = al.length ? `${plural(al.length, 'item')} deserve${al.length === 1 ? 's' : ''} a look: ${dg.alert} to act on, ${dg.watch} to watch, ${dg.info} for information.` : `No ${what} right now.`;
  return out('radar', 'Risk Radar', headline, {
    lines: al.slice(0, 6).map(a => `${a.title}${a.detail ? `. ${a.detail}` : ''}`), tone: dg.alert ? 'bad' : dg.watch ? 'warn' : 'up', data: { total: al.length, ...dg, titles: al.map(a => a.title) },
    notes: al.length > 6 ? [`${al.length - 6} more on the Risk Radar tab.`] : [], follow: ['Am I within my limits?', 'How risky is my portfolio?', 'Any earnings coming up?'], link: { tab: 'radar', label: 'Open Risk Radar' } });
});

const liquidityQ = needs((e, X) => {
  const { pf, f } = X; const lq = liquidity(pf, X.participation);
  const slow = lq.rows.slice().sort((a, b) => b.days - a.days);
  const b = d => (lq.buckets.find(x => x.d === d) || { pct: 0 }).pct;
  const worst = slow[0];
  return out('liquidity', 'Getting out', Number.isFinite(lq.worst) ? `Selling everything, taking no more than ${X.participation}% of each share's daily trading, would take ${lq.worst < 0.1 ? 'under a day' : lq.worst <= 1 ? 'about a day' : `about ${f.num(lq.worst, lq.worst < 10 ? 1 : 0)} days`}; the slowest is ${worst.sym}.` : `${worst.sym} has not been trading, so it cannot be sold at that pace.`, {
    lines: [`Within 1 day you could sell ${f.pc(b(1), 0)} of the value; within 3 days ${f.pc(b(3), 0)}; within 5 days ${f.pc(b(5), 0)}; within 10 days ${f.pc(b(10), 0)}.`, `A round trip costs about ${f.num(X.costPct, 1)}% of what you trade, so selling everything would cost roughly ${f.pkr(pf.invested * X.costPct / 200)}.`],
    table: table(['Share', 'Value', 'Sellable per day', 'Days'], slow.slice(0, 5).map(r => [r.sym, f.pkr(r.value), f.pkr(r.perDay), Number.isFinite(r.days) ? (r.days < 0.1 ? '<0.1' : f.num(r.days, r.days < 10 ? 1 : 0)) : 'no trading'])),
    data: { worst: lq.worst, slowest: worst.sym, buckets: lq.buckets }, follow: ['Am I within my limits?', 'How risky is my portfolio?', 'How can I reduce my risk?'], link: { tab: 'stress', label: 'Open Stress tests' } });
});

/* ------------------------------------------------------------------ reducing risk */
const FAIL = { caps: m => `with only these shares your position limit leaves room to invest at most ${(m * 100).toFixed(0)}% of the portfolio`, floors: () => 'the shares you keep leave no room', 'sector floors': () => 'the sector limit cannot be met' };
/* The practical ways to lower the risk, each worked out by the engine, then what the full optimizer would do. */
const reduce = needs((e, X) => {
  const { pf, f, model, rules, participation, env } = X; const P = pf.positions; const nav = pf.nav;
  const rk = X.risk(); const lim = rules.limits; const off = rules.off;
  const levers = [];
  const volAfter = tr => simulateTrade({ model, lots: X.lots, cash: X.cash, rules, trade: { ...tr, date: X.today }, env, participation }).after.risk.vol;
  let best = null;
  for (const { p, rc } of P.map((p, i) => ({ p, rc: rk.rc[i] })).sort((a, b) => b.rc - a.rc).slice(0, 4)) {
    const qty = Math.floor(p.qty / 3); if (qty < 1) continue;
    const v = volAfter({ sym: p.sym, side: 'sell', qty, price: p.px });
    if (!best || v < best.v) best = { p, qty, v, rc };
  }
  if (best) levers.push({ key: 'trim', label: `Sell a third of ${best.p.sym}`, text: `sell a third of ${best.p.sym} (${f.int(best.qty)} shares, ${f.pkr(best.qty * best.p.px)})`, why: `${best.p.sym} adds ${f.pc(best.rc * 100, 0)} of the risk for ${f.pc(best.p.w * 100, 0)} of the money`, vol: best.v });
  const sg = suggestAdditions(model, pf, { rules, env, slice: 0.05, count: 3 });
  if (sg.length) levers.push({ key: 'add', label: `Move 5% into ${sg[0].sym}`, text: `move 5% of the portfolio into ${sg[0].sym}`, why: `${sg[0].sym} (${sg[0].sec}) moves least with what you hold`, vol: sg[0].vol });
  const invW = pf.invested / nav;
  if (invW > 0.15) { const d = Math.min(0.1, invW - 0.05); levers.push({ key: 'cash', label: `Raise cash by ${f.num(d * 100, 0)} points`, text: `raise cash by ${f.num(d * 100, 0)} points of the portfolio (to ${f.pc((pf.cashW + d) * 100)})`, why: 'cash does not swing in price', vol: rk.vol * (1 - d / invW) }); }
  levers.sort((a, b) => a.vol - b.vol);

  const ev = X.compliance(); const fixes = [];
  const pos = ev.results.find(r => r.id === 'max_position_pct' && r.status === 'breach');
  if (pos) for (const it of pos.items.slice(0, 3)) { const p = X.pos(it.label); if (!p) continue; const q = Math.ceil((p.w - lim.max_position_pct / 100) * nav / p.px); fixes.push(`${p.sym} is ${f.pc(p.w * 100)} against your ${f.pc(lim.max_position_pct, 0)} limit on one position: selling about ${f.int(q)} shares (${f.pkr(q * p.px)}) brings it back`); }
  const sec = ev.results.find(r => r.id === 'max_sector_pct' && r.status === 'breach');
  if (sec) for (const it of sec.items.slice(0, 2)) fixes.push(`${it.label} is ${f.pc(it.value)} against your ${f.pc(lim.max_sector_pct, 0)} sector limit: trimming it by about ${f.pkr((it.value / 100 - lim.max_sector_pct / 100) * nav)} brings it back`);
  for (const r of ev.results.filter(x => x.status === 'breach' && !['max_position_pct', 'max_sector_pct'].includes(x.id))) fixes.push(`${r.label} is ${ruleVal(r, r.value)} against a limit of ${ruleVal(r, r.limit)}`);

  // the complete answer: the lowest-risk mix, on what is held and with diversifiers added
  const cashPct = Math.round(Math.min(Math.max(pf.cashW * 100, off.min_cash_pct ? 0 : lim.min_cash_pct), off.max_cash_pct ? 100 : lim.max_cash_pct) * 10) / 10;
  const budget = 1 - cashPct / 100; const sectorCap = off.max_sector_pct ? null : lim.max_sector_pct / 100; const c = { rules, participation };
  const asset = u => { const b = assetBounds(c, u, nav); return { sym: u.sym, s: u.s, px: u.px, sec: u.sec, lo: b.lo, hi: b.hi }; };
  const held = P.map(p => asset({ sym: p.sym, s: p.s, px: p.px, sec: p.sec, w: p.w }));
  const run = assets => {
    const res = optimize({ model, assets, method: 'minvar', budget, sectorCap });
    if (!res.ok) return { res };
    const plan = planTrades({ model, lots: X.lots, cash: X.cash, assets, w: res.w, env, costPct: X.costPct, participation, sectorCap, date: X.today });
    return { res, plan, after: describe(model, plan.after) };
  };
  const A = run(held);
  const extra = sg.length ? suggestAdditions(model, pf, { rules, env, slice: 0.05, count: 5 }).map(x => { const s = model.bySym.get(x.sym); return asset({ sym: x.sym, s, px: (env.priceOf && env.priceOf(s.id)) || s.px, sec: s.sec, w: 0 }); }) : [];
  const B = extra.length ? run([...held, ...extra]) : null;
  const opt = [];
  if (A.plan) opt.push(`${f.pc(A.after.vol)} using only what you hold (${f.pc(A.plan.turnover * 100, 0)} of the portfolio traded)`); else opt.push(`not possible within your limits with only what you hold (${(FAIL[A.res.reason] || (() => 'the limits cannot all be met'))(A.res.max)})`);
  if (B && B.plan) opt.push(`${f.pc(B.after.vol)} with diversifying shares added (${f.pc(B.plan.turnover * 100, 0)} traded)`);

  const lines = levers.map(l => `${lower1(l.text).replace(/^./, c0 => c0.toUpperCase())}: volatility ${f.pc(rk.vol)} to ${f.pc(l.vol)} (${l.why}).`);
  if (fixes.length) lines.push(`Also, ${plural(ev.summary.breach, 'limit is', 'limits are')} broken. ${fixes.slice(0, 3).map(x => x.charAt(0).toUpperCase() + x.slice(1)).join('. ')}${fixes.length > 3 ? `. ${fixes.length - 3} more on the Limits tab` : ''}.`);
  lines.push(`For the complete answer the Optimizer works out the lowest-risk mix and every trade: ${opt.join('; ')}.`);
  const rows = [...levers.map(l => [l.label, f.pc(l.vol), f.pts(l.vol - rk.vol)]), ...(A.plan ? [['Lowest-risk mix of what you hold', f.pc(A.after.vol), f.pts(A.after.vol - rk.vol)]] : []), ...(B && B.plan ? [['Lowest-risk mix with diversifiers', f.pc(B.after.vol), f.pts(B.after.vol - rk.vol)]] : [])];
  const first = levers[0];
  return out('reduce', 'Reducing your risk', first ? `Your volatility is ${f.pc(rk.vol)} a year. The biggest single step is to ${first.text}, which would take it to ${f.pc(first.vol)}.` : `Your volatility is ${f.pc(rk.vol)} a year.`, {
    lines, tone: 'up', table: table(['What you could do', 'Volatility after', 'Change'], rows),
    data: { vol: rk.vol, levers: levers.map(l => ({ key: l.key, vol: l.vol })), fixes: fixes.length, holdOnly: A.plan ? A.after.vol : null, withNew: B && B.plan ? B.after.vol : null, turnoverHold: A.plan ? A.plan.turnover : null, turnoverNew: B && B.plan ? B.plan.turnover : null },
    notes: ['A starting point, not a recommendation: the risk model looks backward and cannot see news. Dealing costs are not in these figures; the Optimizer tab includes them.'],
    follow: ['Which holding adds the most risk?', 'Am I within my limits?', 'What if the market falls 20%?'], link: { tab: 'optimize', label: 'Open the Optimizer' } });
});

/* ------------------------------------------------------------------ the market, words, and what it cannot do */
const market = (e, X) => {
  const { f, model } = X; const R = model.R; const m = R.market; const ks = R.windows.keys; const ret = m.ret || [];
  const at = k => { const i = ks.indexOf(k); return i >= 0 && Number.isFinite(ret[i]) ? ret[i] : null; };
  const moves = ['1w', '1m', '3m', 'ytd', '1y'].map(k => (at(k) != null ? `${winName(R, k)} ${f.spc(at(k))}` : null)).filter(Boolean);
  const lines = [];
  if (moves.length) lines.push(`${moves.join(', ')}.`);
  if (Number.isFinite(m.vol_now) && Number.isFinite(m.vol_year)) lines.push(`Recent volatility is ${f.pc(m.vol_now)} a year, ${m.vol_ratio < 0.8 ? 'calmer than' : m.vol_ratio > 1.2 ? 'more turbulent than' : 'about the same as'} the last year (${f.pc(m.vol_year)}).`);
  if (Number.isFinite(m.dd_pct)) lines.push(`It is ${f.pc(Math.abs(m.dd_pct))} below its 52-week high; the worst month in ${f.num(m.years, 1)} years of data was ${f.spc(m.worst['21d'])}.`);
  if (X.pf.positions.length) lines.push(`With your beta of ${f.num(X.risk().beta, 2)}, a 1% move in the market typically moves you about ${f.num(X.risk().beta, 2)}%.`);
  return out('market', 'The market', `The KSE-100 closed at ${f.int(m.px)} on ${R.asof}${at('1d') != null ? `, ${f.spc(at('1d'))} on the day` : ''}.`, {
    lines, data: { px: m.px, asof: R.asof, ret: ret.slice() }, notes: ['The market figures are as of the last close in the data; live prices may be ahead.'], follow: ['What if the market falls 20%?', 'How risky is my portfolio?', 'What is my beta?'] });
};

const GLOSSARY = {
  var: { title: 'Value at risk', text: 'Value at risk (VaR) is a bad-day figure: the loss you would exceed on about 1 day in 20, estimated from how your shares have moved together and apart in the past. Expected shortfall is the average loss on those worst 1-in-20 days. Neither is a ceiling: a rare day can be worse.', now: X => { const r = X.risk(); return `Yours: ${X.f.pc(r.var95)} a day (${X.f.pkr(r.var95 / 100 * X.pf.nav)}), and ${X.f.pc(r.es95)} on the bad days.`; }, ask: 'How much can I lose in a month?' },
  beta: { title: 'Beta', text: 'Beta says how much a portfolio moves when the market (the KSE-100) moves 1%. A beta of 1 moves with the market, 0.5 half as much, 1.5 half as much again.', now: X => `Yours is ${X.f.num(X.risk().beta, 2)}.`, ask: 'What is my beta?' },
  vol: { title: 'Volatility', text: 'Volatility is how much the value typically swings, as a yearly percentage (a standard deviation). 20% means a typical year’s move of about a fifth either way; most years land within twice that.', now: X => `Yours is ${X.f.pc(X.risk().vol)} a year.`, ask: 'How risky is my portfolio?' },
  corr: { title: 'Correlation', text: 'Correlation runs from −1 to +1 and says how closely two shares move together. Shares that move almost as one protect you far less than two separate bets would.', now: X => { const p = X.risk().pairs[0]; return p ? `Your most alike pair is ${p.a} and ${p.b} (${X.f.num(p.rho, 2)}).` : null; }, ask: 'Am I diversified?' },
  stress: { title: 'Stress test', text: 'A stress test asks what would happen to your holdings if a shock hit: the market falling, the rupee weakening, the policy rate rising. It applies each share’s measured link to the shock. It is an estimate, not a forecast, and the bigger the shock the less reliable it is.', now: () => null, ask: 'What if the market falls 20%?' },
  reverse: { title: 'Reverse stress test', text: 'A reverse stress test starts from a loss you could not live with and asks what shock would cause it, one driver at a time.', now: () => null, ask: 'What would it take to lose 10%?' },
  attribution: { title: 'Performance attribution', text: 'Attribution explains a gain or a loss: how much came from the market, the rupee, sector moves, and from the shares themselves. Against a market proxy it splits the gap into the sector weights you chose (allocation) and the shares you picked inside each sector (selection), the Brinson method.', now: () => null, ask: 'Why did my portfolio change this month?' },
  optimizer: { title: 'The optimizer', text: 'The optimizer finds the mix of shares that best meets an aim (lowest risk, balanced risk, steadier shares more, or your own return views) inside your limits, then lists the trades and what they cost. Lowest risk is minimum variance: the mix with the least swing the model can find. Balanced risk (risk parity) makes every share add the same amount of risk.', now: () => null, ask: 'How can I reduce my risk?' },
  diversification: { title: 'Effective number of holdings', text: 'The effective number of holdings is how many equal, unrelated holdings would be as concentrated as yours. A ten-share portfolio with one huge position can behave like three.', now: X => `Yours: about ${X.f.num(X.risk().effN, 1)} for ${X.pf.positions.length} holdings.`, ask: 'Am I diversified?' },
  liquidity: { title: 'Days to sell', text: 'Days to sell is how long it would take to sell a holding if you never took more than a set share (20% by default) of a day’s trading in it, so that your own selling does not move the price.', now: X => { const l = liquidity(X.pf, X.participation); return Number.isFinite(l.worst) ? `Your slowest holding takes ${X.f.num(l.worst, 1)} days.` : null; }, ask: 'How long would it take to sell everything?' },
  drawdown: { title: 'Drawdown', text: 'A drawdown is the fall from a high to a later low. The 52-week drawdown of a share is how far below its highest price in the last year it trades.', now: () => null, ask: 'How is the market doing?' },
  exdate: { title: 'Ex-date and book closure', text: 'A share goes ex-dividend (or ex-bonus, ex-right) on the first day a new buyer no longer gets the payout. The price falls by about the payout that day, which is cash leaving the share, not a loss of value. The Desk assumes this is about two trading days before the books close, which is an assumption: check the announcement.', now: () => null, ask: 'Any dividend announcements?' },
  proxy: { title: 'The market proxy', text: 'The market proxy used in attribution is every share in the risk model weighted by free-float value, with none above 5%. It stands in for the KSE-100, whose official weights are not in the data.', now: () => null, ask: 'Did I beat the market this year?' },
  model: { title: 'The risk model', text: 'Each share is described by how it moves with three kinds of factor (the market, the USD/PKR rate, and its sector) plus its own risk. The links are estimated from about two years of daily prices, with recent days counting more, and the factors’ own swings come from the same history.', now: () => null, ask: 'How risky is my portfolio?' },
  rate: { title: 'The policy-rate effect', text: 'How a change in the State Bank’s policy rate moves each share is an assumption, not a measurement: shares with higher price-to-earnings lose more when rates rise, banks gain. The Desk labels every rate scenario that way.', now: () => null, ask: 'What if interest rates rise 3 points?' },
};

const explain = (e, X) => {
  const g = GLOSSARY[e.terms[0]];
  if (!g) return unknown(e, X);
  const lines = [];
  if (X.pf.positions.length) { const n = g.now(X); if (n) lines.push(n); }
  return out('explain', g.title, g.text, { lines, follow: [g.ask, 'What can you do?'].filter((v, i, a) => a.indexOf(v) === i) });
};

const advice = (e, X) => {
  const lines = ['The Desk measures risk. It does not forecast prices or rank shares by outlook, and nobody can promise where a price is going.'];
  if (e.syms.length) lines.push(`What I can do for ${e.syms[0]}: show what buying or selling it would do to your risk and limits (ask “Can I buy 500 ${e.syms[0]}?”), size a position for a stop, or stress it.`);
  if (X.pf.positions.length) {
    const sg = suggestAdditions(X.model, X.pf, { rules: X.rules, env: X.env, slice: 0.05, count: 4 });
    if (sg.length) lines.push(`If you are looking for shares that would lower your risk the most, the risk model points to ${sg.map(s => `${s.sym} (${s.sec})`).join(', ')}. That is about how they move against your holdings, not a view on their prospects.`);
  }
  return out('advice', 'Buying and selling', 'I cannot tell you what to buy or sell, or what will happen to a price.', {
    lines, data: { syms: e.syms }, notes: ['Acumen’s Trade Ideas and Bargains pages show research ideas with their evidence; they are research too, not advice.'],
    follow: [e.syms.length ? `Can I buy 500 ${e.syms[0]}?` : 'How can I reduce my risk?', 'How risky is my portfolio?', 'Am I within my limits?'], link: { route: '/ideas', label: 'Open Trade Ideas' } });
};

const HELP_LINES = [
  'Your holdings: what you own and what it is worth, cash, the biggest position, sectors, the best and worst performer.',
  'Risk: how risky the portfolio is, how much you could lose in a day, week or month, beta, what drives the risk, how diversified you are.',
  'Stress tests: “what if the market falls 20%”, “what if the rupee falls 15%”, “what if interest rates rise 3 points”, what it would take to lose 10%, the worst past periods.',
  'Limits: whether you are inside your position, sector, cash and risk limits, and whether a trade would break them (“can I buy 500 OGDC at 120?”, “how many PPL can I buy?”).',
  'Performance: why the portfolio rose or fell today, this week, this month, this year or since you bought it, and whether you beat the market.',
  'Alerts, liquidity and ideas for cutting risk: “any alerts?”, “how long would it take to sell?”, “how can I reduce my risk?”.',
];
const HELP_FOLLOW = EXAMPLES.slice();
const help = () => out('help', 'What you can ask', 'Ask about your own holdings in plain words. I answer from the Desk’s calculations, and I say so when I do not understand.', {
  lines: HELP_LINES, follow: HELP_FOLLOW, notes: ['This is not an AI model: it matches your question to the Desk’s calculations, so it cannot answer open-ended questions. Nothing you type leaves your browser. “Copy a summary” gives you your numbers to take to an AI assistant of your choice.'] });

const unknown = (e, X, u) => {
  const near = u && u.ranked ? u.ranked.filter(r => r.score >= 3).slice(0, 2) : [];
  const guess = near.map(r => CANON[r.id]).filter(Boolean);
  return out('unknown', 'I did not understand that', 'I did not understand that one.', {
    lines: ['I answer questions about your holdings, their risk, stress tests, your limits, trades, performance and alerts.', guess.length ? 'Did you mean one of these?' : 'Try one of these, or ask in your own words:'], follow: [...guess, ...HELP_FOLLOW].filter((v, i, a) => a.indexOf(v) === i).slice(0, 8),
    notes: ['If you name a share, use its PSX symbol (OGDC, HBL). Numbers can be written like 500, 2 lakh or 20%.'], data: { guesses: near.map(r => r.id) } });
};

const thanks = () => out('thanks', 'You are welcome', 'You are welcome. Ask me anything else about your portfolio.', { follow: EXAMPLES.slice(0, 4) });

const BUILD = { help, thanks, summary: null, value, cash, holdings, position, top, sector, risk, var: varQ, beta, riskcontrib, diversify, stress, reverse, replays, limits, trade, maxbuy, size, perf, bestworst, radar, liquidity: liquidityQ, reduce, market, explain, advice, unknown };

/* ------------------------------------------------------------------ at a glance */
BUILD.summary = needs((e, X) => {
  const { pf, f } = X; const rk = X.risk(); const sm = X.compliance().summary; const dg = digest(X.alertList());
  const P = pf.positions; const sw = sectorWeights(pf);
  const lines = [
    `Risk: volatility ${f.pc(rk.vol)} a year, beta ${f.num(rk.beta, 2)}; on 1 day in 20 you would lose at least ${f.pc(rk.var95)} (${f.pkr(rk.var95 / 100 * pf.nav)}).`,
    `Biggest position ${P[0].sym} (${f.pc(P[0].w * 100)}); biggest sector ${sw[0].sec} (${f.pc(sw[0].w * 100)}).`,
    sm.breach ? `Limits: ${plural(sm.breach, 'rule is', 'rules are')} broken${sm.warn ? ` and ${sm.warn} close` : ''}.` : sm.warn ? `Limits: all met, ${sm.warn} close to the line.` : 'Limits: all met.',
    dg.alert + dg.watch ? `Radar: ${dg.alert} to act on and ${dg.watch} to watch.` : 'Radar: nothing needs a look today.',
  ];
  const costed = P.filter(p => p.pl != null);
  if (costed.length) { const pl = costed.reduce((a, p) => a + p.pl, 0); lines.unshift(`${pl >= 0 ? 'Up' : 'Down'} ${f.pkr(Math.abs(pl))} against what you paid.`); }
  return out('summary', 'Your portfolio at a glance', `Your portfolio is worth ${f.pkr(pf.nav)}: ${f.pkr(pf.invested)} in ${plural(P.length, 'share')} and ${f.pkr(pf.cash)} in cash (${f.pc(pf.cashW * 100)}).`, {
    lines, tone: sm.breach ? 'bad' : null, data: { nav: pf.nav, n: P.length, vol: rk.vol, var95: rk.var95, beta: rk.beta, breach: sm.breach, warn: sm.warn, alerts: dg }, follow: ['How risky is my portfolio?', 'Am I within my limits?', 'What if the market falls 20%?', 'Why did my portfolio change this month?'], link: { tab: 'overview', label: 'Open the Overview' } });
});

/* ------------------------------------------------------------------ the entry point */
export function answer(question, inp) {
  const X = prepare(inp);
  const held = new Set(X.pf.positions.map(p => p.sym));
  const u = understand(question, { model: X.model, held });
  let a;
  try { a = (BUILD[u.intent] || unknown)(u.e, X, u); } catch (err) {
    a = out('error', 'I could not work that out', 'Something went wrong while calculating that.', { lines: [String((err && err.message) || err)], follow: HELP_FOLLOW.slice(0, 4) });
  }
  a.question = String(question == null ? '' : question).trim();
  if (u.alt && CANON[u.alt.id] && a.intent !== 'unknown' && a.intent !== 'empty') a.follow = [...a.follow, CANON[u.alt.id]].filter((v, i, arr) => arr.indexOf(v) === i);
  a.guess = u.intent;
  return a;
}

/* A plain-text brief of the portfolio, to paste into an AI assistant of the person's choice together with a question. */
export function summaryText(inp) {
  const X = prepare(inp); const { pf, f, model } = X; const R = model.R; const P = pf.positions;
  const L = [];
  L.push(`Portfolio summary from the Acumen Risk Desk. Prices of ${R.asof} (the last close in the data), written ${X.today}. Currency: PKR.`);
  L.push(`Value ${f.pkr(pf.nav)}: ${f.pkr(pf.invested)} in ${P.length} shares and ${f.pkr(pf.cash)} cash (${f.pc(pf.cashW * 100)}).`);
  if (!P.length) return L.join('\n');
  L.push('', 'Holdings (share, sector, quantity, average cost, price, weight, change against cost):');
  for (const p of P) L.push(`- ${p.sym} (${p.sec}): ${grp(Math.round(p.qty), 0)} shares, ${p.cost == null ? 'cost not recorded' : 'cost ' + grp(p.cost, 2)}, price ${grp(p.px, 2)}, ${f.pc(p.w * 100)} of the portfolio${p.plPct == null ? '' : `, ${f.spc(p.plPct)}`}.`);
  const rk = X.risk(); const sw = sectorWeights(pf);
  L.push('', 'Sector weights: ' + sw.map(s => `${s.sec} ${f.pc(s.w * 100)}`).join(', ') + '.');
  L.push('', `Risk (a factor model on about two years of daily prices; estimates, not forecasts): volatility ${f.pc(rk.vol)} a year; 1-day 95% value at risk ${f.pc(rk.var95)} (${f.pkr(rk.var95 / 100 * pf.nav)}); 1-month ${f.pc(rk.var95 * Math.sqrt(21))}; beta to the KSE-100 ${f.num(rk.beta, 2)}; effective number of holdings ${f.num(rk.effN, 1)}.`);
  L.push(`Share of risk: market ${f.pc(rk.split.market * 100, 0)}, rupee ${f.pc(rk.split.fx * 100, 0)}, sectors ${f.pc(rk.split.sector * 100, 0)}, the companies themselves ${f.pc(rk.split.own * 100, 0)}. Biggest contributors: ${P.map((p, i) => ({ p, rc: rk.rc[i] })).sort((a, b) => b.rc - a.rc).slice(0, 4).map(o => `${o.p.sym} ${f.pc(o.rc * 100, 0)}`).join(', ')}.`);
  const sc = R.scen.presets.filter(p => ['crash20', 'pkr10', 'rate3'].includes(p.id)).map(p => `${p.label} (${p.desc.replace(/\.$/, '')}): ${f.spc(stressTest(model, pf, { mkt: p.mkt, fx: p.fx, rate: p.rate || 0 }, { horizon: 21 }).pct)}`);
  if (sc.length) L.push('', 'Stress tests: ' + sc.join('; ') + '. The rate effect is an assumption.');
  const ev = X.compliance();
  L.push('', `Limits (set by the owner): ${ev.summary.breach} broken, ${ev.summary.warn} close. ` + ev.results.filter(r => r.status === 'breach' || r.status === 'warn').map(r => `${r.label} ${ruleVal(r, r.value)} vs ${ruleVal(r, r.limit)} (${r.status === 'breach' ? 'over' : 'close'})`).join('; ') + '.');
  const al = X.alertList().slice(0, 6);
  if (al.length) L.push('', 'Alerts: ' + al.map(a => a.title).join('; ') + '.');
  L.push('', 'Question: ');
  return L.join('\n');
}
