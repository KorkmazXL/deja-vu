import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadLedger, saveLedger, recordFailure, recordEdit, recordSuccess,
  recordRethink, annotate, mute, forget, emptyLedger,
} from '../lib/ledger.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dv-'));
const fail = (l, now) => recordFailure(l, { check: 'npm test', fp: 'aaa', label: 'TypeError: boom', now });

test('three failures with edits between', () => {
  const l = emptyLedger();
  fail(l, 1);
  recordEdit(l, { file: 'src/a.js', summary: 'add null check', now: 2 });
  fail(l, 3);
  recordEdit(l, { file: 'src/b.js', summary: 'retry', now: 4 });
  const e = fail(l, 5);
  assert.equal(e.count, 3);
  assert.deepEqual(e.attempts.map((a) => a.status), ['failed', 'failed', 'open']);
  assert.deepEqual(e.attempts[0].files, ['src/a.js']);
  assert.equal(l.active, 'aaa');
});

test('rerun without edits does not escalate', () => {
  const l = emptyLedger();
  fail(l, 1);
  const e = fail(l, 2);
  assert.equal(e.count, 1);
  assert.equal(e.attempts.length, 1);
});

test('success resolves and recurrence reopens', () => {
  const l = emptyLedger();
  fail(l, 1);
  recordEdit(l, { file: 'src/a.js', summary: 'x', now: 2 });
  const ids = recordSuccess(l, { check: 'npm test', now: 3, goodRef: 'abc' });
  assert.deepEqual(ids, ['aaa']);
  const e = l.entries.aaa;
  assert.equal(e.resolved, true);
  assert.equal(e.attempts.at(-1).status, 'passed');
  assert.deepEqual(l.good, { ref: 'abc', at: 3 });
  assert.equal(l.active, null);
  recordEdit(l, { file: 'src/c.js', summary: 'y', now: 4 });
  fail(l, 5);
  assert.equal(e.resolved, false);
  assert.equal(e.count, 2);
});

test('success on another check does not resolve', () => {
  const l = emptyLedger();
  fail(l, 1);
  assert.deepEqual(recordSuccess(l, { check: 'npm run lint', now: 2, goodRef: null }), []);
  assert.equal(l.entries.aaa.resolved, false);
});

test('rethink, annotate, mute, forget', () => {
  const l = emptyLedger();
  fail(l, 1);
  recordEdit(l, { file: 'a', summary: 's', now: 2 });
  fail(l, 3);
  recordRethink(l, 'aaa', 'state is reset in _ready', 4);
  assert.equal(l.entries.aaa.rethinkAt, 2);
  assert.equal(l.entries.aaa.hypotheses[0].text, 'state is reset in _ready');
  annotate(l, 'aaa', 0, 'null check hid the real cause');
  assert.equal(l.entries.aaa.attempts[0].why, 'null check hid the real cause');
  mute(l, 'aaa');
  assert.equal(l.entries.aaa.muted, true);
  forget(l, 'aaa');
  assert.equal(l.entries.aaa, undefined);
  assert.equal(l.active, null);
});

test('save and load roundtrip; corrupt file backed up', () => {
  const dir = tmp();
  const l = emptyLedger();
  fail(l, 1);
  saveLedger(dir, l);
  assert.equal(loadLedger(dir).entries.aaa.label, 'TypeError: boom');
  fs.writeFileSync(path.join(dir, '.dejavu', 'ledger.json'), '{not json');
  const fresh = loadLedger(dir);
  assert.deepEqual(fresh.entries, {});
  assert.ok(fs.readdirSync(path.join(dir, '.dejavu')).some((f) => f.startsWith('ledger.corrupt-')));
  assert.deepEqual(loadLedger(tmp()).entries, {});
});

test('prunes to 200, oldest resolved first', () => {
  const l = emptyLedger();
  for (let i = 0; i < 205; i++) {
    recordFailure(l, { check: 'c', fp: 'f' + i, label: 'x', now: i });
    if (i < 10) l.entries['f' + i].resolved = true;
  }
  saveLedger(tmp(), l);
  assert.equal(Object.keys(l.entries).length, 200);
  for (let i = 0; i < 5; i++) assert.equal(l.entries['f' + i], undefined);
  assert.ok(l.entries.f5);
});

test('ledger folder ignores itself in git by default', () => {
  const dir = tmp();
  saveLedger(dir, emptyLedger());
  assert.equal(fs.readFileSync(path.join(dir, '.dejavu', '.gitignore'), 'utf8').trim().split('\n')[0], '*');
});

test('the first informative label is kept; a weak one is upgraded', () => {
  const l = emptyLedger();
  recordFailure(l, { check: 'npm test', fp: 'z', label: 'Expected values to be strictly equal: 6 !== 5', now: 1 });
  recordEdit(l, { file: 'a', summary: 's', now: 2 });
  recordFailure(l, { check: 'npm test', fp: 'z', label: '+ actual - expected', now: 3 });
  assert.equal(l.entries.z.label, 'Expected values to be strictly equal: 6 !== 5');
  const m = emptyLedger();
  recordFailure(m, { check: 'npm test', fp: 'y', label: 'npm test failed', now: 1 });
  recordEdit(m, { file: 'a', summary: 's', now: 2 });
  recordFailure(m, { check: 'npm test', fp: 'y', label: 'TypeError: boom', now: 3 });
  assert.equal(m.entries.y.label, 'TypeError: boom');
});

test('lastLabel follows every failure while label stays stable', () => {
  const l = emptyLedger();
  recordFailure(l, { check: 'npm test', fp: 'q', label: 'A: 20 !== 10', now: 1 });
  recordEdit(l, { file: 'a', summary: 's', now: 2 });
  recordFailure(l, { check: 'npm test', fp: 'q', label: 'A: 19 !== 10', now: 3 });
  assert.equal(l.entries.q.label, 'A: 20 !== 10');
  assert.equal(l.entries.q.lastLabel, 'A: 19 !== 10');
});
