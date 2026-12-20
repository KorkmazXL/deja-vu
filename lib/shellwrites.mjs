// Which files does a shell command write? A small shell reader (not a regex scan):
// it follows `cd`s in order, expands simple variables, looks inside `bash -c`,
// `git -C`, subshells, heredocs and inline scripts, and returns absolute paths.
// It is a guardrail, not a sandbox: `eval` of computed strings can't be followed.
import os from 'node:os';
import path from 'node:path';
import { touchesOwnFiles } from './checks.mjs';

const WRITE_HINT = /writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|unlink|rmSync|rmdirSync|open\([^)]*,\s*['"][wax+]|\.write_text|\.write_bytes|shutil\.|os\.(remove|rename|replace)|File\.(write|open)|fopen\([^)]*['"][wa]/;
const PATH_LITERAL = /['"`]((?:\/|\.\.?\/)?[\w@.\-/]*[\w-]\.\w{1,8}|\/[\w@.\-/]+)['"`]/g;
const DEVICE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const PREFIXES = new Set(['sudo', 'command', 'builtin', 'exec', 'nohup', 'time', 'env', 'nice', 'stdbuf', 'timeout', 'xargs']);
const INTERP = /^(python[\d.]*|node|nodejs|perl|ruby|php|deno|bun)$/;
const SHELL = /^(bash|sh|zsh|dash|ksh)$/;
const GIT_WRITES = /^(checkout|restore|apply|am|reset|stash|merge|rebase|cherry-pick|revert|pull|switch|clean|rm|mv)$/;

const home = () => os.homedir();
const expandHome = (w) => (w === '~' ? home() : w.startsWith('~/') ? path.join(home(), w.slice(2)) : w);

// ---- lexer: words (quotes removed, content kept, simple $VARs expanded), separators,
// redirections and heredoc bodies.
function lex(src, vars) {
  const cmds = [];
  let cur = { words: [], redirs: [], heredoc: null };
  let pendingHeredoc = null;
  let i = 0;
  const n = src.length;

  const expand = (name) => (name in vars ? vars[name] : name === 'HOME' ? home() : name === 'PWD' ? vars.__dir : `$${name}`);
  const endCmd = () => {
    if (cur.words.length || cur.redirs.length || cur.heredoc !== null) cmds.push(cur);
    cur = { words: [], redirs: [], heredoc: null };
  };
  const readWord = () => {
    let w = '';
    while (i < n) {
      const c = src[i];
      if (/\s/.test(c) || ';&|()<>'.includes(c)) break;
      if (c === '\\' && i + 1 < n) { w += src[i + 1]; i += 2; continue; }
      if (c === "'") { const j = src.indexOf("'", i + 1); w += src.slice(i + 1, j < 0 ? n : j); i = j < 0 ? n : j + 1; continue; }
      if (c === '"') {
        i++;
        while (i < n && src[i] !== '"') {
          if (src[i] === '\\' && i + 1 < n) { w += src[i + 1]; i += 2; continue; }
          if (src[i] === '$') { const m = src.slice(i).match(/^\$(?:\{(\w+)\}|(\w+))/); if (m) { w += expand(m[1] ?? m[2]); i += m[0].length; continue; } }
          w += src[i++];
        }
        i++;
        continue;
      }
      if (c === '$') {
        const m = src.slice(i).match(/^\$(?:\{(\w+)\}|(\w+))/);
        if (m) { w += expand(m[1] ?? m[2]); i += m[0].length; continue; }
        if (src[i + 1] === '(') { // $(...) command substitution: opaque
          let depth = 0; const s = i;
          for (; i < n; i++) { if (src[i] === '(') depth++; else if (src[i] === ')' && --depth === 0) { i++; break; } }
          w += src.slice(s, i);
          continue;
        }
      }
      w += c; i++;
    }
    return w;
  };

  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      endCmd();
      i++;
      if (pendingHeredoc) { // body runs until the delimiter line
        const lines = src.slice(i).split('\n');
        let k = 0;
        while (k < lines.length && lines[k].replace(/^\t+/, '').trim() !== pendingHeredoc.delim) k++;
        pendingHeredoc.cmd.heredoc = lines.slice(0, k).join('\n');
        i += lines.slice(0, Math.min(k + 1, lines.length)).join('\n').length + 1;
        pendingHeredoc = null;
      }
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(src[i - 1]))) { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === ';' || c === '(' || c === ')') { endCmd(); i++; continue; }
    if (c === '&' && src[i + 1] === '&') { endCmd(); i += 2; continue; }
    if (c === '|' && src[i + 1] === '|') { endCmd(); i += 2; continue; }
    if (c === '|') { endCmd(); i++; continue; }
    if (c === '&' && src[i + 1] !== '>') { endCmd(); i++; continue; }
    const r = src.slice(i).match(/^(\d*|&)(>>|>\||>&|>|<<<|<<-?|<&|<)/);
    if (r) {
      i += r[0].length;
      while (i < n && /[ \t]/.test(src[i])) i++;
      const w = readWord();
      const op = r[2];
      if (op === '<<' || op === '<<-') pendingHeredoc = { delim: w, cmd: cur };
      else if (op === '>&' ? !/^\d*-?$/.test(w) : op.startsWith('>')) cur.redirs.push(w);
      continue;
    }
    const w = readWord();
    if (w === '' && i < n && !/\s/.test(src[i])) i++;
    else cur.words.push(w);
  }
  endCmd();
  return cmds;
}

// Top-level statements at newlines and ";" outside quotes, heredoc bodies kept with
// their command, so a VAR=x or cd in one statement affects the next ones.
function splitTopLevel(src) {
  const out = [];
  let buf = '';
  let i = 0;
  let q = null;
  let delim = null;
  while (i < src.length) {
    const c = src[i];
    if (q) {
      buf += c;
      if (c === '\\' && q === '"') { buf += src[i + 1] ?? ''; i += 2; continue; }
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"') { q = c; buf += c; i++; continue; }
    if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = src.slice(i).match(/^<<-?\s*(['"]?)(\w+)\1/);
      if (m) delim = m[2];
    }
    if (c === '\n' && delim) {
      const rest = src.slice(i + 1).split('\n');
      let k = 0;
      while (k < rest.length && rest[k].replace(/^\t+/, '').trim() !== delim) k++;
      const body = rest.slice(0, Math.min(k + 1, rest.length)).join('\n');
      buf += '\n' + body;
      i += body.length + 1;
      delim = null;
      continue;
    }
    if (c === '\n' || (c === ';' && src[i + 1] !== ';')) { out.push(buf); buf = ''; i++; continue; }
    buf += c; i++;
  }
  out.push(buf);
  return out.filter((s) => s.trim());
}

// Visit each simple command with the folder it runs in.
export function walkShell(cmd, cwd, visit, vars = {}) {
  let dir = path.resolve(cwd);
  for (const st of splitTopLevel(String(cmd ?? ''))) {
    vars.__dir = dir;
    for (const c of lex(st, vars)) {
      const words = c.words.slice();
      let assignedOnly = true;
      while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) {
        const eq = words[0].indexOf('=');
        if (c.words.length === words.length && words.length === 1) vars[words[0].slice(0, eq)] = expandHome(words[0].slice(eq + 1));
        else if (assignedOnly && words.every((w) => /^[A-Za-z_]\w*=/.test(w))) vars[words[0].slice(0, eq)] = expandHome(words[0].slice(eq + 1));
        words.shift();
      }
      assignedOnly = false;
      if (['export', 'declare', 'local', 'readonly', 'typeset'].includes(words[0])) {
        for (const w of words.slice(1)) { const m = w.match(/^([A-Za-z_]\w*)=(.*)$/); if (m) vars[m[1]] = expandHome(m[2]); }
        continue;
      }
      while (words.length && PREFIXES.has(path.basename(words[0]))) {
        words.shift();
        while (words.length && (/^-/.test(words[0]) || /^[A-Za-z_]\w*=/.test(words[0]) || /^\d+[smhd]?$/.test(words[0]))) words.shift();
      }
      const name = words.length ? path.basename(words[0]) : '';
      if (name === 'cd' || name === 'pushd') {
        const arg = words.slice(1).find((w) => !w.startsWith('-'));
        dir = path.resolve(dir, expandHome(arg ?? home()));
        vars.__dir = dir;
        continue;
      }
      visit({ ...c, words, name, dir });
    }
  }
}

const nonFlags = (words) => words.slice(1).filter((w) => w && !w.startsWith('-'));

function inlineCode(words) {
  for (let k = 1; k < words.length - 1; k++) {
    if (/^-(c|e|-eval|p|pe|ne|pi|lne|i?e)$/.test(words[k]) || /^-\w*[ce]$/.test(words[k])) return words[k + 1];
  }
  return null;
}

// Absolute paths a command writes. Pseudo targets: "<dir>/(git)", "<dir>/(script)", "<dir>/(patch)".
export function shellWrites(cmd, cwd, vars = {}) {
  const out = [];
  const push = (abs) => { if (!out.includes(abs)) out.push(abs); };
  const add = (dir, p) => {
    if (!p || DEVICE.test(p) || /^&?\d+$/.test(p) || p.includes('$(') || p.startsWith('$')) return;
    push(path.resolve(dir, expandHome(p)));
  };
  walkShell(cmd, cwd, (c) => {
    const { words, name, dir } = c;
    if (touchesOwnFiles(words.join(' '))) return; // Déjà Vu's own CLI (rethink, annotate…)
    for (const r of c.redirs) add(dir, r);
    if (!name) return;
    const args = nonFlags(words);
    if (name === 'tee') args.forEach((a) => add(dir, a));
    else if ((name === 'sed' || name === 'perl') && words.some((w) => /^-\w*i/.test(w) || w === '--in-place')) {
      const files = args.filter((a) => !/^s(.).*\1.*\1\w*$/.test(a) && !/^(-?e|[\d,$]*[dpi])$/.test(a));
      add(dir, files.at(-1));
    } else if (['cp', 'install', 'ln'].includes(name)) add(dir, args.at(-1));
    else if (name === 'dd') { const of = words.find((w) => w.startsWith('of=')); if (of) add(dir, of.slice(3)); }
    else if (['mv', 'rm', 'touch', 'truncate', 'unlink', 'rmdir', 'shred'].includes(name)) args.forEach((a) => add(dir, a));
    else if (name === 'git') {
      let k = 1;
      let gdir = dir;
      while (k < words.length && words[k].startsWith('-')) {
        if (words[k] === '-C' && words[k + 1]) { gdir = path.resolve(gdir, expandHome(words[k + 1])); k += 2; continue; }
        if (['-c', '--git-dir', '--work-tree'].includes(words[k])) { k += 2; continue; }
        k++;
      }
      const sub = words[k];
      if (sub && GIT_WRITES.test(sub) && !(sub === 'stash' && ['list', 'show'].includes(words[k + 1]))) add(gdir, '(git)');
    } else if (name === 'patch') add(dir, '(patch)');
    else if (SHELL.test(name)) {
      const code = inlineCode(words) ?? (c.heredoc !== null && !args.length ? c.heredoc : null);
      if (code) shellWrites(code, dir, { ...vars }).forEach(push);
    } else if (name === 'eval') shellWrites(args.join(' '), dir, { ...vars }).forEach(push);
    else if (INTERP.test(name)) {
      const code = inlineCode(words) ?? (c.heredoc !== null && (args[0] === '-' || !args.length) ? c.heredoc : null);
      if (code && WRITE_HINT.test(code)) {
        const files = [...code.matchAll(PATH_LITERAL)].map((m) => m[1]).filter((p) => !/^(fs|os|path|utf-?8)$/i.test(p));
        if (files.length) files.forEach((f) => add(dir, f));
        else add(dir, '(script)');
      }
    }
  }, vars);
  return out;
}

// Project-relative view, for callers that work inside one known project.
export function writeTargets(cmd, cwd) {
  const root = path.resolve(cwd);
  return shellWrites(cmd, root).map((abs) => {
    const rel = path.relative(root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const f = rel.split(path.sep).join('/');
    return f.startsWith('.dejavu/') ? null : f;
  }).filter(Boolean).filter((f, i, a) => a.indexOf(f) === i);
}

// The folder a command's check segment runs in, after any cd's before it.
export function dirOfCheck(cmd, cwd, isCheck) {
  let found = null;
  walkShell(cmd, cwd, (c) => { if (!found && isCheck(c.words.join(' '))) found = c.dir; });
  return found ?? path.resolve(cwd);
}
