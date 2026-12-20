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

test('clean repo -> snapshot with exactly HEAD\'s content', () => {
  const d = repo();
  const ref = snapshotGood(d);
  assert.equal(git(d, 'rev-parse', `${ref}^{tree}`), git(d, 'rev-parse', 'HEAD^{tree}'));
});

test('works from a subfolder of the repo', () => {
  const d = repo();
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, 'sub', 'x.txt'), 'good\n');
  const good = snapshotGood(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, 'sub', 'x.txt'), 'bad\n');
  fs.writeFileSync(path.join(d, 'sub', 'y.txt'), 'later\n');
  applyRollback(path.join(d, 'sub'), good);
  assert.equal(fs.readFileSync(path.join(d, 'sub', 'x.txt'), 'utf8'), 'good\n');
  assert.equal(fs.existsSync(path.join(d, 'sub', 'y.txt')), false);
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

test('known-good includes untracked files; rollback restores them and removes newer ones (with backup)', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'new.txt'), 'untracked but good\n');
  const good = snapshotGood(d);
  fs.unlinkSync(path.join(d, 'new.txt'));
  fs.writeFileSync(path.join(d, 'later.txt'), 'added after good\n');
  const preview = describeRollback(d, good);
  assert.match(preview, /new\.txt/);
  assert.match(preview, /later\.txt/);
  const { backup } = applyRollback(d, good);
  assert.equal(fs.readFileSync(path.join(d, 'new.txt'), 'utf8'), 'untracked but good\n');
  assert.equal(fs.existsSync(path.join(d, 'later.txt')), false);
  assert.equal(git(d, 'show', `${backup}:later.txt`), 'added after good');
  assert.equal(git(d, 'status', '--porcelain'), '?? new.txt'); // index and branches untouched
});

test('works in a repo with no commits yet', () => {
  const d = tmp();
  git(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'a.txt'), 'v1\n');
  const good = snapshotGood(d);
  assert.ok(good);
  fs.writeFileSync(path.join(d, 'a.txt'), 'v2\n');
  applyRollback(d, good);
  assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'v1\n');
});

test('ignored files are never captured or removed', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, '.gitignore'), 'build/\n');
  fs.mkdirSync(path.join(d, 'build'));
  const good = snapshotGood(d);
  fs.writeFileSync(path.join(d, 'build', 'out.bin'), 'x');
  applyRollback(d, good);
  assert.equal(fs.existsSync(path.join(d, 'build', 'out.bin')), true);
});

test('rollback preview keeps the diff --stat alignment', () => {
  const d = repo();
  const good = snapshotGood(d);
  fs.writeFileSync(path.join(d, 'a.txt'), 'changed\n');
  assert.match(describeRollback(d, good), /^ a\.txt/);
});
