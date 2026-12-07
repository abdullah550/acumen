/* Reading a question in plain English: which numbers, shares, sectors, periods and shocks it mentions, and which of the Desk's calculations it is asking for.
   There is no language model here and no network: patterns, and a score for each kind of question, so the same question always gets the same answer and every
   answer is a calculation the Desk can show. When nothing scores well the assistant says it did not understand instead of guessing. Pure functions. */

/* ------------------------------------------------------------------ text */
/* Lower case, one space between words, thousands separators and a few spellings made uniform ("KSE-100" and "kse 100" both become "kse"). */
export const norm = q => ' ' + String(q == null ? '' : q).toLowerCase()
  .replace(/[’‘`´]/g, "'")
  .replace(/[−–—]/g, '-')
  .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  .replace(/\bkse[- ]?100\b/g, 'kse')
  .replace(/\busd ?[/-] ?pkr\b|\busdpkr\b/g, 'usdpkr')
  .replace(/[^a-z0-9%.\-+&/@' ]+/g, ' ')
  .replace(/\s+/g, ' ').trim() + ' ';

const MULT = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, b: 1e9, bn: 1e9, billion: 1e9 };
const PCT = new Set(['%', 'percent', 'pct', 'per cent']);
const BPS = new Set(['bps', 'basis point', 'basis points']);

/* Every number in the text with its unit: { v (units applied: "2 lakh" is 200000, "300 bps" is 3), unit, pct, money, i (position), end }. */
export function numbers(t) {
  const out = [];
  const re = /(^|[^a-z0-9.])([-+]?)(\d+(?:\.\d+)?|\.\d+)\s*(per cent|percent|pct|%|thousand|million|billion|lakhs?|lacs?|crores?|basis points?|bps|points?|pts?|pp|mn|bn|cr|k|m|b)?(?![a-z0-9])/g;
  let m;
  while ((m = re.exec(t))) {
    const unit = m[4] || '';
    let v = Number(m[3]);
    if (m[2] === '-') v = -v;
    const mult = MULT[unit] || 1;
    const bps = BPS.has(unit);
    out.push({ v: bps ? v / 100 : v * mult, unit, pct: PCT.has(unit), bps, money: mult >= 1e3 && !bps, pts: /^(points?|pts?|pp)$/.test(unit), i: m.index + m[1].length, end: re.lastIndex });
  }
  return out;
}

/* ------------------------------------------------------------------ shares */
/* Words that are also share symbols (PACE, POWER, LUCK ...) or stand for the exchange itself: only taken as a share when typed in capitals. */
const NOT_A_SYMBOL = new Set(['pace', 'power', 'luck', 'image', 'loads', 'merit', 'unity', 'waves', 'tele', 'liven', 'faith', 'psx', 'kse', 'all', 'any', 'one', 'top', 'now', 'bank']);
const BEFORE = new Set(['buy', 'sell', 'of', 'in', 'about', 'on', 'my', 'add', 'trim', 'exit', 'hold', 'for', 'into', 'and', 'vs', 'than', 'like', 'with']);
const LEGAL = new Set(['limited', 'ltd', 'company', 'co', 'corporation', 'corp', 'inc', 'plc', 'the', 'of', 'and', 'pvt', 'private', 'public', '&']);
const SKIP_FIRST = new Set(['systems', 'pakistan', 'national', 'general', 'international', 'united', 'first', 'habib', 'silk', 'power', 'image', 'faith', 'oil', 'gas']);
const nameIndex = new WeakMap();

function names(model) {
  if (nameIndex.has(model)) return nameIndex.get(model);
  const full = new Map(); const first = new Map();
  const add = (map, k, sym) => { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(sym); };
  for (const s of model.R.shares) {
    const words = norm(s.name).trim().split(' ').filter(w => w && !LEGAL.has(w));
    if (!words.length) continue;
    const phrase = words.join(' ');
    if (phrase.length >= 5) add(full, phrase, s.sym);
    if (words[0].length >= 5 && !SKIP_FIRST.has(words[0]) && !NOT_A_SYMBOL.has(words[0])) add(first, words[0], s.sym);
  }
  const keys = [];
  for (const [k, set] of full) if (set.size === 1) keys.push({ k, sym: [...set][0], n: k.split(' ').length });
  for (const [k, set] of first) if (set.size === 1 && !full.has(k)) keys.push({ k, sym: [...set][0], n: 1 });
  keys.sort((a, b) => b.k.length - a.k.length);
  const idx = { keys };
  nameIndex.set(model, idx);
  return idx;
}

/* The shares a question mentions, in the order it mentions them: by symbol (typed any way for the longer symbols; the short and the word-like ones need
   capitals or to be held), then by company name ("lucky cement"). */
export function findSymbols(q, model, held = new Set()) {
  const found = []; const seen = new Set();
  const toks = [...String(q || '').matchAll(/[A-Za-z0-9&]+/g)];
  toks.forEach((m, k) => {
    const tok = m[0]; const up = tok.toUpperCase();
    if (seen.has(up) || !(model.bySym.has(up) || held.has(up)) || /^\d+$/.test(tok) || up === 'PSX') return;
    const caps = tok === up; const low = tok.toLowerCase();
    if (NOT_A_SYMBOL.has(low) && !(caps && tok.length >= 2)) return;
    if (tok.length <= 3 && !caps && !held.has(up)) {
      const prev = k > 0 ? toks[k - 1][0].toLowerCase() : '';
      if (!(BEFORE.has(prev) || /^\d/.test(prev))) return;
    }
    seen.add(up); found.push({ sym: up, at: m.index });
  });
  const tn = ' ' + norm(q).replace(/ and /g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  for (const { k, sym } of names(model).keys) {
    if (seen.has(sym)) continue;
    const at = tn.indexOf(' ' + k + ' ');
    if (at < 0) continue;
    seen.add(sym); found.push({ sym, at: 1e6 + at });
  }
  return found.sort((a, b) => a.at - b.at).map(f => f.sym);
}

/* ------------------------------------------------------------------ sectors */
const SECTOR_WORDS = [
  [/\bbank(?:s|ing)?\b/, /^commercial banks/i], [/\b(?:oil|gas|energy|e&p|exploration)\b/, /oil|gas/i], [/\b(?:power|electric\w*|utilit\w+)\b/, /power/i],
  [/\bcement\b/, /cement/i], [/\bfertili[sz]er\w*\b/, /fertili/i], [/\b(?:pharma\w*|medicines?|drugs?)\b/, /pharma/i], [/\btextiles?\b|\bspinning\b|\bweaving\b/, /textile/i],
  [/\b(?:tech\w*|software|telecom\w*|it)\b/, /technology|communication/i], [/\b(?:autos?|automobiles?|cars|vehicles?)\b/, /automobile/i], [/\binsurance\b/, /insurance/i],
  [/\bsugar\b/, /sugar/i], [/\bfoods?\b/, /food/i], [/\bchemicals?\b/, /chemical/i], [/\brefiner\w*\b/, /refinery/i], [/\b(?:steel|engineering|iron)\b/, /engineering/i],
  [/\b(?:paper|packaging)\b/, /paper/i], [/\b(?:glass|ceramics?)\b/, /glass/i], [/\bcables?\b/, /cable/i], [/\b(?:reits?|real estate|property)\b/, /real estate/i],
  [/\b(?:investment banks?|securities|brokerage)\b/, /inv\./i], [/\bmodarabas?\b/, /modaraba/i], [/\bleather\b/, /leather/i], [/\b(?:transport\w*|airlines?|shipping)\b/, /transport/i],
];

/* The sector names (as the model spells them) that the text refers to. */
export function findSectors(t, model) {
  const all = [...new Set(model.R.shares.map(s => s.sec))];
  const out = new Set();
  for (const [re, sec] of SECTOR_WORDS) if (re.test(t)) for (const s of all) if (sec.test(s)) out.add(s);
  for (const s of all) if (t.includes(' ' + s.toLowerCase() + ' ')) out.add(s);
  return [...out];
}

/* ------------------------------------------------------------------ periods */
/* A window of the model ('1d' ... '1y'), 'since' for since the holdings were bought, or null. */
export function findWindow(t) {
  if (/\b(?:since (?:i|we) (?:bought|purchased|invested|started|got in|entered)|since (?:purchase|buying|cost|inception|then)|since buying|all[- ]time|lifetime|overall|in total|total (?:gain|return|profit|loss|p ?& ?l)|on cost|vs\.? cost|against cost|what i paid)\b/.test(t)) return 'since';
  if (/\b(?:ytd|year[- ]to[- ]date|this year|so far this year|since (?:the )?(?:start|beginning) of (?:the )?year|since january)\b/.test(t)) return 'ytd';
  const n = /\b(?:past|last|previous|over the (?:past|last)|in the (?:past|last)) (\d+) (day|week|month|year)s?\b/.exec(t);
  if (n) { const d = Number(n[1]) * ({ day: 1, week: 7, month: 30, year: 365 })[n[2]]; return d <= 2 ? '1d' : d <= 9 ? '1w' : d <= 45 ? '1m' : d <= 120 ? '3m' : d <= 240 ? '6m' : '1y'; }
  if (/\b(?:last year|past year|previous year|12 months|twelve months|1 year|one year|a year|annual(?:ly)? (?:return|performance|gain))\b/.test(t)) return '1y';
  if (/\b(?:6 months|six months|half[- ]year|half a year|6m)\b/.test(t)) return '6m';
  if (/\b(?:3 months|three months|quarter|quarterly|3m|90 days)\b/.test(t)) return '3m';
  if (/\b(?:this month|last month|past month|previous month|1 month|one month|30 days|a month|monthly|4 weeks|four weeks|21 days|1m)\b/.test(t)) return '1m';
  if (/\b(?:this week|last week|past week|previous week|1 week|one week|7 days|5 days|a week|weekly|1w)\b/.test(t)) return '1w';
  if (/\b(?:today|yesterday|this morning|tonight|1 day|one day|past day|last day|daily|1d|just now)\b/.test(t)) return '1d';
  return null;
}

/* How many trading days a loss question is about, or null. */
export function findHorizon(t, td = 250) {
  const n = /\b(?:in|over|within|for|next|past|the next) (\d+) (day|week|month|year)s?\b/.exec(t);
  if (n) return Math.max(1, Math.round(Number(n[1]) * ({ day: 1, week: 5, month: 21, year: td })[n[2]]));
  if (/\b(?:tomorrow|overnight|a day|one day|1 day|next day|single day|daily|today|worst day)\b/.test(t)) return 1;
  if (/\b(?:a week|one week|1 week|next week|this week|weekly|worst week)\b/.test(t)) return 5;
  if (/\b(?:a month|one month|1 month|next month|this month|monthly|worst month)\b/.test(t)) return 21;
  if (/\b(?:a quarter|three months|3 months|quarter|quarterly)\b/.test(t)) return 63;
  if (/\b(?:a year|one year|1 year|next year|this year|yearly|annual)\b/.test(t)) return td;
  return null;
}

/* ------------------------------------------------------------------ shocks */
const NEG = /\b(?:fall\w*|fell|drop\w*|declin\w*|crash\w*|plung\w*|tumbl\w*|slump\w*|sink\w*|sank|dip\w*|down|lose|loses|losing|lost|lower|slid\w*|tank\w*|collaps\w*|weaken\w*|devalu\w*|depreciat\w*|cuts?|eas(?:e|es|ing)|decreas\w*|reduc\w*|shrink\w*|minus|negative|loss|correction|sell-?off)\b/;
const POS = /\b(?:rise\w*|rose|rising|rall\w*|jump\w*|surg\w*|gain\w*|up|climb\w*|increas\w*|hik\w*|rais\w*|strength\w*|boom\w*|apprecia\w*|spik\w*|soar\w*|higher|plus|positive|recover\w*|bounc\w*)\b/;
const HYPO = /\b(?:if|what if|what happens|what would|what will|suppose|supposing|assum\w+|scenario|stress\w*|shock\w*|were to|imagine|in case|crash\w*|collaps\w+|sell-?off|correction|recession|bear market|devaluation|stagflation|rally|meltdown|panic)\b/;
const NAMED = [
  [/\bstagflation\b/, 'stag'], [/\b(?:currency|rupee) (?:crisis|collapse)|devaluation crisis\b/, 'pkr25'],
  [/\b(?:rupee slide|rupee depreciation|currency (?:shock|slide|devaluation)|devaluation|rupee devaluation)\b/, 'pkr10'],
  [/\b(?:rate shock|rate hikes?|interest rate shock|monetary tightening|tightening)\b/, 'rate3'], [/\b(?:rate cuts?|monetary easing|easing cycle)\b/, 'rate-3'],
  [/\bbear market\b/, 'crash20'], [/\b(?:crash\w*|collaps\w+|meltdown|black swan|panic)\b/, 'crash35'],
  [/\b(?:sell-?off|correction|pullback)\b/, 'crash10'], [/\b(?:relief )?rally|bull run\b/, 'rally'],
];
const DEFAULT = { mkt: -10, fx: 10, rate: 3 };

/* The shock a question describes: { mkt, fx, rate } (any may be absent), `preset` when it is one of the named scenarios, `assumed` for the drivers whose size was not
   given. The market is the KSE-100 in percent, fx the change in USD/PKR in percent (a falling rupee is a rising USD/PKR), rate the policy rate in points. */
export function parseScenario(t) {
  const hypo = HYPO.test(t);
  const out = {}; const assumed = [];
  const clauses = t.split(/\b(?:and|while|plus|with|along with|together with|but|then|also|when|as|after|because|if|whereas)\b|[,;]/).map(s => s.trim()).filter(Boolean);
  for (const c of clauses) {
    const sub = /\b(?:interest|policy rate|discount rate|sbp|rates?|kibor|monetary|tightening)\b/.test(c) ? 'rate'
      : /\b(?:rupee|pkr|usdpkr|usd|dollar|currency|currencies|devalu\w+|depreciat\w+|exchange rate|fx|forex)\b/.test(c) ? 'fx'
      : /\b(?:kse|market|index|bourse|stocks|equities|bear market|sell-?off|correction|crash\w*)\b/.test(c) ? 'mkt' : null;
    if (!sub || sub in out) continue;
    const nums = numbers(c).filter(n => !n.money || n.unit === 'k');
    const neg = NEG.test(c); const pos = POS.test(c);
    const dir = neg && pos ? (c.search(NEG) < c.search(POS) ? -1 : 1) : neg ? -1 : pos ? 1 : 0;
    const n = nums.find(x => x.pct || x.pts || x.bps) || nums[0];
    if (!n && !hypo) continue;
    if (!n && !dir && sub !== 'mkt') continue;
    let size = n ? Math.abs(n.v) : null;
    if (sub === 'rate' && n && !n.bps && !n.pts && !n.pct && size >= 25) size /= 100;
    if (sub === 'fx') {
      const dollar = /\b(?:usdpkr|usd|dollar)\b/.test(c) && !/\brupee\b/.test(c);
      const up = dollar ? dir >= 0 : dir <= 0; // a falling rupee is a rising dollar
      out.fx = (size == null ? DEFAULT.fx : size) * (up ? 1 : -1);
    } else if (sub === 'rate') out.rate = (size == null ? DEFAULT.rate : size) * (dir < 0 ? -1 : 1);
    else out.mkt = (size == null ? Math.abs(DEFAULT.mkt) : size) * (dir > 0 ? 1 : -1);
    if (size == null) assumed.push(sub);
  }
  const keys = Object.keys(out);
  if (!keys.length) {
    if (!hypo) return null;
    const hit = NAMED.find(([re]) => re.test(t));
    return hit ? { preset: hit[1], assumed: [] } : null;
  }
  return { ...out, assumed, preset: null };
}

/* "What if OGDC falls 30%?": a move in one share. */
export function parseShareShock(t, syms) {
  if (!syms.length) return null;
  const n = numbers(t).find(x => x.pct);
  if (!n || !(NEG.test(t) || POS.test(t)) || !(HYPO.test(t) || /\b(?:how bad|how much|what)\b/.test(t))) return null;
  const neg = NEG.test(t); const pos = POS.test(t);
  const dir = neg && pos ? (t.search(NEG) < t.search(POS) ? -1 : 1) : pos ? 1 : -1;
  return { sym: syms[0], pct: Math.abs(n.v) * dir };
}

/* ------------------------------------------------------------------ a trade */
export const BUY = /\b(?:buy|buying|bought|purchas\w*|add(?:ing)?|accumulat\w*|top(?:ping)? up|go(?:ing)? long|invest\w*(?: \S+){0,2} (?:in|into)|put\w* (?:\S+ ){0,3}(?:in|into)|spend\w* (?:\S+ ){0,3}(?:on|in)|increase my|pick up|load up)\b/;
export const SELL = /\b(?:sell|selling|sold|dump\w*|exit\w*|trim\w*|liquidat\w*|offload\w*|unload\w*|get(?:ting)? out of|cut(?:ting)? my|reduc\w+ my|lighten|book(?:ing)? (?:profit|loss)|square off|close (?:my|the) position)\b/;

/* Side, quantity, price, amount of money, or a share of the position, for the first share named. Each number is read by what is around it:
   "at 120" is a price, "stop at 95" a stop, "2 lakh" or "rs 50000" or "worth" money, and a plain number next to "shares", the symbol or the verb a quantity. */
export function parseTrade(t, sym) {
  const s = String(sym || '').toLowerCase();
  const b = t.search(BUY); const sl = t.search(SELL);
  const side = b < 0 && sl < 0 ? null : sl < 0 ? 'buy' : b < 0 ? 'sell' : (sl < b ? 'sell' : 'buy');
  const out = { side, qty: null, price: null, amount: null, all: false, half: false, frac: null };
  if (!s) return out;
  const symAfter = new RegExp(`^(?:of\\s+)?(?:my\\s+|the\\s+)?${s}\\b`);
  const weak = []; const moneyVerb = /\b(?:invest\w*|put\w*|spend\w*|deploy\w*|allocat\w*)\b/.test(t);
  for (const n of numbers(t)) {
    if (n.pct || n.pts) continue;
    const before = t.slice(0, n.i).trimEnd(); const after = t.slice(n.end).trimStart();
    if (/\bstop(?: ?loss)?(?: (?:at|of|price|level|is))?$/.test(before)) continue;
    if (/(?:\bat|@|\bprice(?: of| is)?|\baround|\bnear|\blimit)(?: (?:rs\.?|pkr))?$/.test(before) && out.price == null) { out.price = n.v; continue; }
    if ((n.money && !/^(?:shares?|stocks?|units?|lots?)\b/.test(after)) || (moneyVerb && !/^(?:shares?|stocks?|units?|lots?)\b/.test(after) && n.v >= 100) || /(?:^|\s)(?:rs\.?|pkr|rupees?)$/.test(before) || /^(?:worth\b|rs\b|pkr\b|rupees?\b)/.test(after)) { if (out.amount == null && n.v > 0) out.amount = n.v; continue; }
    if (out.qty == null && (/^(?:shares?|stocks?|units?|lots?)\b/.test(after) || symAfter.test(after) || /\b(?:buy|sell|add|purchase|trim|dump|exit|sold|bought|buying|selling|adding)$/.test(before))) { out.qty = Math.floor(n.v); continue; }
    if (Number.isInteger(n.v) && n.v >= 1) weak.push(n.v);
  }
  if (out.qty == null && out.amount == null && weak.length) out.qty = Math.floor(weak[0]);
  if (/\b(?:all|everything|entire|whole|full|complete)\b/.test(t) && side === 'sell') out.all = true;
  if (/\bhalf\b/.test(t)) out.half = true;
  const m = /(\d+(?:\.\d+)?)\s*(?:%|percent)\s*of\s+(?:my\s+|the\s+)?(?:position|holding|stake|shares?|[a-z0-9]+)/.exec(t);
  if (m && side === 'sell') out.frac = Number(m[1]) / 100;
  else if (/\b(?:a third|one third)\b/.test(t)) out.frac = 1 / 3;
  else if (/\b(?:a quarter|one quarter)\b/.test(t)) out.frac = 0.25;
  return out;
}

/* A stop price, or a stop as a percent below the entry, and the part of the portfolio the person will risk on it. */
export function parseStop(t) {
  const out = { stop: null, stopPct: null, riskPct: null };
  let m = /\bstop(?: ?loss)?(?: (?:at|of|price|level|is))?\s*(?:rs\.?|pkr)?\s*(\d+(?:\.\d+)?)(?!\s*%)/.exec(t);
  if (m) out.stop = Number(m[1]);
  m = /(\d+(?:\.\d+)?)\s*%\s*(?:stop|below)|\bstop (?:of |at )?(\d+(?:\.\d+)?)\s*%/.exec(t);
  if (m) out.stopPct = Number(m[1] != null ? m[1] : m[2]);
  m = /\b(?:risk(?:ing)?|lose|losing|willing to lose|max(?:imum)? loss(?: of)?)\s*(?:only |about |around |at most |up to )?(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%\s*(?:risk|of (?:my )?(?:portfolio|capital|account))/.exec(t);
  if (m) out.riskPct = Number(m[1] != null ? m[1] : m[2]);
  return out;
}

/* ------------------------------------------------------------------ terms */
export const TERMS = [
  { id: 'var', re: /\b(?:value at risk|var|expected shortfall|es95|cvar)\b/ },
  { id: 'beta', re: /\bbeta\b/ },
  { id: 'vol', re: /\bvolatilit\w*\b/ },
  { id: 'corr', re: /\bcorrelat\w*\b/ },
  { id: 'stress', re: /\bstress[- ]?tests?\b|\bscenario analysis\b/ },
  { id: 'reverse', re: /\breverse stress\w*\b/ },
  { id: 'attribution', re: /\b(?:attribution|brinson)\b/ },
  { id: 'optimizer', re: /\b(?:min(?:imum)?[- ]?variance|risk parity|inverse[- ]vol\w*|optimi[sz]er|optimi[sz]ation)\b/ },
  { id: 'diversification', re: /\b(?:diversification|effective number|effective n)\b/ },
  { id: 'liquidity', re: /\b(?:days to sell|participation|adv|average daily (?:volume|value)|liquidity)\b/ },
  { id: 'drawdown', re: /\bdrawdown\b/ },
  { id: 'exdate', re: /\b(?:ex[- ]?date|ex[- ]?dividend|book closure|books? clos\w+)\b/ },
  { id: 'proxy', re: /\b(?:market proxy|benchmark)\b/ },
  { id: 'model', re: /\b(?:factor model|risk model|factors?)\b/ },
  { id: 'rate', re: /\b(?:policy rate|rate shock)\b/ },
];

/* ------------------------------------------------------------------ the question */
/* Everything the question mentions. `ctx` is { model, held: Set of symbols }. */
export function entities(q, { model, held = new Set() }) {
  const t = norm(q);
  const words = t.trim() ? t.trim().split(' ').length : 0;
  const syms = findSymbols(q, model, held);
  const nums = numbers(t);
  const REPLAYS = /\b(?:worst (?:past |historical |previous )?(?:periods?|weeks?|months?|days?|episodes?)|historical (?:crash\w*|stress\w*|scenarios?|episodes?)|replay\w*|past crash\w*|backtest\w*|history repeat\w*|happened before|in the past|previous crash\w*)\b/;
  const reverse = /\b(?:what would it take|what does it take|what(?:'s| is) it going to take|how (?:big|large|far|deep|bad|much (?:of a )?(?:fall|drop|decline|move|crash|shock))\b[^?]{0,40}\b(?:would|will|to)\b[^?]{0,30}\b(?:cost|lose|wipe|cause|hurt|take)|wipe out|wipe off|break[- ]?even|reverse stress\w*|need(?:s|ed)? to (?:fall|drop|decline|crash|move|go down))\b/.test(t);
  const e = { q: String(q || ''), t, words, syms, nums, held: syms.filter(s => held.has(s)), reverse };
  e.win = findWindow(t);
  e.horizon = findHorizon(t, model.td);
  e.secs = findSectors(t, model);
  e.terms = TERMS.filter(x => x.re.test(t)).map(x => x.id);
  e.buy = BUY.test(t); e.sell = SELL.test(t);
  e.personal = /\b(?:my|mine|our|portfolio|holdings?|i|me)\b/.test(t);
  e.replay = REPLAYS.test(t);
  e.scen = reverse || e.replay ? null : parseScenario(t);
  e.shock = !e.scen && !reverse && !e.replay ? parseShareShock(t, syms) : null;
  e.trade = syms.length && (e.buy || e.sell) ? parseTrade(t, syms[0]) : null;
  e.stop = parseStop(t);
  const pn = nums.find(x => x.pct); const first = nums.find(x => !x.money);
  e.loss = reverse ? (pn ? Math.abs(pn.v) : first ? Math.abs(first.v) : null) : null;
  return e;
}

/* ------------------------------------------------------------------ which question is it */
/* A topic's score: its strongest pattern, plus a little for each further pattern that also matches. */
const W = (t, rules) => { const hit = rules.filter(([re]) => re.test(t)).map(r => r[1]).sort((a, b) => b - a); return hit.length ? hit[0] + 0.25 * hit.slice(1).reduce((a, b) => a + b, 0) : 0; };

export const INTENTS = ['help', 'trade', 'maxbuy', 'size', 'reverse', 'stress', 'replays', 'limits', 'reduce', 'riskcontrib', 'var', 'beta', 'diversify', 'risk', 'perf', 'bestworst', 'top', 'sector', 'radar', 'liquidity', 'cash', 'value', 'holdings', 'summary', 'market', 'explain', 'advice', 'position', 'thanks'];

export function classify(e) {
  const { t } = e; const syms = e.syms.length > 0; const qty = !!(e.trade && (e.trade.qty || e.trade.amount || e.trade.all || e.trade.half || e.trade.frac));
  const S = {};
  S.help = W(t, [[/\b(?:help|what can you|what do you do|how do you work|how does this work|what can i ask|examples?|capabilit\w*|commands?)\b/, 9], [/^ (?:hi|hello|hey|salam|assalam\S*|aoa|good (?:morning|evening|afternoon))\b/, e.words <= 4 ? 9 : 0]]);
  const hasStop = e.stop.stop != null || e.stop.stopPct != null || e.stop.riskPct != null;
  S.trade = e.trade && e.trade.side ? 9 + (qty ? 3 : -5) + (/\b(?:can|could|may|would|will) (?:i|it)\b|\bwhat if\b|\bif i\b|\bam i allowed\b/.test(t) ? 2 : 0) + (/\bhow (?:many|much)\b/.test(t) ? -4 : 0) - (hasStop ? 4 : 0) : 0;
  S.maxbuy = syms && !qty && !hasStop && e.buy && /\b(?:how many|how much|most|max(?:imum)?|largest|biggest|room|headroom|capacity|limit|can i (?:buy|add|hold|put))\b/.test(t) ? 10 : 0;
  S.size = syms && (/\b(?:position siz\w+|size (?:a |my |the )?position|how many shares[^?]{0,30}\bshould\b|stop[- ]?loss|stop|risking|risk(?:ing)? \d|risk (?:budget|per trade))\b/.test(t) || hasStop) ? 10 : 0;
  S.reverse = e.reverse ? 10 : 0;
  S.stress = (e.scen ? 10 : 0) + (e.shock ? 9 : 0) + W(t, [[/\b(?:stress\w*|scenarios?|crash\w*|shocks?|sell-?off|correction|bear market|recession|stagflation|devaluation|currency crisis|rate (?:hike|shock)|what if|what happens (?:if|when)|suppose|downturn)\b/, 5]]);
  S.replays = e.replay ? 10 : 0;
  S.limits = W(t, [[/\b(?:limits?|rules?|complian\w*|breach\w*|violat\w*|within|inside|allowed|permitted|exceed\w*|restrict\w*|mandate|guidelines?|over the limit|go over|broken|breaking)\b/, 6],
    [/\b(?:am i (?:within|over|inside|breaking|breaching|compliant|violating|in line)|any (?:breach\w*|violations?)|compliance (?:check|status)|check (?:my )?(?:limits|rules|compliance))\b/, 9],
    [/\b(?:position|sector|cash|risk|volatility|beta|liquidity) limits?\b|\b(?:position|sector|cash) (?:size )?(?:ok|okay|fine|too (?:big|large|high|low))\b/, 9],
    [/\b(?:max(?:imum)? (?:position|sector|single)|position limit|position size limit|how much cash (?:must|should|do i need to) (?:i )?keep|minimum cash|min cash|cash limit)\b/, 9]]);
  S.reduce = W(t, [[/\b(?:reduc\w+|lower|cut|decreas\w+|minimi[sz]\w+|limit|control|tame|lessen|trim|bring down)\b[^?]{0,20}\b(?:risk|volatility|losses|exposure|drawdown|var)\b/, 10],
    [/\b(?:safer|less risky|more stable|de-?risk\w*|hedg\w+|protect (?:my|the) (?:portfolio|money|capital)|sleep better)\b/, 9],
    [/\b(?:optimi[sz]e|optimi[sz]ation|rebalanc\w*|improve (?:my|the)|better portfolio|fix my|what should i (?:do|change|sell|trim|fix)|what to (?:sell|trim|change|fix)|what (?:can|should) i do about|how (?:do|can|should) i (?:diversif\w*|rebalanc\w*|improve|fix)|make my portfolio (?:better|safer|more)|restructur\w+)\b/, 9]]);
  S.riskcontrib = W(t, [[/\b(?:adds?|brings?|carr(?:y|ies)|creates?|has|have|gives?|takes?|causes?) (?:me )?(?:the )?(?:most|biggest|largest|highest) (?:of )?(?:the )?(?:risk|volatility)\b/, 10], [/\b(?:riskiest|most risky|biggest risk|largest risk|main risk|highest risk|risk contribut\w+|contribut\w+ (?:most )?to (?:my |the |portfolio )?(?:risk|volatility)|where (?:does|is) my risk|risk comes? from|source of (?:my )?risk|drives? (?:my )?risk|driving (?:my )?risk|most dangerous|risk (?:budget|breakdown|decomposition)|what makes my portfolio risky)\b/, 10]]);
  S.var = W(t, [[/\b(?:value at risk|var|expected shortfall|es95|cvar)\b/, 9], [/\bhow much (?:can|could|might|will|would|do) i (?:lose|drop|fall|stand to lose)\b/, 9], [/\b(?:most|max(?:imum)?|biggest|worst) (?:that )?(?:i|we) (?:could|can|might|would|will) (?:lose|drop)\b|\bworst (?:that )?(?:could|can|might) happen\b|\bhow (?:much|far) (?:could|can|might|would|will) (?:my portfolio|it|my money|my stocks|my holdings) (?:lose|fall|drop|go down)\b/, 9],
    [/\b(?:worst[- ]case|downside|bad (?:day|week|month)|worst (?:day|week|month)|max(?:imum)? (?:loss|drawdown)|potential loss|stand to lose|what (?:could|can) go wrong|how bad (?:could|can))\b/, 8]]);
  S.beta = W(t, [[/\bbeta\b/, 10], [/\b(?:sensitiv\w+\b[^?]{0,12}\bto (?:the )?(?:market|kse)|how much (?:does|do) my (?:portfolio|stocks|holdings) move|move with (?:the )?(?:market|kse)|follow (?:the )?(?:market|kse)|market exposure|market risk)\b/, 9]]);
  S.diversify = W(t, [[/\b(?:diversif\w*|concentrat\w*|correlat\w*|all my eggs|too many|too few|clustered?|move together|move as one|similar stocks|(?:too|very|so) (?:similar|alike|correlated|concentrated|clustered)|(?:similar|alike) to each other|overlap\w*|spread (?:out|across)|how spread)\b/, 8]]);
  S.risk = W(t, [[/\b(?:risk\w*|volatil\w*|swings?|dangerous|safe\w*|stable|stability)\b/, 5], [/\bhow (?:risky|volatile|safe|dangerous)\b/, 8], [/\bhow much risk\b/, 8], [/\b(?:my|portfolio|overall) risk\b/, 7]]);
  S.perf = W(t, [[/\bwhy\b[^?]{0,60}\b(?:portfolio|gain\w*|loss\w*|up|down|fall\w*|fell|drop\w*|rise|rose|rising|gone|went|chang\w*|mov\w*|los[et]\w*|made|make|earn\w*|profit\w*|negative|positive|red|green|performance)\b/, 9],
    [/\b(?:attribution|attribute\w*|what drove|what (?:caused|explains?|moved)|what contributed|contribut\w+ to (?:my )?(?:gain|loss|return|performance)|performance|how did (?:i|my portfolio|my holdings|my stocks) (?:do|perform)|how (?:has|have) my (?:portfolio|holdings|stocks)|returns?|beat the market|outperform\w*|underperform\w*|vs\.? (?:the )?(?:market|kse)|compared to the market|gain(?:s|ed)? or loss|profit or loss|p ?& ?l|pnl|am i (?:up|down|in profit|in loss|making|losing)|how much (?:have i|did i) (?:make|made|gain\w*|los[et]|earn\w*)|(?:beat|beating|beats|ahead of|behind|lagging|trailing) (?:the )?(?:market|kse|index|benchmark))\b/, 7],
    [/\b(?:since i bought|since purchase|since buying)\b/, 8], [/\bhow (?:is|has|did|was) my (?:portfolio|investments?|holdings) (?:doing|done|performed?|performing|been)\b/, e.win ? 8 : 0]]);
  S.bestworst = W(t, [[/\b(?:best|worst|top|biggest|largest|most)\b[^?]{0,15}\b(?:performers?|performing|winners?|losers?|gainers?|movers?|earners?|profit\w*|drag\w*|contributors?|losing|making money|losing money|loss(?:es)?|gains?)\b/, 9],
    [/\b(?:winners?|losers?|gainers?|laggards?)\b/, 9], [/\b(?:made|make|makes|earned?|earns?|gained?|lost|lose|losing|loses) (?:me )?(?:the )?most\b|\bmost (?:money|profit|gains?)\b/, 9], [/\b(?:best|worst) (?:stock|share|holding|position|investment|pick)s?\b(?! (?:to|for|in) )/, 9],
    [/\bwhich (?:stock|share|holding|position)s? (?:is|are|has|have) (?:my )?(?:making|losing|up|down|doing (?:the )?(?:best|worst)|best|worst)\b/, 9], [/\b(?:making|losing) (?:me )?(?:the )?most\b/, 9]]);
  S.top = W(t, [[/\b(?:biggest|largest|top|main|heaviest|bigger|larger|major|dominant) (?:single )?(?:position|holding|stock|share|bet|exposure|company)s?\b/, 9], [/\bwhat (?:is|are) my (?:biggest|largest|top)(?! sector)\b/, 7],
    [/\b(?:most|too much) (?:of my )?(?:money|portfolio|capital) (?:in|is in)\b/, 7], [/\bwhere is (?:most|the most) of my money\b/, 8], [/\bwhich (?:stock|share|holding|position|company)s? (?:is|has|makes up|takes up|accounts for|dominates)\b[^?]{0,25}\b(?:biggest|largest|most|top|main)\b|\b(?:biggest|largest|main|top|major) (?:part|chunk|piece|slice|portion) of my (?:portfolio|money|capital)\b/, 9], [/\bwhat (?:makes up|dominates) my portfolio\b/, 7]]);
  S.sector = W(t, [[/\b(?:biggest|largest|top|main|heaviest) sectors?\b/, 9], [/\bsectors?\b/, 7], [/\b(?:industr(?:y|ies)|allocation|breakdown|asset allocation|overweight|underweight|diversified across)\b/, 6], [/\bhow much am i in\b/, 6]]) + (e.secs.length && !e.trade ? 4 : 0);
  S.radar = W(t, [[/\b(?:alerts?|alarms?|attention|watch(?:list)?|unusual|abnormal|anything (?:new|odd|strange|wrong|unusual|happening|important)|news|announce\w*|earnings?|results?|dividends?|bonus|right shares?|board meetings?|ex[- ]?(?:date|dividend)|book closure|books? clos\w+|notif\w+|warnings?|flags?|heads[- ]?up|what changed|radar|spike)\b/, 7],
    [/\b(?:needs?|deserves?|requires?) (?:my |a )?(?:attention|look)|what should i (?:watch|look at|check|know)|anything (?:i should|to) (?:know|watch|worry)|should i worry|what(?:'s| is) (?:new|happening|going on)\b/, 9], [/\bvolume\b/, 4]]);
  S.liquidity = W(t, [[/\b(?:liquid\w*|illiquid\w*|days to (?:sell|exit|trade)|how (?:long|fast|quickly|easily)\b[^?]{0,30}\b(?:sell|exit|get out|liquidate|cash out)|exit (?:quickly|fast|easily)|sell (?:quickly|fast|everything|all)|get out (?:quickly|fast)|cash out|thin(?:ly)? traded|trading volume|capacity to sell)\b/, 9]]);
  S.cash = W(t, [[/\bcash\b/, 6], [/\b(?:dry powder|uninvested|idle money|spare money|free money|cash on hand)\b/, 8]]);
  S.value = W(t, [[/\b(?:worth|net worth|nav|net asset|total value|portfolio value|value of (?:my|the) (?:portfolio|holdings|investments?)|how much (?:money )?(?:do i have|have i got|am i (?:worth|holding))|how big is my portfolio|my balance|my wealth|total assets)\b/, 8]]);
  S.holdings = W(t, [[/\b(?:what (?:do|stocks|shares) (?:i|am i)|what am i (?:holding|invested in)|which (?:stocks|shares|companies) (?:do i|am i|i)|list (?:my|all)? ?(?:holdings|positions|stocks|shares)|show (?:me )?(?:my |all )?(?:holdings|positions|stocks|shares)|what(?:'s| is) in my (?:portfolio|account|book)|what do i own|what do i hold)\b/, 8],
    [/\bhow many (?:different )?(?:stocks|shares|holdings|positions|companies)(?! of)\b/, 8], [/\bmy (?:holdings|positions|stocks)\b/, 6]]);
  S.summary = W(t, [[/\b(?:overview|summary|summari[sz]e|at a glance|snapshot|brief me|catch me up|status|dashboard)\b/, 6], [/\bhow(?:'s| is| are| am| was) (?:my |the )?(?:portfolio|book|investments?|holdings|money|account|stocks)\b/, 6], [/\b(?:quick|daily|short|full|brief|latest) (?:update|report|check|look)\b|\bportfolio (?:report|update|check)\b|\b(?:give me|any|got) (?:an? )?update\b/, 6], [/\bhow am i doing\b/, 7], [/\bhow (?:are )?(?:things|we) (?:going|looking)\b/, 5]]);
  S.market = W(t, [[/\b(?:market|kse|index|psx|bourse|stock exchange|benchmark)\b/, 4], [/\b(?:how(?:'s| is| are| was)|where(?:'s| is)|what(?:'s| is)|level|trading|doing|outlook|today|direction|up or down|closing|close)\b/, 2]]) + (/\b(?:market|kse|index|psx|bourse|benchmark)\b/.test(t) && !e.personal ? 4 : 0);
  const term = e.terms.length > 0 && (!e.personal || /\b(?:mean|means|explain|define|definition|stands for|meaning)\b/.test(t));
  S.explain = term && /\b(?:what(?:'s| is| are| does| do)|explain|define|definition|meaning|mean|means|stands for|tell me about|how does|how do)\b/.test(t) ? 11 : 0;
  S.advice = W(t, [[/\bshould i (?:buy|sell|hold|invest|add|exit|trim|dump|keep|switch|short)\b/, 9], [/\b(?:good|great|smart|safe|bad) (?:buy|investment|pick|bet|time to (?:buy|sell|invest))\b|\bworth (?:buying|selling|holding)\b|\bwhen (?:should|do) i (?:buy|sell|exit)\b/, 11],
    [/\b(?:predict\w*|forecast\w*|tips?|best (?:stocks?|shares?|picks?|investments?)(?: to| for| in| now| today| right now)|which (?:stock|share)s? (?:to|should i) buy|what (?:should|to) (?:i )?(?:buy|invest in)|good stocks?|multibagger\w*|hot stocks?|will (?:\w+ ){0,3}(?:go up|rise|fall|drop|crash|rally|double|moon|recover)|going to (?:go up|rise|fall|crash|rally)|next big|worth buying|undervalued|recommend\w*|suggest\w* (?:a |some )?(?:stock|share|buy))\b/, 9]]);
  S.position = syms && !e.trade && !e.shock && !S.size && !S.maxbuy ? 5 + (e.held.length ? 1 : 0) : 0;
  S.thanks = e.words <= 4 ? W(t, [[/^ (?:thanks?|thank you|thx|ty|shukriya|jazak\w*|ok(?:ay)?|cool|great|nice|got it|good|fine|perfect|awesome)\b/, 9]]) : 0;
  const ranked = INTENTS.map((id, i) => ({ id, score: S[id] || 0, i })).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i);
  return ranked;
}

const POSITIONAL = new Set(['risk', 'var', 'beta', 'riskcontrib', 'diversify', 'liquidity', 'perf', 'bestworst', 'top', 'value', 'cash', 'holdings', 'summary', 'sector']);

/* The best reading of a question, with the runner-up when it is close and of a different kind. */
export function understand(q, ctx) {
  const e = entities(q, ctx);
  const ranked = classify(e);
  const best = ranked[0];
  if (!e.words || !best || best.score < 4) return { e, intent: 'unknown', ranked };
  // a question about one named share (how risky is it, how liquid, how did it do) is answered about that share
  const intent = e.syms.length && POSITIONAL.has(best.id) ? 'position' : best.id;
  return { e, intent, ranked, alt: ranked.find(r => r.id !== best.id && r.score >= best.score * 0.75) || null };
}
