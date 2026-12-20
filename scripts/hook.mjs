#!/usr/bin/env node
// Déjà Vu hook entry point. Reads one hook event on stdin, prints a reply if any.
// Fails open: whatever goes wrong, Claude Code is never blocked by a Déjà Vu bug.
import fs from 'node:fs';
import path from 'node:path';
import { handle } from '../lib/handlers.mjs';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  let cwd = process.cwd();
  try {
    const ev = JSON.parse(input);
    if (ev && typeof ev.cwd === 'string') cwd = ev.cwd;
    const out = handle(ev, { cwd });
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    try {
      const dir = path.join(cwd, '.dejavu');
      if (fs.existsSync(dir)) {
        fs.appendFileSync(path.join(dir, 'errors.log'), `${new Date().toISOString()} ${err?.stack || err}\n`);
      }
    } catch { /* ignore */ }
  }
  process.exit(0);
});
