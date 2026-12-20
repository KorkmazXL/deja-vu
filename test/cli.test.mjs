import { tmp } from './helpers.mjs';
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
  assert.equal(cli(cwd, 'rethink', 'active', 'the boom comes from a stale cache entry').status, 0);
  assert.equal(loadLedger(cwd).entries[id].rethinkAt, 2);
  assert.equal(cli(cwd, 'annotate', id, '1', 'wrong file').status, 0);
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

test('status piped into head does not crash with EPIPE', async () => {
  const { emptyLedger, saveLedger } = await import('../lib/ledger.mjs');
  const cwd = tmp();
  const l = emptyLedger();
  for (let i = 0; i < 200; i++) {
    l.entries['e' + i] = { id: 'e' + i, label: 'Error: ' + 'x'.repeat(100), check: 'npm test', count: 3, resolved: false, muted: false,
      rethinkAt: null, hypotheses: [], firstAt: i, lastAt: i,
      attempts: Array.from({ length: 20 }, () => ({ status: 'failed', files: ['src/some/long/path/file.js'], summary: [], why: 'y'.repeat(80), at: i })) };
  }
  saveLedger(cwd, l);
  const r = spawnSync('bash', ['-c', `node "${CLI}" status --cwd "${cwd}" | head -1`], { encoding: 'utf8' });
  assert.doesNotMatch(r.stderr, /EPIPE|Error/);
});

test('CLI speaks Turkish when configured, and prints the known-good line once', () => {
  const cwd = tmp();
  seed(cwd);
  fs.writeFileSync(path.join(cwd, '.dejavu', 'config.json'), '{"language":"tr"}');
  const l = loadLedger(cwd);
  l.good = { ref: 'abcdef1234567', at: Date.now() };
  fs.writeFileSync(path.join(cwd, '.dejavu', 'ledger.json'), JSON.stringify(l));
  const st = cli(cwd, 'status').stdout;
  assert.match(st, /Son sağlam nokta: abcdef1234/);
  assert.match(st, /AÇIK/);
  const info = cli(cwd, 'rollback-info').stdout;
  assert.equal((info.match(/sağlam nokta/gi) || []).length, 1);
  assert.match(cli(tmp(), 'status').stdout, /No repeated errors/);
});
