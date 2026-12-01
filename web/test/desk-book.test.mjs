import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
const { Book, parseHoldings, lotsFromJournal, sampleBook, cleanDate, normaliseLot } = await import('../src/lib/desk/book.js');
const { R } = await import('./desk-fixture.mjs');
const E = await import('../src/lib/desk/engine.js');

test('pasted holdings are read whatever the separator, with or without a header, and bad rows say what is wrong', () => {
  const csv = parseHoldings('symbol,quantity,average_cost,date\nogdc, 500, 118.5, 2025-03-12\nPSX:LUCK,100,"1,050.25",12/03/2025');
  assert.equal(csv.lots.length, 2);
  assert.deepEqual(csv.lots.map(l => [l.sym, l.qty, l.cost, l.date]), [['OGDC', 500, 118.5, '2025-03-12'], ['LUCK', 100, 1050.25, '2025-03-12']]);
  const tsv = parseHoldings('HUBC\t1,200\t95.1\nENGRO 50 250');
  assert.deepEqual(tsv.lots.map(l => [l.sym, l.qty, l.cost]), [['HUBC', 1200, 95.1], ['ENGRO', 50, 250]]);
  const bad = parseHoldings('OGDC,abc,100\n,5,5\nFFC,10,x\nPPL,10,100,31/02/2025\n# a comment\n\nMARI,10');
  assert.equal(bad.lots.length, 1); assert.equal(bad.lots[0].cost, null);
  assert.equal(bad.errors.length, 4);
  assert.ok(bad.errors.every(e => e.line > 0 && e.why));
  assert.deepEqual(parseHoldings('').lots, []);
});

test('dates are read day first and impossible ones are refused', () => {
  assert.equal(cleanDate('05/04/2025'), '2025-04-05'); assert.equal(cleanDate('2025-4-5'), '2025-04-05');
  assert.equal(cleanDate('31/04/2025'), null); assert.equal(cleanDate('yesterday'), null); assert.equal(cleanDate(''), null);
  assert.throws(() => normaliseLot({ sym: 'a b', qty: 1 }), /symbol/);
  assert.throws(() => normaliseLot({ sym: 'OGDC', qty: 0 }), /Quantity/);
  assert.equal(normaliseLot({ sym: 'ogdc', qty: '1,500', cost: '' }).qty, 1500);
});

test('open long PSX trades from the journal become lots; shorts, closed trades and other markets do not', () => {
  const j = [{ status: 'open', market: 'psx', dir: 'long', sym: 'OGDC', qty: 100, entry: 120, opened: '2026-02-01', stop: 110 }, { status: 'closed', market: 'psx', dir: 'long', sym: 'PPL', qty: 5, entry: 1 }, { status: 'open', market: 'fx', dir: 'long', sym: 'EURUSD', qty: 1000, entry: 1 }, { status: 'open', market: 'psx', dir: 'short', sym: 'HBL', qty: 5, entry: 1 }];
  const lots = lotsFromJournal(j);
  assert.equal(lots.length, 1); assert.deepEqual([lots[0].sym, lots[0].qty, lots[0].cost, lots[0].stop], ['OGDC', 100, 120, 110]);
});

test('the sample book is ordinary shares with one position over the default limit, so the limits have something to show', () => {
  const model = E.indexModel(R);
  const { lots, cash } = sampleBook(model, 1000000);
  assert.ok(lots.length >= 3 && cash >= 0);
  const pf = E.buildPortfolio(lots, cash, model);
  assert.ok(Math.abs(pf.nav - 1000000) < 5000, String(pf.nav));
  assert.ok(pf.positions[0].w > 0.1);
});

test('the book keeps lots, cash, limits and levels, survives a reload and round-trips through export', () => {
  Book._forget(); store.clear();
  const a = Book.addLot({ sym: 'ogdc', qty: 100, cost: 120 });
  Book.addLot({ sym: 'PPL', qty: 50, cost: 100, date: '2025-05-01' });
  Book.setCash('25,000'); Book.setLimit('max_position_pct', 12); Book.setOff('max_cash_pct', true); Book.setBlocked(['hubc', 'bad sym']);
  const lv = Book.addLevel({ sym: 'ogdc', dir: 'above', px: 150 });
  assert.throws(() => Book.addLevel({ sym: 'ogdc', dir: 'sideways', px: 1 }));
  Book._forget();
  assert.equal(Book.lots().length, 2); assert.equal(Book.cash(), 25000);
  assert.equal(Book.rules().limits.max_position_pct, 12); assert.ok(Book.rules().off.max_cash_pct); assert.deepEqual(Book.rules().blocked, ['HUBC']);
  Book.updateLot(a.id, { qty: 200 }); assert.equal(Book.lots()[0].qty, 200);
  const dump = Book.exportData();
  assert.equal(dump.kind, 'desk-data'); assert.ok(!('log' in dump));
  Book.reset(); assert.equal(Book.lots().length, 0);
  assert.equal(Book.importData(dump), 2); assert.equal(Book.lots().length, 2);
  assert.equal(Book.importData(dump), 0, 'importing the same file twice adds nothing'); assert.equal(Book.lots().length, 2);
  assert.equal(Book.importData(dump, { replace: true }), 2); assert.equal(Book.lots().length, 2);
  assert.equal(Book.levels().length, 1); Book.muteLevel(lv.id, true); assert.ok(Book.levels()[0].muted);
  assert.throws(() => Book.importData({ app: 'other' }));
  assert.match(Book.exportCsv(), /^symbol,quantity,average_cost,date,note\nOGDC,200,120,,\n/);
  Book.removeLot(Book.lots()[0].id); assert.equal(Book.lots().length, 1);
});

test('the alert log remembers when an alert first appeared, keeps that time while it lasts and closes it when it clears', () => {
  Book._forget(); store.clear();
  const a1 = { key: 'move:OGDC:', kind: 'move', sym: 'OGDC', sev: 'watch', title: 'OGDC moved' };
  let first = Book.recordAlerts([a1], '2026-10-01T00:00:00Z');
  assert.equal(first.get(a1.key), '2026-10-01T00:00:00Z');
  first = Book.recordAlerts([{ ...a1, sev: 'alert' }], '2026-10-02T00:00:00Z');
  assert.equal(first.get(a1.key), '2026-10-01T00:00:00Z'); assert.equal(Book.log()[0].sev, 'alert');
  first = Book.recordAlerts([], '2026-10-03T00:00:00Z');
  assert.equal(first.size, 0); assert.equal(Book.log()[0].resolved, '2026-10-03T00:00:00Z');
  first = Book.recordAlerts([a1], '2026-10-04T00:00:00Z');
  assert.equal(first.get(a1.key), '2026-10-04T00:00:00Z'); assert.equal(Book.log().length, 2, 'a returning alert is a new entry');
  Book.mute('a', '2026-10-10'); assert.ok(Book.isMuted('a', '2026-10-09')); assert.ok(!Book.isMuted('a', '2026-10-11')); Book.unmute('a'); assert.ok(!Book.isMuted('a', '2026-10-09'));
});
