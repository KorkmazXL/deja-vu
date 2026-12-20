// Which project files does a shell command write? Used to (1) count shell edits as
// fix attempts and (2) keep the edit pause from being bypassed through Bash.
import path from 'node:path';
import { stripQuotes, touchesOwnFiles } from './checks.mjs';

const SEP = /&&|\|\||;|\||\n/;
const DEVICE = /^(\/dev\/(null|stdout|stderr|tty|fd\/\d)|&\d)/;
const WRITE_HINT = /writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|unlink|rmSync|rmdirSync|open\([^)]*,\s*['"][wax+]|\.write_text|\.write_bytes|shutil\.|os\.(remove|rename|replace)/;
// python -c "…", node -e '…', and python - <<EOF … EOF: the code itself.
const INLINE_CODE = /\b(?:python3?|node|perl|ruby|php|deno|bun)\s+(?:[-\w=.]+\s+)*?(?:-c|-e|--eval|-p)\s+(['"])([\s\S]*?)\1/g;
const STDIN_CODE = /\b(?:python3?|node|perl|ruby)\s+-\s*<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2/g;
const PATH_LITERAL = /['"`]((?:\/|\.\.?\/)?[\w@.\-/]*[\w-]\.\w{1,8}|\/[\w@.\-/]+)['"`]/g;

function project(cwd, p) {
  if (!p || DEVICE.test(p) || p.startsWith('$')) return null;
  if (path.isAbsolute(p)) {
    // inside the project counts even under /tmp; anywhere else (other /tmp files) doesn't
    const rel = path.relative(cwd, p);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    p = rel;
  }
  const f = p.split(path.sep).join('/').replace(/^\.\//, '');
  return f.startsWith('.dejavu/') ? null : f;
}

const args = (seg) => seg.split(/\s+/).slice(1).filter((a) => a && !a.startsWith('-'));

export function writeTargets(cmd, cwd) {
  const raw = String(cmd ?? '');
  const stripped = stripQuotes(raw).replace(/>\|/g, '>'); // ">|" (noclobber override) is a plain write
  const out = [];
  const add = (f) => { if (f && !out.includes(f)) out.push(f); };

  // bash -c "...", sh -c '...': look inside.
  for (const m of raw.matchAll(/\b(?:bash|sh|zsh|dash|ksh)\s+(?:-\w+\s+)*-\w*c\s+(['"])([\s\S]*?)\1/g)) {
    writeTargets(m[2], cwd).forEach(add);
  }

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
  // Inline scripts: if the code writes files, name the files it mentions (or "(script)").
  if (!touchesOwnFiles(raw)) {
    const codes = [...raw.matchAll(INLINE_CODE)].map((m) => m[2]).concat([...raw.matchAll(STDIN_CODE)].map((m) => m[3]));
    for (const code of codes) {
      if (!WRITE_HINT.test(code)) continue;
      const files = [...code.matchAll(PATH_LITERAL)].map((m) => m[1]).filter((p) => !/^(fs|os|path|utf-?8)$/i.test(p));
      const inProject = files.map((p) => project(cwd, p)).filter(Boolean);
      if (inProject.length) inProject.forEach(add);
      else if (!files.length || files.every((p) => !path.isAbsolute(p))) add('(script)');
    }
  }
  return out;
}
