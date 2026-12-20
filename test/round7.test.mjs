// Bugs from the 0.5.0 full live test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmp } from './helpers.mjs';
import { handle } from '../lib/handlers.mjs';
import { loadLedger, saveLedger } from '../lib/ledger.mjs';
import { historyText } from '../lib/messages.mjs';

const ctxOf = (o) => o?.hookSpecificOutput?.additionalContext ?? '';
const denied = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const CLI = path.resolve('scripts/cli.mjs');

const one = (name, a) => `not ok 1 - ${name}\n  location: '/x/test/${name}.test.js:3:3'\n  error: |-\n    Expected values to be strictly equal:\n\n    ${a} !== 15\n\n  name: 'AssertionError'`;
const tapRun = (fails, passes = []) => ['TAP version 13',
  ...passes.map((p, i) => `ok ${i + 1} - ${p}\n  ---\n  duration_ms: 1\n  ...`),
  ...fails.map(([n, a], i) => one(n, a).replace('not ok 1', `not ok ${passes.length + i + 1}`)),
  `# fail ${fails.length}`].join('\n');

function project(lang) {
  const root = tmp();
  git(root, 'init', '-q');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'fiyat.js'), 'orig\n');
  if (lang) { fs.mkdirSync(path.join(root, '.dejavu')); fs.writeFileSync(path.join(root, '.dejavu', 'config.json'), `{"language":"${lang}"}`); }
  return root;
}
function sim(root, sessionCwd = root, sid = 's') {
  let now = 0;
  const h = (ev) => handle({ cwd: sessionCwd, session_id: sid, ...ev }, { now: ++now });
  return {
    failOut: (cmd, out) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error: `Exit code 1\n${out}` }),
    fail: (cmd, name = 'fiyat', a = 8) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error: `Exit code 1\n${one(name, a)}\n# fail 1` }),
    pass: (cmd, out = '# pass 1\n# fail 0') => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: out, stderr: '' } }),
    edit: (file) => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file), new_string: 'x' } }),
    pre: (file) => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file) } }),
    preBash: (cmd) => h({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd } }),
    postBash: (cmd) => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: '', stderr: '' } }),
    start: () => h({ hook_event_name: 'SessionStart' }),
  };
}
const lock = (s, root) => {
  const c = `cd ${root} && npm test -- test/fiyat.test.js`;
  s.fail(c); s.edit('src/fiyat.js'); s.fail(c, 'fiyat', 9); s.edit('src/fiyat.js'); s.fail(c, 'fiyat', 10);
};

test('#1 every shell form that writes into a paused project is blocked', () => {
  const root = project();
  const session = tmp();
  const s = sim(root, session);
  lock(s, root);
  const rel = path.relative(session, path.join(root, 'src', 'fiyat.js'));
  const parent = path.dirname(root);
  const name = path.basename(root);
  for (const c of [
    `(cd ${root} && echo x >> src/fiyat.js)`,
    `cd ${parent} && cd ${name} && echo x >> src/fiyat.js`,
    `cd ${parent}; cd ${name}; echo x >> src/fiyat.js`,
    `echo x >> ${rel}`,
    `D=${root}; echo x >> $D/src/fiyat.js`,
    `D="${root}"; echo x >> "\${D}/src/fiyat.js"`,
    `git -C ${root} restore --source=refs/dejavu/good --worktree -- src/fiyat.js`,
    `cd ${root} && git restore src/fiyat.js`,
  ]) assert.ok(denied(s.preBash(c)), c);
  assert.equal(s.preBash(`cd ${root} && cat src/fiyat.js`), null);
  assert.equal(s.preBash(`git -C ${root} status`), null);
});

test('#1b a shell write found that way also counts as an attempt', () => {
  const root = project();
  const session = tmp();
  const s = sim(root, session);
  const c = `cd ${root} && npm test -- test/fiyat.test.js`;
  s.fail(c);
  s.postBash(`D=${root}; echo x >> $D/src/fiyat.js`);
  assert.match(ctxOf(s.fail(c, 'fiyat', 9)), /2 times/);
});

test('#2 a full run tracks each failing test separately, and a fixed one resolves', () => {
  const root = project();
  const s = sim(root);
  const c = `cd ${root} && npm test`;
  s.failOut(c, tapRun([['fiyat', 8], ['indirim', 3]]));
  let l = loadLedger(root);
  assert.equal(Object.keys(l.entries).length, 2);
  s.edit('src/fiyat.js');
  s.failOut(c, tapRun([['fiyat', 9]], ['indirim'])); // indirim now passes
  l = loadLedger(root);
  const byTest = Object.fromEntries(Object.values(l.entries).map((e) => [e.test, e]));
  assert.equal(byTest.fiyat.count, 2);
  assert.equal(byTest.indirim.resolved, true);
});

test('#3 a full pass resolves the per-file errors of the same check', () => {
  const root = project();
  const s = sim(root);
  s.fail(`cd ${root} && npm test -- test/indirim.test.js`, 'indirim', 3);
  s.fail(`cd ${root} && npm test -- test/cokme.test.js`, 'cokme', 1);
  s.pass(`cd ${root} && npm test`);
  assert.ok(Object.values(loadLedger(root).entries).every((e) => e.resolved));
});

test('#3b a single-file pass resolves that file\'s error from a full run', () => {
  const root = project();
  const s = sim(root);
  s.failOut(`cd ${root} && npm test`, tapRun([['fiyat', 8]]));
  s.pass(`cd ${root} && npm test -- test/fiyat.test.js`);
  assert.ok(Object.values(loadLedger(root).entries).every((e) => e.resolved));
});

test('#4 the note shows readable names, not "(git)"', () => {
  const e = { id: 'x', label: 'L', check: 'npm test', count: 2, hypotheses: [],
    attempts: [{ status: 'failed', files: ['(git)', '(script)'], summary: [], why: 'w', at: 1 }] };
  assert.match(historyText(e, 'tr'), /git komutu, betik/);
  assert.match(historyText(e, 'en'), /git command, script/);
});

test('#5 Turkish nudge is all Turkish; a failing redirected run says it failed', () => {
  const root = project('tr');
  const s = sim(root);
  const out = ctxOf(s.failOut(`cd ${root} && npm test > /dev/null 2>&1`, ''));
  assert.doesNotMatch(out, /hidden/);
  assert.match(out, /başarısız/);
  assert.doesNotMatch(out, /geçip geçmediği/);
});

test('#6 session note from outside a project speaks that project\'s language', () => {
  process.env.DEJAVU_HOME = tmp('dvhome-');
  const root = project('tr');
  const s = sim(root, tmp());
  lock(s, root);
  assert.match(ctxOf(sim(root, tmp(), 'new').start()), /çözülmemiş/);
});

test('#7 a passing check in a clean folder writes no .dejavu', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  sim(root).pass(`cd ${root} && npm test`);
  assert.equal(fs.existsSync(path.join(root, '.dejavu')), false);
  // ...but the known-good point is still there for later (kept in git)
  const s = sim(root);
  const c = `cd ${root} && npm test`;
  s.fail(c);
  for (let i = 0; i < 5; i++) { s.edit('src/fiyat.js'); const l = loadLedger(root); Object.values(l.entries)[0].rethinkAt = 99; saveLedger(root, l); s.fail(c, 'fiyat', 9 + i); }
  const r = spawnSync('node', [CLI, 'rollback-info', '--cwd', root], { encoding: 'utf8' });
  assert.match(r.stdout, /known-good point: [0-9a-f]{10}/);
});

test('#8 long notes keep the annotate hint, the rule and the newest hypothesis', () => {
  const e = { id: 'abc', label: 'L'.repeat(100), check: 'npm test', count: 9,
    hypotheses: Array.from({ length: 6 }, (_, i) => ({ text: `hypothesis number ${i} `.repeat(6) + (i === 5 ? 'NEWEST' : '') })),
    attempts: Array.from({ length: 8 }, () => ({ status: 'failed', files: ['src/' + 'x'.repeat(60) + '.js'], summary: ['s'.repeat(80)], why: null, at: 1 })) };
  const t = historyText(e, 'en');
  assert.ok(t.length <= 1200);
  assert.match(t, /annotate abc <attempt-number>/);
  assert.match(t, /NEWEST/);
  assert.match(t, /Do NOT repeat/);
});

test('#9 rethink active targets the pausing error and rejects empty hypotheses', () => {
  const root = project();
  const s = sim(root);
  lock(s, root);
  const fiyat = loadLedger(root).active;
  s.fail(`cd ${root} && npm test -- test/cokme.test.js`, 'cokme', 1);
  const bad = spawnSync('node', [CLI, 'rethink', 'active', 'x', '--cwd', root], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  const ok = spawnSync('node', [CLI, 'rethink', 'active', 'prices arrive as strings so + concatenates them', '--cwd', root], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(loadLedger(root).entries[fiyat].hypotheses.length, 1);
});

test('#10 unmute', () => {
  const root = project();
  const s = sim(root);
  s.fail(`cd ${root} && npm test`);
  const id = loadLedger(root).active;
  spawnSync('node', [CLI, 'mute', id, '--cwd', root]);
  assert.equal(loadLedger(root).entries[id].muted, true);
  assert.equal(spawnSync('node', [CLI, 'unmute', id, '--cwd', root]).status, 0);
  assert.equal(loadLedger(root).entries[id].muted, false);
});
