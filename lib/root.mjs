// Which project does an event belong to? Not the session's folder: the git repo (or
// the nearest folder that already has a .dejavu) around where the command ran.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const NEVER = new Set([path.resolve('/'), path.resolve(os.homedir()), path.resolve(os.tmpdir())]);

export function projectRoot(dir) {
  const start = path.resolve(dir);
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: start, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (top) return path.resolve(top);
  } catch { /* not a git repo, or start doesn't exist */ }
  for (let d = start; ; d = path.dirname(d)) {
    if (!NEVER.has(d) && fs.existsSync(path.join(d, '.dejavu'))) return d;
    if (path.dirname(d) === d) break;
  }
  return start;
}

// "cd /x/y && npm test" runs in /x/y, whatever the session folder is.
export function commandDir(cmd, cwd) {
  const m = String(cmd ?? '').match(/^\s*(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;|\n)/);
  if (!m) return cwd;
  const dir = (m[1] ?? m[2] ?? m[3]).replace(/^~(?=\/|$)/, os.homedir());
  return path.resolve(cwd, dir);
}
