import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCheckCommand, looksFailed, exitCodeMasked } from '../lib/checks.mjs';

const yes = [
  'npm test', 'npm run build', 'pnpm test', 'yarn build', 'pytest -x', 'python -m pytest',
  'go test ./...', 'cargo build', './gradlew assembleDebug', 'mvn test', 'dotnet test',
  'npx tsc --noEmit', 'npx eslint .', 'godot --headless --export-release "Android" out.apk',
  'flutter test', 'make test', 'cd app && npm test', 'npm test 2>&1 | tail -20', 'bun test', 'npx vitest run', 'npx jest',
];
const no = ['ls', 'cat package.json', 'git status', 'npm install', 'echo test', 'grep -r build src'];

test('detects check commands', () => {
  for (const c of yes) assert.equal(isCheckCommand(c), true, c);
});
test('ignores non-check commands', () => {
  for (const c of no) assert.equal(isCheckCommand(c), false, c);
});
test('extra commands from config', () => {
  assert.equal(isCheckCommand('just check'), false);
  assert.equal(isCheckCommand('just check', ['just check']), true);
});
test('looksFailed', () => {
  assert.equal(looksFailed('Tests: 2 failed, 5 passed'), true);
  assert.equal(looksFailed('FAILED tests/test_x.py::test_a'), true);
  assert.equal(looksFailed('npm ERR! code 1'), true);
  assert.equal(looksFailed('BUILD FAILED in 3s'), true);
  assert.equal(looksFailed('All 7 passed'), false);
  assert.equal(looksFailed('0 failed, 7 passed'), false);
});
test('strong mode ignores logged errors in passing runs', () => {
  const passingWithLogs = 'console.error: Error: mocked failure\nTests: 12 passed';
  assert.equal(looksFailed(passingWithLogs, { strong: true }), false);
  assert.equal(looksFailed('Tests: 2 failed, 5 passed', { strong: true }), true);
  assert.equal(looksFailed('BUILD FAILED in 3s', { strong: true }), true);
});

test('node --test summary "# fail 1" and TAP "not ok" count as failure', () => {
  assert.equal(looksFailed('# tests 1\n# pass 0\n# fail 1'), true);
  assert.equal(looksFailed('# fail 1', { strong: true }), true);
  assert.equal(looksFailed('not ok 1 - hp'), true);
  assert.equal(looksFailed('# tests 3\n# pass 3\n# fail 0', { strong: true }), false);
});

test('exitCodeMasked: pipes and trailing commands hide the exit code', async () => {
  const { exitCodeMasked } = await import('../lib/checks.mjs');
  assert.equal(exitCodeMasked('npm test | tail -20'), true);
  assert.equal(exitCodeMasked('npm test; echo done'), true);
  assert.equal(exitCodeMasked('npm test || true'), true);
  assert.equal(exitCodeMasked('cd app && npm test'), false);
  assert.equal(exitCodeMasked('npm test'), false);
});

test('quoted code is not a command: node -e with "npm test" and ; inside', async () => {
  const { checkKey } = await import('../lib/checks.mjs');
  const c = `node -e "const l=require('./.dejavu/ledger.json'); console.log(l.check === 'npm test')"`;
  assert.equal(isCheckCommand(c), false);
  const { exitCodeMasked } = await import('../lib/checks.mjs');
  assert.equal(exitCodeMasked(`node -e "a(); b()"`), false);
  assert.equal(isCheckCommand('cat .dejavu/ledger.json | grep npm test'), false);
  assert.equal(checkKey('npm test 2>&1 | tail -20'), 'npm test');
  assert.equal(checkKey('cd app && npm test'), 'npm test');
  assert.equal(checkKey('npm test; echo done'), 'npm test');
  assert.equal(checkKey('npx jest --ci 2>&1 | grep -E "fail"'), 'npx jest --ci');
});

test('node --test is a check (plain, with files, with flags)', () => {
  for (const c of ['node --test', 'node --test test/a.test.js', 'node --experimental-strip-types --test', 'node --test --test-reporter=spec'])
    assert.equal(isCheckCommand(c), true, c);
  assert.equal(isCheckCommand('node server.js'), false);
  assert.equal(isCheckCommand('node -e "1"'), false);
});

test('heredoc bodies are data, not commands', () => {
  const c = "cat > notes.md <<'EOF'\nrun npm test; then echo done | tail\nEOF";
  assert.equal(isCheckCommand(c), false);
  const py = "python3 - <<'PY'\nx = 1; npm test\nPY";
  assert.equal(isCheckCommand(py), false);
  assert.equal(exitCodeMasked("python3 - <<'PY'\na = 1; b = 2\nPY"), false);
  const c2 = "python3 - <<EOF\nprint('pytest -x')\nEOF\nnpm test";
  assert.equal(isCheckCommand(c2), true);
  assert.equal(exitCodeMasked(c2), false);
});

test('newlines separate commands', async () => {
  const { checkKey } = await import('../lib/checks.mjs');
  const c = "python3 - <<'EOF'\nprint(1)\nEOF\nnode --test > /tmp/t.log 2>&1";
  assert.equal(checkKey(c), 'node --test');
  assert.equal(exitCodeMasked('echo a\nnpm test'), false);
});
