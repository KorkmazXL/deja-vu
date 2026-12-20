import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { snapshotGood, describeRollback, applyRollback } from '../lib/git.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dvg-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
function repo() {
  const d = tmp();
  git(d, 'init', '-q');
  git(d, 'config', 'user.email', 't@t');
  git(d, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\n');
  git(d, 'add', '.');
  git(d, 'commit', '-qm', 'init');
  return d;
}

test('no git -> null', () => {
  assert.equal(snapshotGood(tmp()), null);
  assert.equal(describeRollback(tmp(), 'abc'), null);
});

test('clean repo -> HEAD', () => {
  const d = repo();
  assert.equal(snapshotGood(d), git(d, 'rev-parse', 'HEAD'));
});

test('dirty repo -> snapshot that is not HEAD, stash list untouched', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'two\n');
  const ref = snapshotGood(d);
  assert.ok(ref && ref !== git(d, 'rev-parse', 'HEAD'));
  assert.equal(git(d, 'stash', 'list'), '');
  assert.equal(git(d, 'rev-parse', 'refs/dejavu/good'), ref);
});

test('describe and apply rollback, with backup', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'good\n');
  const good = snapshotGood(d);
  fs.writeFileSync(path.join(d, 'a.txt'), 'broken\n');
  assert.match(describeRollback(d, good), /a\.txt/);
  const { backup } = applyRollback(d, good);
  assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'good\n');
  assert.equal(git(d, 'show', `${backup}:a.txt`), 'broken');
});

test('snapshots are labelled for Déjà Vu, not "WIP on"', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'two\n');
  const ref = snapshotGood(d);
  assert.match(git(d, 'log', '-1', '--format=%s', ref), /deja-vu/);
});
