// A small list of projects with repeating errors, so a session that starts in another
// folder can still be told about them. Lives in ~/.claude/deja-vu (or $DEJAVU_HOME).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = () => path.join(process.env.DEJAVU_HOME || path.join(os.homedir(), '.claude', 'deja-vu'), 'projects.json');
const MAX = 50;

export function listProjects() {
  try {
    const p = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

export function touchProject(root, now) {
  const p = listProjects();
  p[root] = now;
  const keep = Object.entries(p).sort((a, b) => b[1] - a[1]).slice(0, MAX);
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(Object.fromEntries(keep), null, 2));
  } catch { /* best effort */ }
}
