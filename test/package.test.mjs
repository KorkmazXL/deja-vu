import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('skills with an argument hint pass $ARGUMENTS on', () => {
  for (const d of fs.readdirSync(path.join(ROOT, 'skills'))) {
    const md = fs.readFileSync(path.join(ROOT, 'skills', d, 'SKILL.md'), 'utf8');
    if (/argument-hint:/.test(md)) assert.match(md, /\$ARGUMENTS/, d);
    assert.doesNotMatch(md, /cli\.mjs" (mute|forget) `/, d);
  }
});

test('manifests parse and hooks point at existing script', () => {
  for (const f of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'hooks/hooks.json']) {
    JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'hook.mjs')));
});
