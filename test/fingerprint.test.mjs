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
