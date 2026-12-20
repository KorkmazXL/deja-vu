import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCheckCommand, looksFailed } from '../lib/checks.mjs';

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
