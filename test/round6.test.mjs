// Bugs from the 0.4.0 full live test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmp } from './helpers.mjs';
import { handle } from '../lib/handlers.mjs';
import { loadLedger, saveLedger, recordRethink } from '../lib/ledger.mjs';
import { writeTargets } from '../lib/shellwrites.mjs';
import { fingerprint } from '../lib/fingerprint.mjs';

const tap = (name, a) => `Exit code 1\nnot ok 1 - ${name}\n  location: '/x/test/${name}.test.js:3:3'\n  error: |-\n    Expected values to be strictly equal:\n\n    ${a} !== 15\n\n  name: 'AssertionError'\n# fail 1`;
const ctxOf = (o) => o?.hookSpecificOutput?.additionalContext ?? '';
const denied = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

function project() {
  const root = tmp();
  git(root, 'init', '-q');
  fs.mkdirSync(path.join(root, 'src'));
  return root;
}
function sim(root, sessionCwd = root, sid = 's') {
  let now = 0;
  const h = (ev) => handle({ cwd: sessionCwd, session_id: sid, ...ev }, { now: ++now });
  return {
    fail: (cmd, name = 'fiyat', a = 8) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error: tap(name, a) }),
    failRaw: (cmd, error) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: cmd }, error }),
    pass: (cmd, out = '# pass 1\n# fail 0') => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: out, stderr: '' } }),
    edit: (file) => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file), new_string: 'x' } }),
    pre: (file) => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file) } }),
    preBash: (cmd) => h({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd } }),
    postBash: (cmd) => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_response: { stdout: '', stderr: '' } }),
    start: () => h({ hook_event_name: 'SessionStart' }),
  };
}
const lock = (s, root) => {
  const c = `cd ${root} && npm test`;
  s.fail(c); s.edit('src/fiyat.js'); s.fail(c, 'fiyat', 9); s.edit('src/fiyat.js'); s.fail(c, 'fiyat', 10);
};

test('#1 python -c / node -e after "cd … &&" are writes, and are blocked', () => {
  assert.deepEqual(writeTargets(`cd /p && python3 -c "open('src/fiyat.js','a').write('x')"`, '/p'), ['src/fiyat.js']);
  assert.deepEqual(writeTargets(`cd /p && node -e "require('fs').appendFileSync('src/fiyat.js','x')"`, '/p'), ['src/fiyat.js']);
  const root = project();
  const s = sim(root, tmp());
  lock(s, root);
  assert.ok(denied(s.preBash(`cd ${root} && python3 -c "open('src/fiyat.js','a').write('xx')"`)));
  assert.ok(denied(s.preBash(`cd ${root} && node -e "require('fs').appendFileSync('src/fiyat.js','xx')"`)));
});

test('#1b python -c with an absolute path finds its project from another folder', () => {
  const root = project();
  const s = sim(root, tmp());
  lock(s, root);
  assert.ok(denied(s.preBash(`python3 -c "open('${root}/src/fiyat.js','a').write('x')"`)));
});

test('#2 an edit counts for every open error, so the pause still comes back', () => {
  const root = project();
  const s = sim(root);
  const c = `cd ${root} && npm test`;
  lock(s, root);
  const l = loadLedger(root);
  const fiyat = l.active;
  recordRethink(l, fiyat, 'h', 1);
  saveLedger(root, l);
  assert.equal(s.pre('src/fiyat.js'), null);
  s.fail(`${c} -- test/indirim.test.js`, 'indirim', 3); // another error becomes active
  s.edit('src/fiyat.js');
  s.fail(c, 'fiyat', 11);
  assert.equal(loadLedger(root).entries[fiyat].count, 4);
  assert.ok(denied(s.pre('src/fiyat.js')));
});

test('#3 the "bring it back" command works from any folder', async () => {
  const { applyRollback, snapshotGood } = await import('../lib/git.mjs');
  const root = project();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'good');
  const good = snapshotGood(root);
  fs.writeFileSync(path.join(root, 'yeni.txt'), 'new');
  const { restore } = applyRollback(path.join(root, 'src'), good);
  assert.equal(fs.existsSync(path.join(root, 'yeni.txt')), false);
  execFileSync('bash', ['-c', restore], { cwd: path.join(root, 'src') });
  assert.equal(fs.readFileSync(path.join(root, 'yeni.txt'), 'utf8'), 'new');
});

test('#4 session start in another folder still tells about projects with open repeats', () => {
  process.env.DEJAVU_HOME = tmp('dvhome-'); // own registry for this test
  const root = project();
  const s = sim(root, tmp());
  lock(s, root);
  const fresh = sim(root, tmp(), 'new-session');
  const out = ctxOf(fresh.start());
  assert.ok(out.includes(root), out);
  assert.match(out, /status/);
});

test('#5a redirected run with no open error opens nothing', () => {
  const root = project();
  const s = sim(root);
  const out = s.failRaw(`cd ${root} && npm test > /dev/null 2>&1`, 'Exit code 1');
  assert.deepEqual(loadLedger(root).entries, {});
  assert.match(ctxOf(out), /hidden/);
});

test('#5b a crashing test file is labelled with the real error, not "test failed"', () => {
  const out = `TAP version 13\n# /p/test/c.test.js:1\n# xx;\n# ^\n# ReferenceError: xx is not defined\n#     at Object.<anonymous> (/p/test/c.test.js:1:1)\nnot ok 1 - test/c.test.js\n  ---\n  location: '/p/test/c.test.js:1:1'\n  failureType: 'testCodeFailure'\n  exitCode: 1\n  error: 'test failed'\n  code: 'ERR_TEST_FAILURE'\n  ...`;
  assert.equal(fingerprint(out, '/p', 'npm test').label, 'ReferenceError: xx is not defined');
});

test('#6 status is fully Turkish and shows no pseudo file names', () => {
  const root = project();
  fs.mkdirSync(path.join(root, '.dejavu'));
  fs.writeFileSync(path.join(root, '.dejavu', 'config.json'), '{"language":"tr"}');
  const s = sim(root);
  const c = `cd ${root} && npm test`;
  s.fail(c);
  s.postBash(`cd ${root} && git checkout -- src/fiyat.js`);
  s.fail(c, 'fiyat', 9);
  const cli = path.resolve('scripts/cli.mjs');
  const st = execFileSync('node', [cli, 'status', '--cwd', root], { encoding: 'utf8' });
  assert.doesNotMatch(st, /\bfailed\b|\(git\)/);
  assert.match(st, /başarısız/);
  assert.match(st, /git komutu/);
});

test('#7 notes and docs are not fix attempts and are not paused', () => {
  const root = project();
  const s = sim(root);
  const c = `cd ${root} && npm test`;
  s.fail(c);
  s.postBash(`cd ${root} && echo x > not.md`);
  s.postBash(`cd ${root} && echo x > yeni.txt`);
  s.fail(c, 'fiyat', 9); // no code edit in between: no escalation
  assert.equal(Object.values(loadLedger(root).entries)[0].count, 1);
  lock(s, root);
  assert.equal(s.preBash(`cd ${root} && echo x > notlar.md`), null);
});

test('design: a passing single test file is not a known-good point for the whole project', async () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const s = sim(root);
  const { readGood } = await import('../lib/git.mjs');
  s.pass(`cd ${root} && npm test -- test/fiyat.test.js`);
  assert.equal(readGood(root), null);
  s.pass(`cd ${root} && npm test`);
  assert.ok(readGood(root)); // a project that never failed keeps its good point in git only
});
