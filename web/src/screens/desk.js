import { h, replace } from '../lib/dom.js';
import * as F from '../lib/fmt.js';
import { D } from '../lib/data.js';
import { replaceQuery } from '../lib/router.js';
import { chip, tabs, empty } from '../ui/kit.js';
import { pageHead, errorBlock } from './common.js';
import { makeCtx } from '../ui/desk/ctx.js';
import { watchTables } from '../ui/desk/parts.js';
import { onboarding, holdingsTab } from '../ui/desk/holdings.js';
import { overviewTab } from '../ui/desk/overview.js';
import { stressTab } from '../ui/desk/stress.js';
import { limitsTab } from '../ui/desk/limits.js';
import { radarTab } from '../ui/desk/radar.js';
import { optimizerTab } from '../ui/desk/optimizer.js';
import { attributionTab } from '../ui/desk/attribution.js';
import { askTab } from '../ui/desk/ask.js';
import * as A from '../lib/desk/radar.js';
import * as E from '../lib/desk/engine.js';

/* The Risk Desk: Acumen's version of what a professional risk platform does for a portfolio, for a PSX share investor. The person's holdings live in this
   browser only. The risk model (risk.json) is built by the data refresh; everything else is computed here from the two. */

const SUB = 'How risky is your portfolio, what would a crash do to it, are you inside your own limits, and what needs a look today. Your holdings stay in this browser.';
const TABS = { overview: overviewTab, holdings: holdingsTab, stress: stressTab, limits: limitsTab, optimize: optimizerTab, attribution: attributionTab, radar: radarTab, ask: askTab };

export default async function render(route) {
  if (!(D.meta && D.meta.files && D.meta.files.risk)) {
    return { el: h('div', { class: 'stack loose' }, pageHead('Risk Desk', SUB), empty('Not in this data yet', 'The next data refresh adds the Risk Desk. Reload the app once it has run.', 'info')) };
  }
  let R;
  try { R = await D.get('risk'); } catch (e) { return { el: errorBlock(e) }; }
  if (!R.ready) return { el: h('div', { class: 'stack loose' }, pageHead('Risk Desk', SUB), empty('Not enough history yet', R.note || 'The risk model needs more price history.', 'info')) };
  const ins = await D.get('instruments').catch(() => null);
  await D.get('prices').catch(() => null);
  const ctx = makeCtx(R, (ins && ins.rows) || []);
  const B = ctx.Book;
  const q = (route && route.query) || {};
  let cur = TABS[q.t] ? q.t : 'overview';

  const root = h('div', { class: 'stack loose dk-page' });
  const tabsHost = h('div');
  const host = h('div', { class: 'stack' });
  const stopTables = watchTables(host);
  const ui = {
    state: {},
    redraw() { draw(); },
    go(tab) { if (!TABS[tab]) return; cur = tab; replaceQuery({ t: tab === 'overview' ? null : tab }); draw(); window.scrollTo(0, 0); },
  };
  const isEmpty = () => !B.lots().length && !B.cash();
  // What the home tile shows between visits: the headline figures as they were when the Desk was last opened.
  const remember = c => {
    const risk = E.portfolioRisk(ctx.model, c.pf, { horizon: 21 });
    const snap = { at: c.now, nav: Math.round(c.pf.nav), n: c.pf.positions.length, var21: Math.round(risk.var95 * 10) / 10, vol: Math.round(risk.vol * 10) / 10, beta: F.isNum(risk.beta) ? Math.round(risk.beta * 100) / 100 : null, over: c.compliance.summary.breach, close: c.compliance.summary.warn, alerts: c.alerts.length };
    const prev = B.settings().last;
    const stale = !prev || !(Date.now() - Date.parse(prev.at) < 36e5);
    if (stale || ['nav', 'n', 'var21', 'over', 'close', 'alerts'].some(k => prev[k] !== snap[k])) B.setSetting('last', snap);
  };

  function paint() {
    ctx.invalidate();
    try {
      if (isEmpty()) { replace(tabsHost); replace(host, onboarding(ctx, ui)); return; }
      const c = ctx.calc();
      const nBreach = c.compliance.summary.breach; const dg = A.digest(c.alerts);
      const narrow = window.matchMedia && window.matchMedia('(max-width: 760px)').matches;
      const items = [{ value: 'overview', label: 'Overview' }, { value: 'holdings', label: 'Holdings' }, { value: 'stress', label: narrow ? 'Stress' : 'Stress tests' }, { value: 'limits', label: nBreach ? (narrow ? `Limits · ${nBreach}` : `Limits (${nBreach} over)`) : 'Limits' }, { value: 'optimize', label: narrow ? 'Optimize' : 'Optimizer' }, { value: 'attribution', label: narrow ? 'Why' : 'Attribution' }, { value: 'radar', label: dg.alert + dg.watch ? `${narrow ? 'Radar' : 'Risk Radar'} (${dg.alert + dg.watch})` : narrow ? 'Radar' : 'Risk Radar' }, { value: 'ask', label: 'Ask' }];
      remember(c);
      replace(tabsHost, tabs(items, cur, v => ui.go(v)));
      replace(host, TABS[cur](ctx, ui));
    } catch (e) { replace(host, errorBlock(e, draw)); }
  }

  /* Changing a number (a limit, the cash) redraws the page, and two things can go wrong with that. Removing a box the person is
     still in can make the browser commit it, which asks for another redraw half way through the first; so redraws never overlap.
     And a box is committed the moment a finger or mouse goes down on something else, so a redraw then would replace the button
     being pressed before the click lands and the tap would be lost; so a redraw asked for during a press waits for the press. */
  const press = { down: false, pending: false, timer: null };
  let busy = false; let again = false;
  function draw() {
    if (press.down) { press.pending = true; return; }
    if (busy) { again = true; return; }
    press.pending = false; busy = true;
    try { do { again = false; paint(); } while (again); } finally { busy = false; }
  }
  const onDown = () => { press.down = true; clearTimeout(press.timer); press.timer = setTimeout(() => { press.down = false; if (press.pending) draw(); }, 1500); };
  const onUp = () => { press.down = false; clearTimeout(press.timer); if (press.pending) setTimeout(() => { if (press.pending) draw(); }, 0); };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('mouseup', onUp, true);

  const asof = R.asof ? chip(F.isNum(F.daysOld(R.asof)) && F.daysOld(R.asof) > 4 ? `Prices are ${F.daysOld(R.asof)} days old` : `Prices of ${F.date(R.asof, { year: false })}`, F.isNum(F.daysOld(R.asof)) && F.daysOld(R.asof) > 4 ? 'warn' : 'outline', { icon: 'clock', title: 'The risk model and the closing prices end on this date; live prices are laid over them when they are on' }) : null;
  root.append(pageHead('Risk Desk', SUB, asof), tabsHost, host,
    h('p', { class: 'fineprint' }, 'Model estimates from past prices, for research, not investment advice. Your holdings, limits and alerts are kept only in this browser and are never sent anywhere. Nothing here is connected to a brokerage account.'));
  draw();

  // Live prices arrive about every minute: redraw when a held share moved, but never while the person is typing in the page.
  let timer = null;
  const onLive = ev => {
    if (!root.isConnected) return;
    const ids = (ev.detail && ev.detail.ids) || [];
    const held = new Set(ctx.calc().pf.positions.map(p => p.id));
    if (!ids.some(id => held.has(id))) return;
    clearTimeout(timer);
    timer = setTimeout(() => { const a = document.activeElement; if (a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return; draw(); }, 600);
  };
  window.addEventListener('acumen:live', onLive);
  return { el: root, redraw: draw, destroy: () => { window.removeEventListener('acumen:live', onLive); document.removeEventListener('mousedown', onDown, true); document.removeEventListener('mouseup', onUp, true); clearTimeout(timer); clearTimeout(press.timer); stopTables(); } };
}
