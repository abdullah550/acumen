/* The Risk Desk's shared state: the risk model, the person's book, and everything computed from the two. Screens call `ctx.calc()` and get one
   cached result until the book or a price changes. Nothing here draws anything. */
import { D } from '../../lib/data.js';
import * as F from '../../lib/fmt.js';
import * as E from '../../lib/desk/engine.js';
import * as U from '../../lib/desk/rules.js';
import * as A from '../../lib/desk/radar.js';
import { Book } from '../../lib/desk/book.js';

export const pkr = (v, d = 0) => (F.isNum(v) ? F.money(v, 'PKR', { compactFrom: 1e7, d }) : F.NA);
export const pc = (v, d = 1) => (F.isNum(v) ? F.num(v, d) + '%' : F.NA);
export const spc = (v, d = 1) => (F.isNum(v) ? F.pct(v, d, { sign: true }) : F.NA);

export function makeCtx(R, rows) {
  const model = E.indexModel(R);
  const bySym = new Map();
  for (const r of rows || []) if (r.id && String(r.id).startsWith('PSX:')) bySym.set(r.sym, r);
  const priceOf = id => { const p = D.peek('prices'); const q = p && p.quotes && p.quotes[id]; return q && F.isNum(q[0]) && q[0] > 0 ? q[0] : null; };
  const env = { priceOf, rowOf: sym => bySym.get(sym) || null };
  let memo = null;
  const ctx = {
    R, model, rows, bySym, env, priceOf, Book,
    invalidate() { memo = null; },
    participationDefault: (R.defaults && R.defaults.liquidity && R.defaults.liquidity.participation_pct) || 20,
    calc() {
      if (memo) return memo;
      const b = Book.get();
      const now = new Date().toISOString();
      const pf = E.buildPortfolio(b.lots, b.cash, model, env);
      const rules = U.resolveLimits(R.defaults.rules, b.rules);
      const participation = Number(b.settings.participation) > 0 ? Number(b.settings.participation) : ctx.participationDefault;
      const risk = E.portfolioRisk(model, pf, { horizon: 1 });
      const compliance = U.evaluate({ model, pf, rules, participation, risk });
      const raw = A.buildAlerts({ model, pf, risk, compliance, levels: b.levels, now, priceOf });
      const firstSeen = Book.recordAlerts(raw, now);
      const today = now.slice(0, 10);
      memo = { pf, rules, participation, risk, compliance, alerts: raw.filter(a => !Book.isMuted(a.key, today)), muted: raw.filter(a => Book.isMuted(a.key, today)), firstSeen, now, today, b };
      return memo;
    },
  };
  return ctx;
}

/* A share's name for people: "OGDC · Oil & Gas Dev. Co." */
export const shareLabel = (model, sym) => { const s = model.bySym.get(sym); return s ? s.name : sym; };

export const STATUS = {
  ok: { tone: 'up', text: 'Within limit' },
  warn: { tone: 'warn', text: 'Close to limit' },
  breach: { tone: 'bad', text: 'Over limit' },
  off: { tone: 'outline', text: 'Switched off' },
};
