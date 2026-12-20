// Which project files does a shell command write? Used to (1) count shell edits as
// fix attempts and (2) keep the edit pause from being bypassed through Bash.
import path from 'node:path';
import { stripQuotes, touchesOwnFiles } from './checks.mjs';

const SEP = /&&|\|\||;|\||\n/;
const SAFE_TARGET = /^(\/dev\/(null|stdout|stderr|tty)|&\d|\/tmp\/|\$TMPDIR|\/var\/folders\/)/;
const WRITE_HINT = /writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|unlink|rmSync|rmdirSync|open\([^)]*,\s*['"][wax+]|\.write_text|\.write_bytes|shutil\.|os\.(remove|rename|replace)/;
const INLINE_INTERP = /^(python3?|node|perl|ruby|php|deno|bun)\b.*\s(-c|-e|--eval|-p|-)(\s|$)/;

function project(cwd, p) {
  if (!p || SAFE_TARGET.test(p)) return null;
  if (path.isAbsolute(p)) {
    const rel = path.relative(cwd, p);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null; // outside the project
    p = rel;
  }
  const f = p.split(path.sep).join('/').replace(/^\.\//, '');
  return f.startsWith('.dejavu/') ? null : f;
}

const args = (seg) => seg.split(/\s+/).slice(1).filter((a) => a && !a.startsWith('-'));

export function writeTargets(cmd, cwd) {
  const raw = String(cmd ?? '');
  const stripped = stripQuotes(raw);
  const out = [];
  const add = (f) => { if (f && !out.includes(f)) out.push(f); };

  for (const seg of stripped.split(SEP).map((s) => s.trim()).filter(Boolean)) {
    if (touchesOwnFiles(seg)) continue; // Déjà Vu's own CLI (rethink, annotate…)
    // redirections: > file, >> file, 2> file (not >&1, not /dev/null)
    for (const m of seg.matchAll(/(?:^|[^<>&\d])\d?>>?(?!&)\s*([^\s<>&|;]+)/g)) add(project(cwd, m[1]));
    const word = seg.split(/\s+/)[0];
    if (word === 'tee') args(seg).forEach((a) => add(project(cwd, a)));
    else if ((word === 'sed' || word === 'perl') && /\s-\w*i/.test(seg)) {
      const a = args(seg).filter((x) => x !== "''" && x !== '""');
      add(project(cwd, a.at(-1)));
    } else if (['cp', 'install', 'ln', 'dd'].includes(word)) add(project(cwd, args(seg).at(-1)));
    else if (['mv', 'rm', 'touch', 'truncate', 'unlink', 'rmdir'].includes(word)) args(seg).forEach((a) => add(project(cwd, a)));
    else if (word === 'git' && /^git\s+(checkout|restore|apply|am|reset\s+--hard|stash\s+(pop|apply)|merge|rebase|cherry-pick|revert|pull)\b/.test(seg)) add('(git)');
    else if (word === 'patch') add('(patch)');
  }
  // Inline scripts (python -c, node -e, python - <<EOF): look inside the code for writes.
  const firstSeg = stripped.split(SEP)[0].trim();
  if (INLINE_INTERP.test(firstSeg) && !touchesOwnFiles(raw) && WRITE_HINT.test(raw)) add('(script)');
  return out;
}
