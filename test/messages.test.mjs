import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyText, blockText, sessionText } from '../lib/messages.mjs';

const entry = (over = {}) => ({
  id: 'abc123def456', label: 'TypeError: boom', check: 'npm test', count: 2,
  resolved: false, muted: false, rethinkAt: null, hypotheses: [],
  attempts: [
    { status: 'failed', files: ['src/a.js'], summary: ['add null check'], why: 'hid the real cause', at: 1 },
    { status: 'open', files: [], summary: [], why: null, at: 2 },
  ],
  ...over,
});

test('history lists label, count, failed attempts and why', () => {
  const t = historyText(entry(), 'en');
  assert.match(t, /TypeError: boom/);
  assert.match(t, /2/);
  assert.match(t, /src\/a\.js/);
  assert.match(t, /hid the real cause/);
  assert.match(t, /abc123def456/);
});

test('history asks for missing why', () => {
  const e = entry();
  e.attempts[0].why = null;
  assert.match(historyText(e, 'en'), /annotate/);
});

test('history capped at 1200 chars', () => {
  const e = entry({ count: 20 });
  e.attempts = Array.from({ length: 20 }, () => ({ status: 'failed', files: ['x'.repeat(80)], summary: ['y'.repeat(80)], why: 'z'.repeat(200), at: 1 }));
  assert.ok(historyText(e, 'en').length <= 1200);
});

test('turkish', () => {
  assert.match(historyText(entry(), 'tr'), /daha önce/);
  assert.match(blockText(entry({ count: 3 }), 'tr', false), /rethink/);
});

test('block text', () => {
  const t = blockText(entry({ count: 3 }), 'en', false);
  assert.match(t, /\/deja-vu:rethink/);
  assert.doesNotMatch(t, /rollback/i);
  const r = blockText(entry({ count: 5 }), 'en', true);
  assert.match(r, /rollback/i);
  assert.match(r, /ask the user/i);
});

test('session text', () => {
  assert.equal(sessionText([], 'en'), '');
  assert.match(sessionText([entry()], 'en'), /1/);
});
