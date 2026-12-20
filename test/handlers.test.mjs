import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle } from '../lib/handlers.mjs';
import { loadConfig } from '../lib/config.mjs';
import { loadLedger, saveLedger, recordRethink } from '../lib/ledger.mjs';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'hook.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dvh-'));
const ERR = 'Exit code 1\nTypeError: Cannot read properties of undefined (reading \'hp\')\n    at hit (src/player.js:12:5)';

function sim(cwd) {
  let now = 0;
  const h = (ev) => handle({ cwd, ...ev }, { cwd, now: ++now });
  return {
    fail: (command = 'npm test', error = ERR) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command }, error }),
    pass: (command = 'npm test', stdout = 'All 7 passed') => h({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '' } }),
    edit: (file = 'src/player.js') => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, file), old_string: 'a', new_string: 'if (!p) return;\nfoo' } }),
    pre: (file = 'src/player.js') => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, file) } }),
    start: () => h({ hook_event_name: 'SessionStart' }),
  };
}
const ctxOf = (out) => out?.hookSpecificOutput?.additionalContext ?? '';
const denied = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';

test('full loop: inject at 2, block at 3, unblock after rethink, resolve on pass', () => {
  const cwd = tmp();
  const s = sim(cwd);
  assert.equal(s.fail(), null); // first time: silent
  s.edit();
  const out2 = s.fail();
  assert.equal(out2.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
  assert.match(ctxOf(out2), /2 times/);
  assert.match(ctxOf(out2), /src\/player\.js/);
  assert.equal(s.pre(), null); // count 2: not blocked
  s.edit('src/enemy.js');
  s.fail();
  const blocked = s.pre();
  assert.ok(denied(blocked));
  assert.match(blocked.hookSpecificOutput.permissionDecisionReason, /rethink/);
  const l = loadLedger(cwd);
  recordRethink(l, l.active, 'hp is reset in _ready', 99);
  saveLedger(cwd, l);
  assert.equal(s.pre(), null);
  s.edit();
  s.pass();
  const after = loadLedger(cwd);
  const e = Object.values(after.entries)[0];
  assert.equal(e.resolved, true);
  assert.equal(after.active, null);
  assert.equal(s.start(), null);
});

test('rollback offered at 5', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail();
  for (let i = 0; i < 4; i++) { s.edit(); s.fail(); }
  const l = loadLedger(cwd);
  recordRethink(l, l.active, 'h', 1); // rethink happened at count 5? no: rethinkAt=5 means allowed
  l.entries[l.active].rethinkAt = 4;
  l.good = { ref: 'abc', at: 1 }; // a rollback is only offered when there is somewhere to go back to
  saveLedger(cwd, l);
  assert.match(s.pre().hookSpecificOutput.permissionDecisionReason, /rollback/i);
});

test('piped check with failure markers counts against the open error of that check', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail();
  s.edit();
  s.pass('npm test 2>&1 | tail -20', 'Tests: 3 failed, 4 passed\nError: expected 1 to be 2');
  const entries = Object.values(loadLedger(cwd).entries);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].count, 2);
});

test('piped check with no open error to attach to opens nothing and nudges', () => {
  const cwd = tmp();
  const s = sim(cwd);
  const out = s.pass('npm test 2>&1 | tail -20', 'Tests: 3 failed, 4 passed\nError: expected 1 to be 2');
  assert.deepEqual(loadLedger(cwd).entries, {});
  assert.match(ctxOf(out), /hidden/);
});

test('non-check and interrupted commands ignored', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail('ls nope', 'Exit code 2\nls: cannot access');
  handle({ cwd, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Interrupted', is_interrupt: true }, { cwd, now: 1 });
  assert.deepEqual(loadLedger(cwd).entries, {});
});

test('muted entries never inject or block', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit(); s.fail();
  const l = loadLedger(cwd);
  l.entries[l.active].muted = true;
  saveLedger(cwd, l);
  s.edit();
  assert.equal(s.fail(), null);
  assert.equal(s.pre(), null);
});

test('session start reports unresolved repeats', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit(); s.fail();
  assert.match(ctxOf(s.start()), /1 unresolved/);
});

test('config: defaults and language', () => {
  const cwd = tmp();
  assert.deepEqual(loadConfig(cwd).thresholds, { inject: 2, block: 3, rollback: 5 });
  fs.mkdirSync(path.join(cwd, '.dejavu'));
  fs.writeFileSync(path.join(cwd, '.dejavu', 'config.json'), '{"language":"tr","thresholds":{"block":4}}');
  const c = loadConfig(cwd);
  assert.equal(c.language, 'tr');
  assert.deepEqual(c.thresholds, { inject: 2, block: 4, rollback: 5 });
});

test('hook script fails open on garbage', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{garbage', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('hook script end to end prints JSON', () => {
  const cwd = tmp();
  const run = (ev) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd, ...ev }), encoding: 'utf8' });
  const f = { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: ERR };
  run(f);
  run({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(cwd, 'x.js'), content: 'x' } });
  const r = run(f);
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /Déjà Vu/);
});

test('a block from an earlier session does not block a new session', () => {
  const cwd = tmp();
  let now = 0;
  const h = (ev, sid) => handle({ cwd, session_id: sid, ...ev }, { cwd, now: ++now });
  const fail = (sid) => h({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: ERR }, sid);
  const edit = (sid) => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'a.js'), new_string: 'x' } }, sid);
  const pre = (sid) => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'a.js') } }, sid);
  fail('s1'); edit('s1'); fail('s1'); edit('s1'); fail('s1');
  assert.ok(denied(pre('s1')));
  assert.equal(pre('s2'), null); // new session, unrelated work
  edit('s2'); fail('s2'); // same error returns in the new session
  assert.ok(denied(pre('s2')));
});

test('non-piped success event with strong failure markers is not recorded as a pass', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit();
  s.pass('npm test', 'Tests: 2 failed, 5 passed');
  assert.equal(Object.values(loadLedger(cwd).entries)[0].resolved, false);
});

test('masked failing check (; echo) is a failure and never a known-good point', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit();
  s.pass('npm test; echo done', '# tests 1\n# pass 0\n# fail 1\ndone');
  const l = loadLedger(cwd);
  assert.equal(Object.values(l.entries)[0]?.count, 2);
  assert.equal(l.good, null);
});

test('attempts are numbered from 1 in notes', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit();
  assert.match(ctxOf(s.fail()), /\n1\. edited/);
});

const FULL = 'Exit code 1\nnot ok 1 - add\n  error: |-\n    Expected values to be strictly equal:\n    -1 !== 5\n# fail 1';

test('a piped tail run of the same check lands on the same error', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail('npm test', FULL);
  s.edit();
  s.pass('npm test 2>&1 | tail -3', '# tests 1\n# pass 0\n# fail 1');
  const entries = Object.values(loadLedger(cwd).entries);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].count, 2);
  assert.equal(entries[0].attempts[0].status, 'failed');
});

test('a piped run with no failure markers is neither failure nor pass, and nudges every time', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail('npm test', FULL);
  const first = s.pass('npm test 2>&1 | grep -c ok', '0');
  assert.match(ctxOf(first), /pipe|tail|grep/i);
  assert.match(ctxOf(s.pass('npm test 2>&1 | grep -c ok', '0')), /pipe|tail|grep/i);
  const l = loadLedger(cwd);
  assert.equal(Object.values(l.entries)[0].resolved, false);
  assert.equal(l.good, null);
});

test('a plain pass resolves errors recorded from piped variants of the same check', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.pass('npm test 2>&1 | tail -30', 'not ok 1 - add\nTypeError: boom\n# fail 1');
  s.pass('npm test', '# pass 1\n# fail 0');
  assert.ok(Object.values(loadLedger(cwd).entries).every((e) => e.resolved));
});

test('reading the ledger with node -e is never recorded', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.pass(`node -e "const l=require('./.dejavu/ledger.json'); console.log(l.check==='npm test')"`, 'Error: boom\n# fail 1');
  assert.deepEqual(loadLedger(cwd).entries, {});
});

test('rollback is offered in the history note too (block threshold raised)', () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, '.dejavu'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.dejavu', 'config.json'), '{"thresholds":{"block":99}}');
  const s = sim(cwd);
  s.fail();
  for (let i = 0; i < 3; i++) { s.edit(); s.fail(); }
  assert.doesNotMatch(ctxOf((s.edit(), s.fail())), /^$/);
  const lg = loadLedger(cwd); lg.good = { ref: 'abc', at: 1 }; saveLedger(cwd, lg);
  s.edit();
  const out = s.fail(); // count 6 >= rollback 5
  assert.match(ctxOf(out), /rollback/i);
  assert.match(ctxOf(out), /ask the user/i);
});

test('a check chained with Déjà Vu\'s own CLI: output is not trusted, nudge instead', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail('npm test', FULL);
  const cmd = 'npm test; node "/root/.claude/plugins/cache/deja-vu/deja-vu/0.2.0/scripts/cli.mjs" status';
  const out = s.pass(cmd, '# fail 0\n▶ e510  ×1  OPEN  Expected …\n     #1 failed m.js');
  assert.match(ctxOf(out), /pipe|trailing|hidden/i);
  const e = Object.values(loadLedger(cwd).entries)[0];
  assert.equal(e.count, 1);
  assert.equal(e.resolved, false);
});

const bash = (cwd, name, command, extra = {}) => handle({ cwd, hook_event_name: name, tool_name: 'Bash', tool_input: { command }, ...extra }, { cwd, now: Date.now() });

test('while edits are paused, shell writes are blocked too; reads, tests and rethink are not', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail(); s.edit(); s.fail(); s.edit(); s.fail();
  assert.ok(denied(s.pre()));
  assert.ok(denied(bash(cwd, 'PreToolUse', 'echo "x" > src/player.js')));
  assert.ok(denied(bash(cwd, 'PreToolUse', "sed -i 's/a/b/' src/player.js")));
  assert.equal(bash(cwd, 'PreToolUse', 'npm test'), null);
  assert.equal(bash(cwd, 'PreToolUse', 'cat src/player.js'), null);
  assert.equal(bash(cwd, 'PreToolUse', 'node "/x/deja-vu/scripts/cli.mjs" rethink active "new idea"'), null);
});

test('shell writes after a failure count as an attempt', () => {
  const cwd = tmp();
  const s = sim(cwd);
  s.fail();
  bash(cwd, 'PostToolUse', 'echo "fix" > src/player.js', { tool_response: { stdout: '', stderr: '' } });
  const out = s.fail(); // second failure: the shell edit was a real attempt
  assert.match(ctxOf(out), /2 times/);
  assert.match(ctxOf(out), /src\/player\.js/);
});
