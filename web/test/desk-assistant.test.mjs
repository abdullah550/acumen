import test from 'node:test';
import assert from 'node:assert/strict';
import { R, model, lots, cash, inputs, MAP } from './desk-assistant-fixture.mjs';
import { CORPUS } from './desk-assistant-corpus.mjs';
import * as E from '../src/lib/desk/engine.js';
import * as U from '../src/lib/desk/rules.js';
import * as O from '../src/lib/desk/optimize.js';
import * as A from '../src/lib/desk/attribution.js';
import * as N from '../src/lib/desk/nlu.js';
import { answer, summaryText, EXAMPLES } from '../src/lib/desk/assistant.js';

const near = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const held = new Set(lots.map(l => l.sym));
const fill = q => q.replace(/\{(\w)\}/g, (_, k) => MAP[k]);
const kind = q => N.understand(q, { model, held }).intent;
const pf = E.buildPortfolio(lots, cash, model, {});
const rules = U.resolveLimits(R.defaults.rules, null);
const loose = { ...inputs, rules: U.resolveLimits(R.defaults.rules, { limits: { max_position_pct: 40, max_sector_pct: 90 } }) };
const text = a => [a.headline, ...a.lines, ...a.notes, ...(a.table ? [...a.table.head, ...a.table.rows.flat()] : [])].join('\n');

/* ------------------------------------------------------------------ reading a question */
test('every question in the corpus is placed in the kind it belongs to, and every kind of question is in the corpus', () => {
  const wrong = CORPUS.map(([want, q]) => [want, fill(q)]).filter(([want, q]) => kind(q) !== want);
  assert.deepEqual(wrong, []);
  const have = new Set(CORPUS.map(c => c[0]));
  for (const id of N.INTENTS) if (id !== 'thanks') assert.ok(have.has(id), `no question for ${id}`);
  assert.ok(CORPUS.length >= 150);
});

test('the same questions are placed the same way in lower case, in capitals, with polite words around them', () => {
  const bad = [];
  for (const [want, q0] of CORPUS) {
    if (want === 'unknown' || !q0) continue;
    const q = fill(q0);
    for (const v of [q.toLowerCase(), ...(want === 'help' ? [] : [`Please ${q.charAt(0).toLowerCase()}${q.slice(1)}`, `${q.replace(/[?.!]+$/, '')} please?`]), `  ${q}  `]) if (kind(v) !== want) bad.push([want, v, kind(v)]);
  }
  assert.deepEqual(bad, []);
});

test('thanks and greetings are placed, but a long sentence that merely ends in thanks is a real question', () => {
  for (const q of ['thanks', 'thank you', 'thanks a lot']) assert.equal(kind(q), 'thanks', q);
  assert.equal(kind('How risky is my portfolio? thanks'), 'risk');
  assert.equal(kind('thanks, now what if the market falls 20%'), 'stress');
});

test('numbers carry their units: lakh, crore, k, percent, basis points, signs', () => {
  const one = s => N.numbers(N.norm(s))[0];
  near(one('buy 2 lakh worth').v, 200000); assert.ok(one('buy 2 lakh worth').money);
  near(one('1.5 crore').v, 15000000);
  near(one('250k in OGDC').v, 250000);
  near(one('rate hike of 300 bps').v, 3); assert.ok(one('rate hike of 300 bps').bps);
  near(one('falls 20%').v, 20); assert.ok(one('falls 20%').pct);
  near(one('market -15%').v, -15);
  assert.equal(N.norm('Buy 1,250,000 of KSE-100').includes('1250000'), true);
  assert.ok(N.norm('the KSE-100 falls').includes(' kse '));
  assert.ok(N.norm('USD/PKR rises').includes(' usdpkr '));
  assert.equal(N.numbers(' hello ').length, 0);
});

test('a shock is read with its driver, size and direction; what was not said is flagged as assumed', () => {
  const sc = q => N.parseScenario(N.norm(q));
  assert.deepEqual({ ...sc('what if the market falls 20%'), assumed: undefined }, { mkt: -20, assumed: undefined, preset: null });
  assert.equal(sc('what if the KSE-100 rises 15%').mkt, 15);
  assert.equal(sc('what if the rupee falls 15%').fx, 15, 'a falling rupee is a rising USD/PKR');
  assert.equal(sc('what if the dollar falls 5%').fx, -5);
  assert.equal(sc('what if USD/PKR rises 10%').fx, 10);
  assert.equal(sc('rate hike of 300 bps').rate, 3);
  assert.equal(sc('what if interest rates fall 2 points').rate, -2);
  const both = sc('what if the market drops 10% and the rupee falls 10%');
  assert.equal(both.mkt, -10); assert.equal(both.fx, 10); assert.deepEqual(both.assumed, []);
  const bare = sc('what if the market falls');
  assert.equal(bare.mkt, -10); assert.deepEqual(bare.assumed, ['mkt']);
  assert.equal(sc('stagflation').preset, 'stag');
  assert.equal(sc('how is the market doing'), null);
  assert.equal(sc('how risky is my portfolio'), null);
});

test('a trade is read for its side, quantity, price, money and share of the position', () => {
  const tr = (q, s) => N.parseTrade(N.norm(q), s);
  assert.deepEqual(tr('Can I buy 500 AAA at 100?', 'AAA'), { side: 'buy', qty: 500, price: 100, amount: null, all: false, half: false, frac: null });
  assert.equal(tr('what if I sell 200 BBB', 'BBB').side, 'sell'); assert.equal(tr('what if I sell 200 BBB', 'BBB').qty, 200);
  assert.equal(tr('sell all my AAA', 'AAA').all, true);
  assert.equal(tr('what happens if I sell half of my BBB', 'BBB').half, true);
  assert.equal(tr('sell 25% of my AAA', 'AAA').frac, 0.25);
  const w = tr('can i buy 2 lakh worth of DDD', 'DDD'); assert.equal(w.amount, 200000); assert.equal(w.qty, null);
  assert.equal(tr('invest 250000 in AAA', 'AAA').amount, 250000); assert.equal(tr('invest 250000 in AAA', 'AAA').side, 'buy');
  const st = tr('how many shares of DDD should I buy with a stop at 380 risking 1%', 'DDD'); assert.equal(st.price, null, 'a stop is not a price'); assert.equal(st.qty, null);
  assert.equal(tr('how risky is AAA', 'AAA').side, null);
  assert.deepEqual(N.parseStop(N.norm('with a stop at 380 risking 1%')), { stop: 380, stopPct: null, riskPct: 1 });
  assert.deepEqual(N.parseStop(N.norm('a 10% stop and willing to lose 2%')), { stop: null, stopPct: 10, riskPct: 2 });
});

test('shares are found by symbol or company name; words that are also symbols need capitals or a holding', () => {
  const m = { bySym: new Map([['PACE', 1], ['OGDC', 1], ['LUCK', 1], ['HBL', 1]]), R: { shares: [{ sym: 'LUCK', name: 'Lucky Cement Limited' }, { sym: 'OGDC', name: 'Oil & Gas Development Company Limited' }, { sym: 'PACE', name: 'Pace (Pakistan) Limited' }, { sym: 'HBL', name: 'Habib Bank Limited' }] } };
  assert.deepEqual(N.findSymbols('how is OGDC doing', m), ['OGDC']);
  assert.deepEqual(N.findSymbols('is the pace of the market slowing', m), [], 'a plain word is not a share');
  assert.deepEqual(N.findSymbols('buy PACE', m), ['PACE']);
  assert.deepEqual(N.findSymbols('how is lucky cement doing', m), ['LUCK']);
  assert.deepEqual(N.findSymbols('buy hbl and ogdc', m), ['HBL', 'OGDC']);
  assert.deepEqual(N.findSymbols('hbl', m, new Set(['HBL'])), ['HBL']);
});

/* ------------------------------------------------------------------ the answers agree with the Desk's own calculations */
test('what the portfolio is worth, and its cash, holdings, biggest position and sectors', () => {
  const v = answer('What is my portfolio worth?', inputs);
  assert.equal(v.intent, 'value'); assert.deepEqual(v.data, { nav: 400000, invested: 300000, cash: 100000, n: 4 });
  assert.ok(v.headline.includes('PKR 400,000'));
  assert.ok(v.lines[0].includes('PKR 271,000') && v.lines[0].includes('up PKR 29,000'), v.lines[0]);
  const c = answer('How much cash do I have?', inputs);
  assert.ok(c.headline.includes('PKR 100,000') && c.headline.includes('25.0%'), c.headline);
  const t = answer('What is my biggest position?', inputs);
  assert.ok(/^Your biggest position is (AAA|CCC)/.test(t.headline), t.headline);
  assert.ok(t.headline.includes('25.0%') && t.headline.includes('over your 10.0% limit'), t.headline);
  const s = answer('what is my biggest sector', inputs);
  assert.ok(s.headline.includes('Banks') && s.headline.includes('40.0%'), s.headline);
  const h = answer('What do I own?', inputs);
  assert.ok(h.headline.includes('4 shares'), h.headline);
  assert.equal(h.table.rows.length, 4);
});

test('one share: its weight, its profit against cost, its share of the risk', () => {
  const a = answer('How is AAA doing?', inputs);
  assert.equal(a.intent, 'position');
  assert.ok(a.headline.includes('1,000 AAA') && a.headline.includes('PKR 100,000') && a.headline.includes('25.0%'), a.headline);
  assert.ok(text(a).includes('up PKR 10,000') && text(a).includes('+11.1%'), text(a));
  const rk = E.portfolioRisk(model, pf, { horizon: 1 });
  const i = pf.positions.findIndex(p => p.sym === 'AAA');
  assert.ok(text(a).includes(`${Math.round(rk.rc[i] * 100)}% of the portfolio's risk`), text(a));
  assert.equal(answer('how risky is AAA', inputs).intent, 'position', 'a question about a named share is answered about that share');
  assert.ok(answer('tell me about ZZZ', inputs).intent !== 'position', 'a share that is not held or modelled is not a position');
});

test('risk, value at risk, beta, risk contributions and diversification equal the engine’s figures', () => {
  const rk = E.portfolioRisk(model, pf, { horizon: 1 });
  const r = answer('How risky is my portfolio?', inputs);
  near(r.data.vol, rk.vol, 1e-9); near(r.data.var95, rk.var95, 1e-9); near(r.data.es95, rk.es95, 1e-9); near(r.data.beta, rk.beta, 1e-9); near(r.data.effN, rk.effN, 1e-9);
  assert.ok(r.headline.includes(`${rk.vol.toFixed(1)}%`) && r.headline.includes(rk.beta.toFixed(2)), r.headline);
  const m = answer('How much can I lose in a month?', inputs);
  assert.equal(m.data.horizon, 21); near(m.data.var95, rk.var95 * Math.sqrt(21), 1e-9); near(m.data.pkr, rk.var95 * Math.sqrt(21) / 100 * pf.nav, 1e-6);
  const d = answer('how much could I lose tomorrow', inputs); assert.equal(d.data.horizon, 1); near(d.data.var95, rk.var95, 1e-9);
  const w = answer('worst case in a week', inputs); assert.equal(w.data.horizon, 5);
  const b = answer('What is my beta?', inputs); near(b.data.beta, rk.beta, 1e-9);
  const c = answer('Which stock contributes most to my risk?', inputs);
  const top = pf.positions.map((p, i) => ({ sym: p.sym, rc: rk.rc[i] })).sort((x, y) => y.rc - x.rc)[0];
  assert.equal(c.data.top, top.sym); assert.ok(c.headline.startsWith(top.sym), c.headline);
  const dv = answer('Am I diversified?', inputs); near(dv.data.effN, rk.effN, 1e-9); assert.equal(dv.data.n, 4);
});

test('a market, rupee or rate shock is the engine’s stress test, with what was assumed said aloud', () => {
  const eng = (s) => E.stressTest(model, pf, s, { horizon: 21 });
  const a = answer('What if the market falls 20%?', inputs);
  const e1 = eng({ mkt: -20, fx: null, rate: 0 });
  assert.equal(a.intent, 'stress'); near(a.data.pct, e1.pct, 1e-9); near(a.data.pnl, e1.pnl, 1e-6); near(a.data.after, e1.after, 1e-6);
  assert.ok(a.headline.includes('KSE-100 falls 20%') && a.headline.includes('lose about'), a.headline);
  assert.ok(a.table.rows.length === 4);
  const fx = answer('what if the rupee falls 15%', inputs); near(fx.data.pct, eng({ mkt: null, fx: 15, rate: 0 }).pct, 1e-9);
  assert.ok(fx.headline.includes('USD/PKR rises 15%') && fx.headline.includes('weaker rupee'), fx.headline);
  const rt = answer('rate hike of 300 bps', inputs); near(rt.data.pct, eng({ mkt: null, fx: null, rate: 3 }).pct, 1e-9);
  assert.ok(rt.notes.some(n => /assumption/.test(n)), 'the rate effect is labelled an assumption');
  const both = answer('what if the market drops 10% and the rupee falls 10%', inputs); near(both.data.pct, eng({ mkt: -10, fx: 10, rate: 0 }).pct, 1e-9);
  const up = answer('what if the KSE-100 rises 15%', inputs); assert.ok(up.data.pct > 0 && up.headline.includes('gain'), up.headline);
  const bare = answer('what happens in a market crash', inputs); near(bare.data.pct, eng({ mkt: -10, fx: null, rate: 0 }).pct, 1e-9);
  assert.ok(text(bare).includes('You did not give a size for the market, so I used −10%'), text(bare));
  const sg = answer('stagflation', inputs); const p = R.scen.presets.find(x => x.id === 'stag');
  near(sg.data.pct, eng({ mkt: p.mkt, fx: p.fx, rate: p.rate }).pct, 1e-9); assert.ok(sg.headline.startsWith('In the stagflation scenario'), sg.headline);
  const big = answer('what if the market falls 90%', inputs); assert.equal(big.data.scenario.mkt, -50, 'limited to the range the Desk allows'); assert.ok(text(big).includes('was limited to -50'), text(big));
});

test('the standard scenarios, what it takes to lose a given amount, and the replays of past periods', () => {
  const g = answer('stress test my portfolio', inputs);
  assert.equal(g.data.scenarios.length, R.scen.presets.length); assert.equal(g.table.rows.length, R.scen.presets.length);
  for (const s of g.data.scenarios) { const p = R.scen.presets.find(x => x.id === s.id); near(s.pct, E.stressTest(model, pf, { mkt: p.mkt, fx: p.fx, rate: p.rate || 0 }, { horizon: 21 }).pct, 1e-9, s.id); }
  const rv = answer('What would it take to lose 10%?', inputs); const e = E.reverseStress(model, pf, 10);
  near(rv.data.market, e.market, 1e-9); near(rv.data.fx, e.fx, 1e-9); near(rv.data.rate, e.rate, 1e-9);
  assert.ok(rv.headline.includes(`falls ${Math.abs(e.market).toFixed(1)}%`), rv.headline);
  const rv2 = answer('how big a market fall would cost me 20%', inputs); assert.equal(rv2.data.loss, 20); near(rv2.data.market, E.reverseStress(model, pf, 20).market, 1e-9);
  const rp = answer('How would my portfolio do in the worst past periods?', inputs);
  const pcts = R.scen.replays.map(r => E.replayTest(model, pf, r).pct);
  near(rp.data.worst.pct, Math.min(...pcts), 1e-9); assert.equal(rp.data.rows.length, 2);
  const one = answer('what if AAA falls 30%?', inputs);
  near(one.data.pnl, -30000, 1e-6); near(one.data.portfolioPct, -7.5, 1e-9); assert.ok(one.headline.includes('7.5%') && one.headline.includes('PKR 30,000'), one.headline);
  assert.ok(answer('what if ZZZ falls 30%?', inputs).intent !== 'error');
});

test('the limits check agrees with the rules engine and names what is broken', () => {
  const risk = E.portfolioRisk(model, pf, { horizon: 1 });
  const ev = U.evaluate({ model, pf, rules, participation: 20, risk });
  const a = answer('Am I within my limits?', inputs);
  assert.equal(a.data.breach, ev.summary.breach); assert.equal(a.data.warn, ev.summary.warn); assert.equal(a.data.ok, ev.summary.ok);
  assert.deepEqual(a.data.ids, ev.results.filter(r => r.status === 'breach').map(r => r.id));
  assert.ok(a.data.ids.includes('max_position_pct') && a.data.ids.includes('max_sector_pct'));
  assert.ok(a.lines.some(l => l.includes('Largest sector: 40% against a limit of 30% (Banks)')), a.lines.join('|'));
  assert.equal(a.tone, 'bad');
  const p = answer('what is my maximum position size', inputs);
  assert.deepEqual([p.data.rule.id, p.data.rule.limit, p.data.rule.status], ['max_position_pct', 10, 'breach']);
  assert.ok(p.headline.includes('your limit is 10%') && p.headline.includes('over it'), p.headline);
  const c = answer('how much cash must I keep', inputs); assert.equal(c.data.rule.id, 'min_cash_pct');
  const ok = answer('Am I within my limits?', loose); assert.equal(ok.data.ids.length, 0); assert.equal(ok.tone, 'up'); assert.ok(ok.headline.startsWith('You are inside all your limits'), ok.headline);
  const list = answer('what are my limits', inputs); assert.ok(/You have \d+ limits switched on/.test(list.headline), list.headline);
});

test('a trade check is the rules engine’s simulation of that trade, with what it breaks, fixes and costs', () => {
  const sim = (t, r = rules) => U.simulateTrade({ model, lots, cash, rules: r, trade: { ...t, date: inputs.today }, env: {}, participation: 20 });
  const a = answer('Can I buy 500 AAA at 100?', inputs); const s = sim({ sym: 'AAA', side: 'buy', qty: 500, price: 100 });
  assert.equal(a.intent, 'trade'); assert.equal(a.data.ok, s.ok); assert.equal(a.data.qty, 500); assert.equal(a.data.price, 100); assert.equal(a.data.value, 50000);
  assert.deepEqual(a.data.worse, s.worse.map(r => r.id)); assert.deepEqual(a.data.newBreaches, s.newBreaches.map(r => r.id));
  near(a.data.volAfter, s.after.risk.vol, 1e-9); near(a.data.volBefore, s.before.risk.vol, 1e-9); near(a.data.cashAfter, s.cashAfter, 1e-9);
  assert.ok(a.headline.includes('would break 2 limits'), a.headline);
  assert.equal(a.lines.filter(l => l.includes('largest single position')).length, 1, 'one line per rule, not one per way of failing it');
  assert.ok(a.notes.some(n => n.includes('Nothing is placed or saved')));
  const all = answer('sell all my BBB', inputs); assert.equal(all.data.qty, 300); assert.equal(all.data.side, 'sell'); assert.deepEqual(all.data.fixed, ['max_sector_pct']); assert.equal(all.data.ok, true);
  assert.equal(answer('what happens if I sell half of my CCC', inputs).data.qty, 1000);
  assert.equal(answer('sell 25% of my AAA', inputs).data.qty, 250);
  const worth = answer('can i buy 2 lakh worth of DDD', inputs); assert.equal(worth.data.qty, 500, '200,000 at 400 a share'); assert.equal(worth.data.price, 400);
  const more = answer('sell 5000 AAA', inputs); assert.ok(more.data.qty <= 1000 || more.lines.join(' ').includes('hold'), 'cannot sell more than is held');
  assert.equal(answer('sell my ZZZ', inputs).intent !== 'error', true);
  const none = answer('sell all my DDD', loose); assert.equal(none.data.ok, true);
});

test('how much of a share can be bought is the largest size that breaks no limit', () => {
  const a = answer('How many DDD can I buy?', inputs);
  assert.equal(a.data.qty, 0); assert.equal(a.data.binding, 'max_position_pct');
  assert.ok(a.headline.startsWith('You cannot buy any DDD'), a.headline);
  const b = answer('How many DDD can I buy?', loose);
  const eng = U.maxBuy({ model, lots, cash, rules: loose.rules, sym: 'DDD', price: 400, env: {}, participation: 20, useCash: true });
  assert.equal(b.data.qty, eng.qty); assert.ok(b.data.qty > 0); assert.equal(b.data.binding, eng.binding);
  const after = U.simulateTrade({ model, lots, cash, rules: loose.rules, trade: { sym: 'DDD', side: 'buy', qty: b.data.qty + 1, price: 400 }, env: {}, participation: 20 });
  assert.ok(U.blockers(after, true).length > 0, 'one more share would be blocked');
});

test('position sizing from a stop equals the optimizer module’s answer', () => {
  const a = answer('position size for DDD with stop 380 risking 1%', loose);
  const eng = O.sizePosition({ model, lots, cash, rules: loose.rules, env: {}, participation: 20, sym: 'DDD', entry: 400, stop: 380, riskPct: 1 });
  assert.equal(a.intent, 'size'); assert.equal(a.data.qty, eng.qty); assert.equal(a.data.riskQty, eng.riskQty); assert.equal(a.data.binding, eng.binding); assert.equal(a.data.basis, 'stop');
  assert.ok(a.data.qty > 0 && a.headline.startsWith(`Buy about ${a.data.qty}`), a.headline);
  const none = answer('position size for DDD with stop 380 risking 1%', inputs);
  assert.equal(none.data.qty, 0); assert.ok(none.headline.includes('no room') && none.lines.some(l => /^Your limit on/.test(l)), none.lines.join('|'));
  const dflt = answer('size a position in DDD', loose); assert.equal(dflt.data.basis, 'week'); assert.ok(dflt.lines.some(l => l.includes('You gave no stop')));
});

test('performance: the four parts add up to the return, and the comparison with the market proxy is the Brinson split', () => {
  const att = A.windowAttribution({ model, lots, cash, key: '1w' });
  const a = answer('how did I do this week', inputs);
  assert.equal(a.intent, 'perf'); assert.equal(a.data.key, '1w'); near(a.data.ret, att.ret, 1e-9); near(a.data.gain, att.gain, 1e-6);
  const pts = Object.values(a.data.points).reduce((x, y) => x + y, 0); near(pts, att.ret, 1e-6, 'the four parts add up exactly to the total');
  const bs = A.brinson(att, R); near(a.data.active, bs.active, 1e-9);
  assert.ok(text(a).includes(bs.active >= 0 ? 'beat the market proxy' : 'trailed it') || text(a).includes('trailed') || text(a).includes('beat'), text(a));
  assert.equal(answer('why is my portfolio up today', inputs).data.key, '1d');
  assert.equal(answer('what drove my performance this year', inputs).data.key, 'ytd');
  assert.equal(answer('attribution', inputs).data.key, '1m', 'a month unless another period is asked for');
  assert.equal(answer('how did I do over the last 3 months', inputs).data.key, '3m');
  const since = answer('performance since I bought', inputs); const sa = A.sinceAttribution({ model, lots, cash, env: {} });
  assert.equal(since.data.key, 'since'); near(since.data.gain, sa.gain, 1e-6); near(since.data.cost, sa.cost, 1e-6);
  const vs = answer('did I beat the market', inputs); assert.ok(/you (beat|trailed) the market proxy by/.test(vs.headline), vs.headline);
});

test('a question with the wrong premise is corrected: down when it rose, up when it fell', () => {
  const att = A.windowAttribution({ model, lots, cash, key: '1m' });
  assert.ok(att.gain > 0, 'this month the holdings rose');
  const a = answer('Why did my portfolio go down this month?', inputs);
  assert.equal(a.lines[0], 'It actually rose, not fell.');
  assert.equal(answer('Why did my portfolio go up this month?', inputs).lines.some(l => l.startsWith('It actually')), false);
  const d = A.windowAttribution({ model, lots, cash, key: '1d' }); assert.ok(d.gain < 0);
  assert.equal(answer('why is my portfolio up today', inputs).lines[0], 'It actually fell, not rose.');
});

test('best and worst performers: the ranking of the month’s contributions, and an honest answer when nothing fell', () => {
  const att = A.windowAttribution({ model, lots, cash, key: '1m' });
  const byC = att.rows.slice().sort((x, y) => y.contrib - x.contrib);
  const a = answer('What is my best performing stock?', inputs);
  assert.equal(a.data.best, byC[0].sym); assert.equal(a.data.worst, byC[byC.length - 1].sym);
  assert.ok(a.headline.startsWith('Your best performer over the last month was'), a.headline);
  assert.equal(a.data.worst, 'BBB', 'bought this week at 210 and now 200');
  const w = answer('which stock is losing the most', inputs);
  assert.ok(w.headline.startsWith('Your worst performer over the last month was BBB (−4.8%'), w.headline);
  const calm = { ...inputs, lots: lots.map(l => (l.sym === 'BBB' ? { ...l, date: '2025-01-01' } : l)) };
  assert.ok(A.windowAttribution({ model, lots: calm.lots, cash, key: '1m' }).rows.every(r => r.ret >= 0), 'held all month, nothing fell');
  const none = answer('which stock is losing the most', calm);
  assert.ok(none.headline.startsWith('None of your holdings fell over the last month; the weakest was'), none.headline);
  const day = answer('worst performer today', inputs); assert.equal(day.data.key, '1d'); assert.ok(day.headline.startsWith('Your worst performer today was'), day.headline);
});

test('alerts come from the Risk Radar, and company events appear when the data has them', () => {
  const a = answer('Any alerts?', inputs);
  assert.equal(a.intent, 'radar'); assert.ok(a.data.total >= 2 && a.data.alert >= 2); assert.ok(a.data.titles.some(t => /single position/i.test(t)), a.data.titles.join('|'));
  assert.equal(answer('any earnings coming up?', inputs).headline, 'No company events for your holdings right now.');
  const m2 = E.indexModel({ ...R, events: [
    { sym: 'AAA', kind: 'results', date: '2026-10-29', title: 'Financial results', since: 2.5, mkt: 1 },
    { sym: 'BBB', kind: 'dividend', date: '2026-10-28', on: '2026-11-05', end: '2026-11-06', pct: 50, title: 'Cash dividend 50%' },
  ] });
  const withEv = { ...inputs, model: m2 };
  const ev = answer('any earnings coming up?', withEv); assert.ok(ev.data.total >= 2, ev.headline);
  assert.ok(ev.lines.some(l => l.startsWith('AAA announced results')) && ev.lines.some(l => l.startsWith('BBB: ')), ev.lines.join('|'));
  const one = answer('any alerts on AAA', withEv); assert.ok(one.data.titles.every(t => /AAA|AAA's|position|sector/i.test(t)) || one.data.total >= 1);
});

test('selling out takes as many days as the thinnest holding needs at the allowed share of its trading', () => {
  const lq = E.liquidity(pf, 20);
  const a = answer('How long would it take to sell everything?', inputs);
  assert.equal(a.intent, 'liquidity'); near(a.data.worst, lq.worst, 1e-9); assert.equal(a.data.slowest, lq.rows.slice().sort((x, y) => y.days - x.days)[0].sym);
  assert.ok(a.headline.includes('20%'), a.headline);
});

test('ways to cut risk are real trades that lower the model’s volatility, with the optimizer’s result beside them', () => {
  const rk = E.portfolioRisk(model, pf, { horizon: 1 });
  const a = answer('How can I reduce my risk?', inputs);
  assert.equal(a.intent, 'reduce'); assert.ok(a.lines.length >= 2, a.lines.join('|'));
  assert.ok(a.lines.some(l => /volatility .*% to .*%/.test(l)), a.lines.join('|'));
  for (const l of a.lines) { const m = /volatility ([\d.]+)% to ([\d.]+)%/.exec(l); if (m) { near(Number(m[1]), Number(rk.vol.toFixed(1)), 0.051); assert.ok(Number(m[2]) < Number(m[1]) + 1e-9, `a lever that raises risk: ${l}`); } }
  const free = answer('How can I reduce my risk?', loose);
  assert.ok(text(free).includes('of the portfolio traded'), 'the optimizer figures state how much would be traded');
  assert.ok(free.data.holdOnly != null && free.data.holdOnly <= free.data.vol + 1e-9, 'the lowest-risk mix does not raise the risk');
  assert.ok(text(a).includes('not possible within your limits'), 'when the limits cannot be met with what is held, it says so');
  assert.match(a.lines.find(l => l.startsWith('Also,')), /^Also, 2 limits are broken\./);
});

test('the market and the glossary', () => {
  const m = answer('How is the market doing?', inputs);
  assert.equal(m.data.px, 150000); assert.ok(m.headline.includes('150,000') && m.headline.includes('2026-10-30'), m.headline);
  assert.ok(m.lines[0].includes('year to date +6.0%'), m.lines[0]);
  const v = answer('What is VaR?', inputs); const rk = E.portfolioRisk(model, pf, { horizon: 1 });
  assert.equal(v.intent, 'explain'); assert.ok(v.lines[0].includes(`${rk.var95.toFixed(1)}%`), v.lines[0]);
  assert.ok(answer('what does beta mean', inputs).lines[0].includes(rk.beta.toFixed(2)));
  assert.ok(answer('what is risk parity', inputs).headline.length > 40);
  const e = answer('what is a stress test', inputs); assert.equal(e.intent, 'explain');
});

test('advice and forecasts are declined, and the Desk says what it can do instead', () => {
  for (const q of ['Should I buy AAA?', 'which stock will go up', 'predict the market']) {
    const a = answer(q, inputs);
    assert.equal(a.intent, 'advice', q); assert.ok(a.headline.includes('cannot tell you what to buy'), a.headline);
    assert.ok(a.follow.length >= 2);
  }
});

/* ------------------------------------------------------------------ edges */
test('every follow-up the assistant offers is itself understood and answered', () => {
  const qs = [...CORPUS.map(c => fill(c[1])), 'Can I buy 500 AAA at 100?', 'what if AAA falls 30%', 'what if the market falls 20% and the rupee falls 10%', 'rate hike of 300 bps'];
  const bad = []; const seen = new Set();
  for (const q of qs) {
    for (const f of answer(q, inputs).follow) {
      if (seen.has(f)) continue; seen.add(f);
      const a = answer(f, inputs);
      if (a.intent === 'unknown' || a.intent === 'error' || a.intent === 'empty') bad.push([q, f, a.intent]);
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(seen.size > 30);
  for (const q of EXAMPLES) assert.ok(!['unknown', 'error'].includes(answer(q, inputs).intent), q);
});

test('an empty portfolio is told where to add holdings, and general questions still work', () => {
  const empty = { ...inputs, lots: [], cash: 50000 };
  for (const q of ['How risky is my portfolio?', 'What if the market falls 20%?', 'Am I within my limits?', 'How can I reduce my risk?', 'Why did my portfolio change this month?', 'any alerts?']) {
    const a = answer(q, empty); assert.equal(a.intent, 'empty', q); assert.ok(a.link && a.link.tab === 'holdings');
  }
  assert.ok(answer('How much cash do I have?', empty).headline.includes('PKR 50,000'));
  assert.equal(answer('What is my portfolio worth?', empty).headline, 'You have PKR 50,000 in cash and no shares.');
  assert.equal(answer('help', empty).intent, 'help'); assert.equal(answer('How is the market doing?', empty).intent, 'market');
  assert.ok(!text(answer('How is the market doing?', empty)).includes('your beta'));
});

test('what it does not understand it says so, and does not guess from a weak match', () => {
  for (const q of ['', '   ', '???', 'asdf', "what's the weather", 'tell me a joke', 'who won the cricket match']) {
    const a = answer(q, inputs); assert.equal(a.intent, 'unknown', JSON.stringify(q)); assert.equal(a.headline, 'I did not understand that one.');
    assert.ok(a.follow.length >= 4); assert.ok(!a.lines.some(l => /^Did you mean/.test(l)), 'no guess from a score of two');
  }
  assert.equal(answer('thanks', inputs).intent, 'thanks');
  assert.equal(answer('buy', inputs).intent !== 'error', true);
});

test('nothing it says contains a missing number, and a strange question never throws', () => {
  const odd = ['', 'buy 0 AAA', 'sell 99999999 AAA', 'what if the market falls 500%', 'what if AAA falls 200%', 'what if the rupee falls -20%', 'buy -5 AAA', 'can I buy 1e9 AAA', 'How much can I lose in 0 days', 'what if rates rise 1000 bps', 'AAA BBB CCC DDD', 'a'.repeat(5000), '💥📉 market crash 💥', 'sell all', 'buy AAA at 0', 'stop at -5 AAA size', 'what would it take to lose 0%', 'what would it take to lose 500%', 'null', 'undefined NaN'];
  const qs = [...CORPUS.map(c => fill(c[1])), ...odd];
  for (const q of qs) {
    const a = answer(q, inputs);
    assert.notEqual(a.intent, 'error', `${q} -> ${JSON.stringify(a.lines)}`);
    const t = text(a); assert.ok(!/NaN|undefined|Infinity|\[object/.test(t), `${q}\n${t}`);
    assert.ok(a.headline && a.headline.length > 3, q);
  }
  assert.doesNotThrow(() => answer(null, inputs)); assert.doesNotThrow(() => answer(undefined, inputs)); assert.doesNotThrow(() => answer(42, inputs));
});

test('the same question always gets the same answer, and asking changes nothing', () => {
  const snap = JSON.stringify({ lots, cash, R: R.shares.map(s => [s.sym, s.px, s.ret]) });
  const qs = ['How risky is my portfolio?', 'Can I buy 500 AAA at 100?', 'What if the market falls 20%?', 'How can I reduce my risk?', 'Why did my portfolio change this month?'];
  const first = qs.map(q => JSON.stringify(answer(q, inputs)));
  const again = qs.map(q => JSON.stringify(answer(q, inputs)));
  assert.deepEqual(first, again);
  assert.equal(JSON.stringify({ lots, cash, R: R.shares.map(s => [s.sym, s.px, s.ret]) }), snap);
});

test('the summary to paste into another assistant has the numbers, the limits and a place for the question', () => {
  const t = summaryText(inputs);
  assert.ok(t.startsWith('Portfolio summary from the Acumen Risk Desk'), t.slice(0, 80));
  for (const s of ['PKR 400,000', 'AAA (Banks): 1,000 shares', 'cost 90', 'Sector weights: Banks 40.0%', 'volatility', 'beta to the KSE-100', 'Stress tests:', 'Bear market', 'Limits (set by the owner): 2 broken', 'Alerts:']) assert.ok(t.includes(s), `missing: ${s}\n${t}`);
  assert.ok(t.trimEnd().endsWith('Question:'));
  assert.ok(!/NaN|undefined|Infinity/.test(t));
  assert.equal(summaryText({ ...inputs, lots: [], cash: 1000 }).includes('Holdings'), false);
});
