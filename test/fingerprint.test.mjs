import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, fingerprint } from '../lib/fingerprint.mjs';

const a = `\x1b[31m2026-12-20T03:12:44.123Z\x1b[0m running tests
TypeError: Cannot read properties of undefined (reading 'hp')
    at Player.hit (/home/a/proj/src/player.js:12:5)
    at 0x7ffd1a2b3c4d
Tests: 1 failed (34 ms)`;
const b = `2026-12-21T09:01:02.999Z running tests
TypeError: Cannot read properties of undefined (reading 'hp')
    at Player.hit (/Users/b/proj/src/player.js:40:9)
    at 0x7ffe99990000
Tests: 1 failed (210 ms)`;

test('same error, different noise -> same fingerprint', () => {
  const fa = fingerprint(a, '/home/a/proj');
  const fb = fingerprint(b, '/Users/b/proj');
  assert.equal(fa.id, fb.id);
  assert.match(fa.id, /^[0-9a-f]{12}$/);
});

test('different errors -> different fingerprints', () => {
  assert.notEqual(
    fingerprint('TypeError: x is undefined').id,
    fingerprint('ReferenceError: y is not defined').id,
  );
});

test('label is first error-ish line, ANSI stripped, <=120 chars', () => {
  const { label } = fingerprint(a, '/home/a/proj');
  assert.equal(label, "TypeError: Cannot read properties of undefined (reading 'hp')");
  assert.ok(fingerprint('error: ' + 'x'.repeat(300)).label.length <= 120);
  assert.equal(fingerprint('just some output\nmore').label, 'just some output');
});

test('normalize strips line:col and paths', () => {
  assert.equal(normalize('at f (/p/src/a.js:1:2)', '/p'), 'at f (src/a.js)');
});

test('label picks the real error, not runner metadata (node --test TAP)', () => {
  const tap = `not ok 1 - hp
  ---
  duration_ms: 1.58215
  location: '/tmp/demo/test/hp.test.js:3:3'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    13 !== 7

  code: 'ERR_ASSERTION'
  name: 'AssertionError'`;
  assert.equal(fingerprint(tap, '/tmp/demo').label, 'Expected values to be strictly equal: 13 !== 7');
});

test('label prefers "XxxError: message" lines', () => {
  const out = 'FAIL src/a.test.js\n  ● hp\n    TypeError: Cannot read properties of undefined';
  assert.equal(fingerprint(out).label, 'TypeError: Cannot read properties of undefined');
});

test('empty-output failures are keyed by command, not merged', () => {
  const a = fingerprint('', '/p', 'npm test');
  const b = fingerprint('', '/p', 'cargo build');
  assert.notEqual(a.id, b.id);
  assert.match(a.label, /npm test/);
});

test('a summary-only output never becomes the label', () => {
  const { label } = fingerprint('# tests 1\n# pass 0\n# fail 1', '/p', 'npm test 2>&1 | tail -3');
  assert.doesNotMatch(label, /^# fail/);
});

test('TAP inline error message (with its error name) beats "not ok 1 - name"', () => {
  const tap = `not ok 1 - hp
  ---
  duration_ms: 0.9
  failureType: 'testCodeFailure'
  error: "Cannot read properties of undefined (reading 'hp')"
  code: 'ERR_TEST_FAILURE'
  name: 'TypeError'`;
  assert.equal(fingerprint(tap, '/p', 'npm test').label, "TypeError: Cannot read properties of undefined (reading 'hp')");
});

test('node diff format "+ actual - expected" becomes "actual !== expected"', () => {
  const out = `not ok 1 - topla
  error: |-
    Expected values to be strictly equal:
    + actual - expected

    + 'ab'
    - 'abc'
  name: 'AssertionError'`;
  assert.equal(fingerprint(out, '/p', 'npm test').label, "Expected values to be strictly equal: 'ab' !== 'abc'");
});

const tapFail = (name, file, a, b) => `not ok 1 - ${name}
  ---
  duration_ms: 1.2
  type: 'test'
  location: '/p/${file}:3:3'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    ${a} !== ${b}

  code: 'ERR_ASSERTION'
  name: 'AssertionError'`;

test('different failing tests get different ids (node --test strictEqual)', () => {
  assert.notEqual(
    fingerprint(tapFail('topla', 'test/a.test.js', 30, 35), '/p').id,
    fingerprint(tapFail('carp', 'test/b.test.js', 6, 9), '/p').id,
  );
  assert.notEqual(
    fingerprint(tapFail('topla', 'test/a.test.js', 30, 35), '/p').id,
    fingerprint(tapFail('cikar', 'test/a.test.js', 30, 35), '/p').id,
  );
});

test('same failing test with changing values keeps one id', () => {
  assert.equal(
    fingerprint(tapFail('topla', 'test/a.test.js', -1, 5), '/p').id,
    fingerprint(tapFail('topla', 'test/a.test.js', 6, 5), '/p').id,
  );
});
