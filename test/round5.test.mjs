// Bugs from the 0.3.0 full live test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { handle } from '../lib/handlers.mjs';
import { loadLedger, saveLedger, recordRethink } from '../lib/ledger.mjs';
import { writeTargets } from '../lib/shellwrites.mjs';
import { projectRoot } from '../lib/root.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dv5-'));
const tap = (name, a) => `Exit code 1\nnot ok 1 - ${name}\n  location: '/x/test/${name}.test.js:3:3'\n  error: |-\n    Expected values to be strictly equal:\n\n    ${a} !== 15\n\n  name: 'AssertionError'\n# fail 1`;
const ctxOf = (o) => o?.hookSpecificOutput?.additionalContext ?? '';
const denied = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';

function sim(root, sessionCwd = root) {
  let now = 0;
  const h = (ev) => handle({ cwd: sessionCwd, session_id: 's', ...ev }, { now: ++now });
  return {
    fail: (cmd, name = 'fiyat', a = 8) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error: tap(name, a) }),
    failRaw: (cmd, error) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error }),
    pass: (cmd, out = '# pass 1\n# fail 0') => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: out, stderr: '' } }),
    edit: (file) => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file), new_string: 'x' } }),
    pre: (file) => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file) } }),
    preBash: (cmd) => h({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd } }),
  };
}
const lockFiyat = (s) => { s.fail('npm test'); s.edit('src/fiyat.js'); s.fail('npm test', 'fiyat', 9); s.edit('src/fiyat.js'); s.fail('npm test', 'fiyat', 10); };

test('#1 another failing test does not lift the lock', () => {
  const root = tmp();
  const s = sim(root);
  lockFiyat(s);
  assert.ok(denied(s.pre('src/fiyat.js')));
  s.fail('npm test -- test/indirim.test.js', 'indirim', 3);
  assert.ok(denied(s.pre('src/fiyat.js')));
  s.failRaw('npm test > /dev/null 2>&1', 'Exit code 1');
  assert.ok(denied(s.pre('src/fiyat.js')));
});

test('#2 project root: cd prefix, subfolders and Edit paths all use the project .dejavu', () => {
  const root = tmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, '.dejavu'));
  fs.writeFileSync(path.join(root, '.dejavu', 'config.json'), '{"language":"tr"}');
  const elsewhere = tmp();
  assert.equal(projectRoot(path.join(root, 'src')), root);
  const s = sim(root, elsewhere);
  s.fail(`cd ${root} && npm test`);
  s.edit('src/fiyat.js');
  const out = s.fail(`cd ${root}/src && npm test`);
  assert.match(ctxOf(out), /2 kez geri geldi/);
  assert.equal(fs.existsSync(path.join(elsewhere, '.dejavu')), false);
  assert.equal(fs.existsSync(path.join(root, 'src', '.dejavu')), false);
});

test('#3 masked or redirected runs attach to the same check\'s open error, never open fakes', () => {
  const root = tmp();
  const s = sim(root);
  s.fail('npm test');
  s.pass('npm test -- test/x.js'); // makes nothing active? (different key -> no resolve)
  s.edit('src/fiyat.js');
  s.pass('npm test | grep -c "not ok"', '1');
  s.pass('npm test 2>&1 | grep "!=="', '10 !== 15');
  s.failRaw('npm test > log.txt 2>&1', 'Exit code 1');
  s.pass('npm test | grep -c "not ok"', 'Tests: 1 failed\n1');
  const entries = Object.values(loadLedger(root).entries);
  assert.equal(entries.length, 1, entries.map((e) => e.label).join(' | '));
});

test('#3b a masked run with no matching open error opens nothing', () => {
  const root = tmp();
  const s = sim(root);
  s.pass('npm test 2>&1 | grep "!=="', '10 !== 15');
  assert.deepEqual(loadLedger(root).entries, {});
});

test('#4 bash -c / sh -c and >| are writes', () => {
  assert.deepEqual(writeTargets('bash -c "echo x >> src/fiyat.js"', '/p'), ['src/fiyat.js']);
  assert.deepEqual(writeTargets("sh -c 'sed -i s/a/b/ src/fiyat.js'", '/p'), ['src/fiyat.js']);
  assert.deepEqual(writeTargets('echo x >| src/fiyat.js', '/p'), ['src/fiyat.js']);
});

test('#5 absolute paths into a project under /tmp are writes', () => {
  assert.deepEqual(writeTargets('echo x > /tmp/dvtest/src/fiyat.js', '/tmp/dvtest'), ['src/fiyat.js']);
  assert.deepEqual(writeTargets('sed -i s/a/b/ /tmp/dvtest/src/fiyat.js', '/tmp/dvtest'), ['src/fiyat.js']);
  assert.deepEqual(writeTargets('echo x > /tmp/other.txt', '/tmp/dvtest'), []);
});

test('#6 the latest message survives masked runs and no-edit reruns', () => {
  const root = tmp();
  const s = sim(root);
  s.fail('npm test', 'fiyat', 8);
  s.fail('npm test', 'fiyat', 9); // no edit in between
  assert.match(loadLedger(root).entries[Object.keys(loadLedger(root).entries)[0]].lastLabel, /9 !== 15/);
  s.edit('src/fiyat.js');
  s.pass('npm test 2>&1 | grep -B2 "!=="', 'Expected values to be strictly equal:\n10 !== 15\n# fail 1');
  const e = Object.values(loadLedger(root).entries)[0];
  assert.match(e.lastLabel, /10 !== 15/);
  assert.match(e.label, /8 !== 15/);
});

test('#7 the hidden-result nudge comes every time', () => {
  const root = tmp();
  const s = sim(root);
  assert.match(ctxOf(s.pass('npm test 2>&1 | tail -3', '# todo 0')), /gizlendi|hidden/);
  assert.match(ctxOf(s.pass('npm test 2>&1 | tail -3', '# todo 0')), /gizlendi|hidden/);
});

test('#8 no rollback offer without a known-good point', () => {
  const root = tmp();
  const s = sim(root);
  s.fail('npm test');
  for (let i = 0; i < 4; i++) {
    s.edit('src/fiyat.js');
    const l = loadLedger(root);
    if (l.active) { recordRethink(l, l.active, 'h', 1); l.entries[l.active].rethinkAt = 99; saveLedger(root, l); }
    const out = s.fail('npm test', 'fiyat', 10 + i);
    if (i === 3) assert.doesNotMatch(ctxOf(out), /rollback/i);
  }
  const l = loadLedger(root);
  l.entries[l.active].rethinkAt = 0;
  saveLedger(root, l);
  assert.doesNotMatch(s.pre('src/fiyat.js').hookSpecificOutput.permissionDecisionReason, /rollback/i);
});

test('#9 config.json can be committed; the ledger cannot', () => {
  const root = tmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  saveLedger(root, loadLedger(root));
  fs.writeFileSync(path.join(root, '.dejavu', 'config.json'), '{}');
  const st = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: root, encoding: 'utf8' });
  assert.match(st, /\.dejavu\/config\.json/);
  assert.doesNotMatch(st, /ledger\.json/);
});

test('#2b shell writes by absolute path find their project even from another folder', () => {
  const root = tmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  const elsewhere = tmp();
  const s = sim(root, elsewhere);
  lockFiyat(s); // (the failures above ran "npm test" in the session folder: use cd form instead)
  const t = sim(root, root);
  lockFiyat(t);
  const out = handle({ cwd: elsewhere, session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash',
    tool_input: { command: `bash -c 'echo x >> ${root}/src/fiyat.js'` } }, { now: 999 });
  assert.ok(denied(out));
});
