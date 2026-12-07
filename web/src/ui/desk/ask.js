/* Ask: questions about the portfolio in plain English. This is not an AI model. lib/desk/assistant.js matches the question to one of the Desk's own calculations
   and answers from it, so every number is the one the other tabs show, and what it does not understand it says so. Nothing typed here leaves the browser.
   The answers are kept in memory only: they are gone when the page closes. */
import { h, replace, copyText } from '../../lib/dom.js';
import { linkProps } from '../../lib/router.js';
import { banner, toast, icon } from '../kit.js';
import { sectionTitle } from '../../screens/common.js';
import { answer, summaryText, EXAMPLES } from '../../lib/desk/assistant.js';
import { TH } from './parts.js';

const KEEP = 20;
const clock = t => { try { return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

/* What the assistant is given: the same figures the other tabs are drawn from. */
export function inputsOf(ctx) {
  const c = ctx.calc();
  return { model: ctx.model, env: ctx.env, lots: c.b.lots, cash: c.b.cash, rules: c.rules, participation: c.participation, pf: c.pf, risk: c.risk, compliance: c.compliance, alerts: c.alerts, levels: c.b.levels, now: c.now, today: c.today };
}

function tableOf(t) {
  if (!t || !t.rows.length) return null;
  const right = i => (t.align && t.align[i] === 'r' ? 'r' : null);
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, ...t.head.map((x, i) => TH(x, right(i))))),
    h('tbody', null, ...t.rows.map(r => h('tr', null, ...r.map((v, i) => h('td', { class: right(i) }, v)))))));
}

export function askTab(ctx, ui) {
  const st = ui.state.ask || (ui.state.ask = { draft: '', log: [] });
  const root = h('div', { class: 'stack loose' });
  const log = h('div', { class: 'stack', role: 'log', 'aria-live': 'polite', 'aria-label': 'Answers' });

  const input = h('input', { class: 'input dk-ask-in', type: 'text', maxlength: '400', autocomplete: 'off', enterkeyhint: 'send', spellcheck: 'false', 'aria-label': 'Your question', placeholder: 'Ask about your portfolio, like “What if the market falls 20%?”', value: st.draft });
  input.addEventListener('input', () => { st.draft = input.value; });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });

  function run(q) {
    const text = String(q == null ? input.value : q).trim().slice(0, 400);
    if (!text) { input.focus(); return; }
    let a;
    try { a = answer(text, inputsOf(ctx)); } catch (e) { a = { intent: 'error', headline: 'Something went wrong while working that out.', lines: [String((e && e.message) || e)], notes: [], follow: EXAMPLES.slice(0, 3), link: null, table: null, tone: null }; }
    st.log.unshift({ q: text, a, at: Date.now() });
    if (st.log.length > KEEP) st.log.length = KEEP;
    st.draft = ''; input.value = '';
    paintLog();
  }

  const open = link => {
    if (link.tab) ui.go(link.tab);
  };

  function entry(e) {
    const a = e.a;
    const follow = (a.follow || []).slice(0, 6);
    return h('section', { class: 'card dk-ask-card' },
      h('div', { class: 'card-h' }, h('div', { class: 'dk-ask-q' }, e.q), h('span', { class: 'muted fs-xs nowrap' }, clock(e.at))),
      h('div', { class: 'card-b' }, h('div', { class: ['dk-ans', a.tone && 'tone-' + a.tone] },
        h('p', { class: 'dk-ans-h' }, a.headline),
        a.lines && a.lines.length ? h('ul', { class: 'dk-ans-l' }, ...a.lines.map(l => h('li', null, l))) : null,
        tableOf(a.table),
        ...(a.notes || []).map(n => h('p', { class: 'muted fs-sm dk-note' }, n)),
        a.link ? h('div', { class: 'row wrap' }, a.link.route
          ? h('a', { class: 'btn sm', ...linkProps(a.link.route) }, a.link.label, icon('right'))
          : h('button', { class: 'btn sm', type: 'button', onclick: () => open(a.link) }, a.link.label, icon('right'))) : null,
        follow.length ? h('div', { class: 'dk-ans-f' }, h('span', { class: 'muted fs-xs' }, 'Ask next'), ...follow.map(f => h('button', { class: 'dk-q', type: 'button', onclick: () => run(f) }, f))) : null)));
  }

  function paintLog() {
    replace(log, ...(st.log.length ? st.log.map(entry) : [h('p', { class: 'muted fs-sm' }, 'Your answers appear here, newest first. They are not saved: closing the page clears them.')]));
    clear.hidden = !st.log.length;
  }
  const clear = h('button', { class: 'btn ghost', type: 'button', onclick: () => { st.log = []; paintLog(); } }, 'Clear answers');
  const copy = h('button', { class: 'btn', type: 'button', title: 'Copies your holdings, risk figures and limits as plain text, to paste into an AI assistant of your choice together with a question', onclick: async () => {
    let text = '';
    try { text = summaryText(inputsOf(ctx)); } catch { text = ''; }
    toast(text && (await copyText(text)) ? 'Summary copied. It lists your holdings, so paste it only where you are happy to share them.' : 'Could not copy the summary.', 4200);
  } }, icon('copy'), 'Copy a summary for another AI');

  root.append(
    sectionTitle('Ask about your portfolio', null, 'Ask in plain words: how risky it is, what a crash would do, whether a trade breaks your limits, why it moved, what needs a look.'),
    banner('info', h('b', null, 'This is not an AI model. '), 'It matches your question to one of the Desk’s own calculations, so the numbers are the same ones the other tabs show, and it says so when it does not understand. Nothing you type leaves your browser.'),
    h('form', { class: 'dk-ask-form', onsubmit: e => { e.preventDefault(); run(); } }, input, h('button', { class: 'btn primary', type: 'submit' }, 'Ask')),
    h('div', { class: 'dk-qs', role: 'group', 'aria-label': 'Example questions' }, ...EXAMPLES.map(q => h('button', { class: 'dk-q', type: 'button', onclick: () => run(q) }, q))),
    log,
    h('div', { class: 'row wrap' }, copy, clear));
  paintLog();
  return root;
}
