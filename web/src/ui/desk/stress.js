/* Stress tests: what a market crash, a rate shock or a rupee slide would do to these holdings; what the worst past months would have done;
   what shock it takes to lose a given amount; and how long it takes to sell. Aladdin's scenario analysis, for a PSX share portfolio. */
import { h, replace } from '../../lib/dom.js';
import * as F from '../../lib/fmt.js';
import * as E from '../../lib/desk/engine.js';
import { card, banner, seg, field, explain } from '../kit.js';
import { hbars } from '../charts.js';
import { sectionTitle } from '../../screens/common.js';
import { pkr, pc, spc } from './ctx.js';
import { TH, numberInput, noteLine, bar } from './parts.js';

const PARTS = [5, 10, 20, 33];
const CRISIS = [{ value: 1, label: 'Normal volume' }, { value: 0.5, label: 'Half' }, { value: 0.25, label: 'A quarter' }];

export function stressTab(ctx, ui) {
  const st = ui.state.stress || (ui.state.stress = { id: 'crash20', mkt: -20, fx: null, rate: 0, loss: 10, vol: 1 });
  const root = h('div', { class: 'stack loose' });
  root.append(
    banner('info', h('b', null, 'Scenarios are estimates, not forecasts. '), 'They apply today’s measured links between each share and the market, the rupee and its sector. The bigger the shock, the less reliable the answer; the policy-rate effect is an assumption, not a measurement.'),
    scenarioSection(ctx, st), replaySection(ctx), reverseSection(ctx, st), liquiditySection(ctx, ui, st));
  return root;
}

/* ------------------------------------------------------------------ a scenario you choose */
function scenarioSection(ctx, st) {
  const R = ctx.R; const rng = R.scen.ranges || { mkt: [-50, 30], fx: [-10, 50], rate: [-6, 8] };
  const out = h('div', { class: 'stack' });
  const presetBox = h('div', { class: 'row wrap dk-presets', role: 'group', 'aria-label': 'Scenarios' });
  const inputs = {};
  const hint = (r, unit) => `From ${F.num(r[0], 0)}${unit} to ${F.num(r[1], 0, { sign: true })}${unit}`;
  const mk = (key, label, r, unit, id) => { inputs[key] = numberInput({ value: key === 'rate' ? (st.rate || '') : (st[key] ?? ''), placeholder: 'no change', min: r[0], max: r[1], ariaLabel: label, onChange: v => { st[key] = v; st.id = 'custom'; paintPresets(); paint(); } }); inputs[key].id = id; return field(label, inputs[key], hint(r, unit)); };
  const fields = h('div', { class: 'dk-sc-fields' }, mk('mkt', 'KSE-100 change (%)', rng.mkt, '%', 'dk-s-mkt'), mk('fx', 'USD/PKR change (%)', rng.fx, '%', 'dk-s-fx'), mk('rate', 'Policy rate change (points)', rng.rate, ' pts', 'dk-s-rate'));
  const setInputs = () => { inputs.mkt.value = st.mkt == null ? '' : String(st.mkt); inputs.fx.value = st.fx == null ? '' : String(st.fx); inputs.rate.value = st.rate ? String(st.rate) : ''; };
  const paintPresets = () => {
    replace(presetBox, ...R.scen.presets.map(p => { const b = h('button', { class: 'pill-toggle', type: 'button', 'aria-pressed': String(st.id === p.id), title: p.desc }, p.label); b.addEventListener('click', () => { Object.assign(st, { id: p.id, mkt: p.mkt, fx: p.fx, rate: p.rate || 0 }); setInputs(); paintPresets(); paint(); }); return b; }),
      h('button', { class: 'pill-toggle', type: 'button', 'aria-pressed': String(st.id === 'custom'), title: 'Type your own shocks below' }, 'Your own'));
    presetBox.lastChild.addEventListener('click', () => { st.id = 'custom'; paintPresets(); inputs.mkt.focus(); });
  };
  const paint = () => {
    const c = ctx.calc(); const { pf } = c;
    const sc = { mkt: st.mkt, fx: st.fx, rate: st.rate || 0 };
    const none = sc.mkt == null && sc.fx == null && !sc.rate;
    const preset = R.scen.presets.find(p => p.id === st.id);
    if (none) return replace(out, noteLine('Choose a scenario or type a shock above.'));
    const res = E.stressTest(ctx.model, pf, sc, { horizon: 21 });
    const worst21 = R.market.worst && R.market.worst['21d'];
    const beyond = sc.mkt != null && worst21 != null && sc.mkt < worst21 * 1.05;
    const rows = res.rows.slice().sort((a, b) => a.pnl - b.pnl);
    const secItems = res.bySector.slice(0, 8).map(s => ({ label: s.sec, value: s.contrib, text: `${pkr(s.pnl)}`, tip: null }));
    const down = res.pct < 0;
    replace(out,
      h('div', { class: 'grid c2 top' },
        card({ title: preset && st.id !== 'custom' ? preset.label : 'Your scenario', body: h('div', { class: 'stack' },
          preset && st.id !== 'custom' ? h('p', { class: 'fs-sm ink-2' }, preset.desc) : h('p', { class: 'fs-sm ink-2' }, [sc.mkt != null ? `KSE-100 ${spc(sc.mkt, 0)}` : null, sc.fx != null ? `USD/PKR ${spc(sc.fx, 0)}` : null, sc.rate ? `policy rate ${F.num(sc.rate, 1, { sign: true })} points` : null].filter(Boolean).join(', ') + '.'),
          h('div', { class: 'dk-result' }, h('div', { class: ['dk-big', down ? 'down' : 'up'] }, spc(res.pct, 1)), h('div', { class: 'dk-big-s' }, `${down ? 'Loss' : 'Gain'} of ${pkr(Math.abs(res.pnl))}`, h('br'), `Value after: ${pkr(res.after)}`)),
          noteLine(`On top of this, each company’s own news adds roughly ±${F.num(res.band * 1, 1)}% of the portfolio over a month (one standard deviation).`),
          beyond ? banner('warn', h('b', null, 'Bigger than anything in the history. '), `The worst month in ${F.num(R.market.years, 1)} years of KSE-100 data was ${spc(worst21)}. Read this as a rough order of magnitude.`) : null,
          sc.rate ? banner('info', 'The policy-rate effect is an assumption (shares with higher price-to-earnings lose more; banks gain), not something measured from history.') : null,
          sc.mkt != null && sc.fx != null ? noteLine('With both shocks set, each share’s move is the one expected when both happen together.') : sc.mkt != null ? noteLine('Only the market is shocked: the rupee is left to move the way it typically does when the market falls.') : null) }),
        card({ title: 'Which sectors take the hit', body: secItems.length ? hbars(secItems, { signed: true, labelW: 120, max: Math.max(...secItems.map(s => Math.abs(s.value)), 1e-9) }) : noteLine('No holdings.') })),
      card({ title: 'Each holding', flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, TH('Share'), TH('Weight', 'r'), TH('Move', 'r'), TH('Change in value (PKR)', 'r'))),
        h('tbody', null, ...rows.map(r => h('tr', null, h('td', null, h('b', { class: 'sym' }, r.sym), h('span', { class: 'nm' }, ' ' + r.sec)), h('td', { class: 'r' }, pc(r.w * 100)), h('td', { class: 'r' }, h('span', { class: ['chg', F.dirClass(r.move)] }, spc(r.move))), h('td', { class: 'r' }, F.num(r.pnl, 0, { sign: true}))))))) }));
  };
  paintPresets();
  paint();
  return h('section', { class: 'stack' }, sectionTitle('Stress a scenario', null, 'Pick a ready-made shock or type your own. Leave a box empty to leave that driver out.'), card({ body: h('div', { class: 'stack' }, presetBox, fields) }), out);
}

/* ------------------------------------------------------------------ the past, replayed */
function replaySection(ctx) {
  const c = ctx.calc(); const { pf } = c;
  const reps = ctx.R.scen.replays || [];
  if (!reps.length || !pf.positions.length) return null;
  const rows = reps.map(rp => ({ rp, res: E.replayTest(ctx.model, pf, rp) }));
  const worst = Math.min(...rows.map(r => r.res.pct));
  return h('section', { class: 'stack' }, sectionTitle('The worst past periods, replayed on today’s holdings', null, 'What would these actual periods have done to the shares you hold now? The market, rupee and sector moves of the period are applied through each share’s measured links.'),
    card({ flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, TH('Period'), TH('Dates'), TH('KSE-100', 'r'), TH('USD/PKR', 'r'), TH('Your portfolio', 'r'), TH('', 'r'))),
      h('tbody', null, ...rows.map(({ rp, res }) => h('tr', null,
        h('td', null, h('b', null, rp.label)),
        h('td', { class: 'muted' }, `${F.date(rp.from, { year: true })} to ${F.date(rp.to, { year: true })}`),
        h('td', { class: 'r' }, spc(rp.mkt)), h('td', { class: 'r' }, spc(rp.fx)),
        h('td', { class: 'r' }, h('div', { class: 'dk-pl' }, h('span', { class: ['chg', F.dirClass(res.pct)] }, spc(res.pct)), h('span', { class: 'muted' }, pkr(res.pnl)))),
        h('td', { class: 'r dk-barcell hide-s' }, bar(Math.abs(Math.min(res.pct, 0)), Math.abs(worst) || 1, 'bad'))))))) }),
    noteLine('Replays use the factor moves only (market, rupee, sector). Each company’s own news in those weeks is not included, so a real holding could have done better or worse.'));
}

/* ------------------------------------------------------------------ what would it take */
function reverseSection(ctx, st) {
  const out = h('div', { class: 'stack' });
  const paint = () => {
    const c = ctx.calc(); const { pf } = c;
    if (!pf.positions.length) return replace(out);
    const rv = E.reverseStress(ctx.model, pf, st.loss);
    const w21 = ctx.R.market.worst && ctx.R.market.worst['21d'];
    const line = (title, val, text, extra) => h('div', { class: 'dk-rv' }, h('div', { class: 'ic-l' }, title), h('div', { class: 'dk-rv-v' }, val), h('div', { class: 'fs-xs muted' }, text), extra || null);
    replace(out, h('div', { class: 'grid c3' },
      line('The market falls', rv.market != null ? spc(rv.market, 1) : F.NA, rv.market != null ? (rv.marketVsWorst != null ? `${F.num(rv.marketVsWorst, 1)}× the worst month on record (${spc(w21)})` : 'on its own') : 'This portfolio does not lose when the market falls.'),
      line('The rupee weakens', rv.fx != null ? spc(rv.fx, 0) : F.NA, rv.fx != null ? (rv.fxVsWorst != null ? `USD/PKR on its own: ${F.num(rv.fxVsWorst, 1)}× the sharpest rupee fall on record (${spc(rv.fxWorst, 0)})` : 'USD/PKR, on its own') : 'A weaker rupee does not hurt this portfolio (many exporters gain).'),
      line('The policy rate rises', rv.rate != null ? F.num(rv.rate, 1, { sign: true }) + ' pts' : F.NA, rv.rate != null ? 'with the assumptions set in the configuration' : 'A higher rate does not hurt this portfolio on those assumptions.')));
  };
  const inp = numberInput({ value: st.loss, min: 1, max: 90, ariaLabel: 'Loss in percent', width: '90px', onChange: v => { st.loss = v == null ? 10 : v; inp.value = String(st.loss); paint(); } });
  paint();
  return h('section', { class: 'stack' }, sectionTitle('Reverse stress: what would it take?', null, 'Start from a loss you could not live with and ask what would cause it.'),
    card({ body: h('div', { class: 'stack' }, h('div', { class: 'row wrap' }, h('span', { class: 'fs-sm' }, 'A loss of'), inp, h('span', { class: 'fs-sm' }, '% of the portfolio needs, on its own:'), explain('Each line moves one driver at a time and asks how large the move must be. The market line uses the market-only response of each share.')), out) }));
}

/* ------------------------------------------------------------------ getting out */
function liquiditySection(ctx, ui, st) {
  const out = h('div', { class: 'stack' });
  const part = () => ctx.calc().participation;
  const paint = () => {
    const c = ctx.calc(); const { pf } = c;
    if (!pf.positions.length) return replace(out);
    const lq = E.liquidity(pf, part(), st.vol);
    const slow = lq.rows.slice().sort((a, b) => b.days - a.days).slice(0, 8);
    const cost = (ctx.R.defaults.costs && ctx.R.defaults.costs.round_trip_pct) || 0.6;
    replace(out, h('div', { class: 'grid c2 top' },
      card({ title: 'How much you could sell', body: h('div', { class: 'stack' },
        hbars(lq.buckets.map(b => ({ label: b.d === 1 ? '1 day' : `${b.d} days`, value: b.pct, text: pc(b.pct, 0) })), { max: 100, labelW: 64 }),
        noteLine(`Share of the portfolio’s value that could be sold within that many trading days, if you never take more than ${part()}% of a share’s daily traded value${st.vol < 1 ? ` and volumes fall to ${F.num(st.vol * 100, 0)}% of normal` : ''}.`),
        noteLine(`Dealing costs: a round trip costs about ${cost}% of what you trade, so selling everything would cost roughly ${pkr(pf.invested * cost / 200)} (the sell half of a round trip).`)) }),
      card({ title: 'Slowest holdings to sell', flush: true, body: h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, TH('Share'), TH('Value', 'r'), TH('Daily capacity', 'r', 'The value you could sell in a day at your share of its trading'), TH('Days', 'r'))),
        h('tbody', null, ...slow.map(r => h('tr', null, h('td', null, h('b', { class: 'sym' }, r.sym)), h('td', { class: 'r' }, pkr(r.value)), h('td', { class: 'r' }, pkr(r.perDay)), h('td', { class: 'r' }, Number.isFinite(r.days) ? h('b', null, r.days < 0.1 ? '<0.1' : F.num(r.days, r.days < 10 ? 1 : 0)) : 'no trading')))))) })));
  };
  const partSel = seg(PARTS.map(p => ({ value: p, label: `${p}%` })), part(), v => { ctx.Book.setSetting('participation', v); ctx.invalidate(); paint(); }, { sm: true, label: 'Share of daily trading' });
  const volSel = seg(CRISIS, st.vol, v => { st.vol = v; paint(); }, { sm: true, label: 'Volume in a crisis' });
  paint();
  return h('section', { class: 'stack' }, sectionTitle('Getting out: liquidity', null, 'Selling a large holding in a thin share moves its price. How many days would it take to sell, without being more than a set share of the day’s trading?'),
    card({ body: h('div', { class: 'stack' }, h('div', { class: 'row wrap dk-controls' }, h('div', { class: 'stack tight' }, h('div', { class: 'ic-l' }, 'Your share of a day’s trading'), partSel), h('div', { class: 'stack tight' }, h('div', { class: 'ic-l' }, 'Trading volume'), volSel)), out) }));
}
