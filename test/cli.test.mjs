import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle } from '../lib/handlers.mjs';
import { loadLedger } from '../lib/ledger.mjs';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cli.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dvc-'));
const cli = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args, '--cwd', cwd], { encoding: 'utf8' });

function seed(cwd) {
  const f = { cwd, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\nError: boom' };
  handle(f, { cwd, now: 1 });
  handle({ cwd, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'src/a.js', new_string: 'x' } }, { cwd, now: 2 });
  handle(f, { cwd, now: 3 });
  return loadLedger(cwd).active;
}

test('status empty', () => {
  const r = cli(tmp(), 'status');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /No repeated errors/);
});

test('status lists entries', () => {
  const cwd = tmp();
  const id = seed(cwd);
  const r = cli(cwd, 'status');
  assert.match(r.stdout, new RegExp(id));
  assert.match(r.stdout, /×2/);
  assert.match(r.stdout, /src\/a\.js/);
});

test('rethink, annotate, mute, forget', () => {
  const cwd = tmp();
  const id = seed(cwd);
  assert.equal(cli(cwd, 'rethink', 'active', 'new idea').status, 0);
  assert.equal(loadLedger(cwd).entries[id].rethinkAt, 2);
  assert.equal(cli(cwd, 'annotate', id, '0', 'wrong file').status, 0);
  assert.equal(loadLedger(cwd).entries[id].attempts[0].why, 'wrong file');
  assert.equal(cli(cwd, 'mute', id).status, 0);
  assert.equal(loadLedger(cwd).entries[id].muted, true);
  assert.equal(cli(cwd, 'forget', id).status, 0);
  assert.deepEqual(loadLedger(cwd).entries, {});
  assert.equal(cli(cwd, 'forget', 'nope').status, 1);
});

test('rollback without git explains', () => {
  const r = cli(tmp(), 'rollback-info');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /No known-good point/);
  assert.equal(cli(tmp(), 'rollback-apply').status, 1); // needs --yes
});
