/* The golden file the Python port is held to (tests/fixtures/desk_golden.json) must still be what the JavaScript engine computes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, FILE, MODEL, CASES } from './desk-golden.mjs';

const HOW = 'If the change to the engine or the rules is intended, run  node web/test/desk-golden.mjs --write  and port it to acumen/desk/portfolio.py (tests/test_desk_portfolio.py will say where they differ).';

function same(have, now, where) {
  if (have === null || now === null) {
    if (have === now) return;
    assert.fail(`${where}: the file has ${JSON.stringify(have)}, the engine now gives ${JSON.stringify(now)}. ${HOW}`);
  }
  if (typeof have === 'number' && typeof now === 'number') {
    if (Math.abs(have - now) <= 1e-9 + 1e-9 * Math.max(Math.abs(have), Math.abs(now))) return;
    assert.fail(`${where}: the file has ${have}, the engine now gives ${now}. ${HOW}`);
  }
  if (Array.isArray(have) || Array.isArray(now)) {
    assert.ok(Array.isArray(have) && Array.isArray(now), `${where}: one side is a list and the other is not. ${HOW}`);
    assert.equal(have.length, now.length, `${where}: the lists differ in length. ${HOW}`);
    have.forEach((v, i) => same(v, now[i], `${where}[${i}]`));
    return;
  }
  if (typeof have === 'object' && typeof now === 'object') {
    assert.deepEqual(Object.keys(have).sort(), Object.keys(now).sort(), `${where}: the fields differ. ${HOW}`);
    for (const k of Object.keys(have)) same(have[k], now[k], `${where}.${k}`);
    return;
  }
  assert.equal(have, now, `${where}: the file has ${JSON.stringify(have)}, the engine now gives ${JSON.stringify(now)}. ${HOW}`);
}

test('the golden file is what the engine computes now', () => {
  const have = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const now = JSON.parse(JSON.stringify(build()));
  same(have, now, 'golden');
});

test('the golden cases reach the edges the Python port has to get right', () => {
  const g = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const e = g.cases.map(c => c.expected);
  assert.equal(g.cases.length, CASES.length);
  assert.ok(e.some(x => x.evaluate.empty), 'a portfolio with no positions');
  assert.ok(e.some(x => x.portfolio.unknown.length), 'a share the model does not know');
  assert.ok(e.some(x => x.liquidity[0].rows.some(r => r.days === null)), 'a share that never trades (infinite days to sell)');
  assert.ok(e.some(x => x.evaluate.results.some(r => r.status === 'breach')) && e.some(x => x.evaluate.results.some(r => r.status === 'warn')) && e.some(x => x.evaluate.results.some(r => r.status === 'off')), 'breach, warn and off');
  assert.ok(MODEL.scen.replays.length >= 2);
});
