/* Risk Radar: what deserves a look today, across the holdings. Every alert comes from a number on screen elsewhere in the Desk, and says which.
   Pure functions; the alert log that remembers when each alert first appeared lives with the book. */

export const SEV = { alert: 0, watch: 1, info: 2 };
export const KIND_LABEL = { limit: 'Limits', move: 'Price move', volume: 'Volume', volatility: 'Volatility', extreme: 'Price extreme', drawdown: 'Drawdown', price: 'Your price levels', loss: 'Loss on cost', cluster: 'Exposure', stale: 'Data and liquidity', market: 'Market', event: 'Company events' };

const sgn = x => (x > 0 ? '+' : '');
const fx1 = x => (Math.round(x * 10) / 10).toString();
const days = (iso, now) => Math.round((new Date(iso + 'T00:00:00Z') - new Date(now.slice(0, 10) + 'T00:00:00Z')) / 86400000);

/* `compliance`: the result of rules.evaluate. `alerts`: the person's price levels. `events`: company events from the model. */
export function buildAlerts({ model, pf, risk, compliance, levels = [], now, priceOf = () => null }) {
  const out = [];
  const push = a => out.push({ ...a, key: `${a.kind}:${a.sym || '*'}:${a.sub || ''}` });
  const P = pf.positions;

  for (const r of (compliance && compliance.results) || []) {
    if (r.status !== 'breach' && r.status !== 'warn') continue;
    const where = r.items && r.items.length ? ` (${r.items.slice(0, 3).map(i => i.label).join(', ')}${r.items.length > 3 ? ` and ${r.items.length - 3} more` : ''})` : '';
    push({ kind: 'limit', sub: r.id, sev: r.status === 'breach' ? 'alert' : 'watch', title: `${r.label}: ${r.status === 'breach' ? 'over the limit' : 'close to the limit'}`, detail: `Now ${fmtRule(r.value, r.unit)}, limit ${fmtRule(r.limit, r.unit)}${where}.`, to: 'rules' });
  }

  for (const p of P) {
    const g = p.s.sig || {};
    const w = p.w;
    if (Number.isFinite(g.z1) && Math.abs(g.z1) >= 2.5) {
      const big = Math.abs(g.z1) >= 3.5;
      const rv = Number.isFinite(p.s.ret && p.s.ret[0]) ? ` (${sgn(p.s.ret[0])}${fx1(p.s.ret[0])}% on the day)` : '';
      push({ kind: 'move', sym: p.sym, sev: big ? 'alert' : 'watch', title: `${p.sym} moved ${g.z1 > 0 ? 'up' : 'down'} ${fx1(Math.abs(g.z1))} times its usual daily swing${rv}`, detail: `A move this size is rare for ${p.sym}. It is ${fx1(w * 100)}% of the portfolio.`, to: 'overview', w });
    }
    if (Number.isFinite(g.rvol) && g.rvol >= 3) push({ kind: 'volume', sym: p.sym, sev: g.rvol >= 5 ? 'alert' : 'watch', title: `${p.sym} traded ${fx1(g.rvol)} times its normal volume`, detail: 'Unusual volume often comes with news or with large holders buying or selling.', to: 'overview', w });
    if (Number.isFinite(g.vr) && g.vr >= 1.8) push({ kind: 'volatility', sym: p.sym, sev: 'watch', title: `${p.sym} is ${fx1(g.vr)} times as volatile as its yearly average`, detail: 'Over the last 20 trading days, against the last year.', to: 'overview', w });
    if (g.lo === 1) push({ kind: 'extreme', sym: p.sym, sev: 'watch', title: `${p.sym} is at its 52-week low`, detail: Number.isFinite(g.dd) ? `${fx1(g.dd)}% below its 52-week high.` : '', to: 'overview', w });
    else if (g.hi === 1) push({ kind: 'extreme', sym: p.sym, sev: 'info', title: `${p.sym} is at its 52-week high`, detail: 'Strength, and a reminder to check the size of the position.', to: 'overview', w });
    if (Number.isFinite(g.dd) && g.dd <= -25 && g.lo !== 1) push({ kind: 'drawdown', sym: p.sym, sev: g.dd <= -40 ? 'alert' : 'watch', title: `${p.sym} is ${fx1(Math.abs(g.dd))}% below its 52-week high`, detail: 'A long way down from the recent peak.', to: 'overview', w });
    if (Number.isFinite(p.plPct) && p.plPct <= -20) push({ kind: 'loss', sym: p.sym, sev: p.plPct <= -35 ? 'alert' : 'watch', title: `${p.sym} is ${fx1(Math.abs(p.plPct))}% below what you paid`, detail: 'Decide on the reason you hold it now, not on the price you paid.', to: 'holdings', w });
    if (Number.isFinite(g.stale) && g.stale >= 5) push({ kind: 'stale', sym: p.sym, sub: 'stale', sev: 'watch', title: `${p.sym} has no price for ${g.stale} days`, detail: 'It may be halted or suspended; the value shown is the last known price.', to: 'holdings', w });
    else if (Number.isFinite(g.z0) && g.z0 >= 8) push({ kind: 'stale', sym: p.sym, sub: 'thin', sev: 'info', title: `${p.sym} did not trade on ${g.z0} of the last 20 days`, detail: 'A thinly traded share can be hard to sell at the price shown.', to: 'rules', w });
    for (const l of p.lots || []) if (Number.isFinite(l.stop) && l.stop > 0 && p.px <= l.stop) { push({ kind: 'price', sym: p.sym, sub: 'stop', sev: 'alert', title: `${p.sym} is at or below your stop of ${l.stop}`, detail: `Last price ${p.px}.`, to: 'holdings', w }); break; }
  }

  for (const lv of levels) {
    if (lv.muted) continue;
    const s = model.bySym.get(String(lv.sym).toUpperCase());
    const px = s ? (priceOf(s.id) ?? s.px) : null;
    if (!Number.isFinite(px) || !Number.isFinite(lv.px)) continue;
    const hit = lv.dir === 'above' ? px >= lv.px : px <= lv.px;
    if (hit) push({ kind: 'price', sym: lv.sym, sub: lv.id, sev: 'alert', title: `${lv.sym} is ${lv.dir === 'above' ? 'above' : 'below'} your level of ${lv.px}`, detail: `Last price ${px}${lv.note ? `. Your note: ${lv.note}` : ''}.`, to: 'radar' });
  }

  if (risk && risk.pairs) {
    for (const pr of risk.pairs) {
      if (pr.rho < 0.85) break;
      if (pr.wa + pr.wb >= 0.15) push({ kind: 'cluster', sym: `${pr.a}+${pr.b}`, sev: 'watch', title: `${pr.a} and ${pr.b} move almost as one (correlation ${fx1(pr.rho)})`, detail: `Together they are ${fx1((pr.wa + pr.wb) * 100)}% of the portfolio, which is closer to one bet than two.`, to: 'overview' });
    }
  }

  const m = model.R.market;
  if (Number.isFinite(m.vol_ratio) && m.vol_ratio >= 1.5) push({ kind: 'market', sym: 'KSE100', sub: 'vol', sev: 'watch', title: `The market is ${fx1(m.vol_ratio)} times as volatile as its yearly average`, detail: `Recent volatility ${fx1(m.vol_now)}% a year against ${fx1(m.vol_year)}% over the last year; the risk figures on the Overview already reflect it.`, to: 'overview' });
  if (Number.isFinite(m.dd_pct) && m.dd_pct <= -15) push({ kind: 'market', sym: 'KSE100', sub: 'dd', sev: 'info', title: `The KSE-100 is ${fx1(Math.abs(m.dd_pct))}% below its 52-week high`, detail: 'A weak market: check the stress tests for what a further fall would cost.', to: 'stress' });

  const held = new Set(P.map(p => p.sym));
  for (const ev of model.R.events || []) {
    if (!held.has(ev.sym) || !ev.date) continue;
    const d = days(ev.date, now);
    if (ev.kind === 'results' && d <= 0 && d >= -7) push({ kind: 'event', sym: ev.sym, sub: `res${ev.date}`, sev: 'watch', title: `${ev.sym} announced results (${ev.date})`, detail: ev.title || '', to: 'radar' });
    else if (ev.kind === 'board' && d >= 0 && d <= 14) push({ kind: 'event', sym: ev.sym, sub: `brd${ev.date}`, sev: d <= 3 ? 'watch' : 'info', title: `${ev.sym} board meeting ${d === 0 ? 'today' : `in ${d} day${d === 1 ? '' : 's'}`} (${ev.date})`, detail: ev.title || '', to: 'radar' });
    else if ((ev.kind === 'dividend' || ev.kind === 'bonus' || ev.kind === 'rights') && d >= 0 && d <= 10) push({ kind: 'event', sym: ev.sym, sub: `${ev.kind}${ev.date}`, sev: 'info', title: `${ev.sym} ${ev.kind} date ${d === 0 ? 'today' : `in ${d} day${d === 1 ? '' : 's'}`} (${ev.date})`, detail: ev.title || '', to: 'radar' });
  }

  out.sort((a, b) => SEV[a.sev] - SEV[b.sev] || (b.w || 0) - (a.w || 0) || a.key.localeCompare(b.key));
  return out;
}

export function fmtRule(v, unit) {
  if (!Number.isFinite(v)) return '—';
  if (unit === ' PKR') return v >= 1e6 ? `${fx1(v / 1e6)}M PKR` : `${Math.round(v).toLocaleString('en-US')} PKR`;
  if (unit === ' days') return `${fx1(v)} days`;
  if (unit === '%') return `${fx1(v)}%`;
  return fx1(v);
}

export function digest(alerts) {
  const d = { alert: 0, watch: 0, info: 0 };
  for (const a of alerts) d[a.sev]++;
  return d;
}
