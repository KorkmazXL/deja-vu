// Which files does a shell command write? A small shell reader (not a regex scan):
// it follows cd's, variables, prefixes (sudo/env/timeout…), pipelines (xargs, | sh),
// find -exec, script files, heredocs, symlinks and inline scripts, and returns
// absolute paths. A guardrail, not a sandbox: code built at run time can't be followed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { touchesOwnFiles } from './checks.mjs';

const WRITE_HINT = new RegExp([
  'writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename(Sync)?\\(', 'unlink', 'rmSync', 'rmdirSync',
  'open\\([^)]*,\\s*[\'"][wax+]', 'open\\s*\\(\\s*\\w+\\s*,\\s*[\'"]\\+?[<>]', 'mode\\s*[:=]\\s*[\'"][wax+]',
  '\\.write_text', '\\.write_bytes', 'shutil\\.', 'os\\.(remove|rename|replace|open|system|popen)', 'O_WRONLY|O_APPEND|O_TRUNC|O_CREAT',
  'IO\\.(write|binwrite)', 'File\\.(write|open|new)', 'file_put_contents', 'fwrite', 'fputs', 'fopen\\([^)]*[\'"][wa]',
  'subprocess', 'popen', 'execSync', 'execFile', 'exec\\(', 'spawn', 'child_process', '\\bsystem\\s*\\(', '`[^`]*>',
].join('|'));
const PATH_LITERAL = /['"`](?:\+?[<>]{1,2}\s*)?((?:\/|\.\.?\/)?[\w@.\-/]*[\w-]\.\w{1,8}|\/[\w@.\-/]+)['"`]/g;
const STRING_LITERAL = /(['"`])((?:\\.|(?!\1).)*)\1/g;
const DEVICE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const INTERP = /^(python[\d.]*|node|nodejs|perl|ruby|php|deno|bun|Rscript|lua)$/;
const SHELL = /^(bash|sh|zsh|dash|ksh|fish)$/;
const EDITORS = /^(ex|vi|vim|nvim|ed|emacs|nano)$/;
const GIT_WRITES = /^(checkout|restore|apply|am|reset|stash|merge|rebase|cherry-pick|revert|pull|switch|clean|rm|mv)$/;
const MAX_SCRIPT = 200 * 1024;

const home = () => os.homedir();
const expandHome = (w) => (w === '~' ? home() : w.startsWith('~/') ? path.join(home(), w.slice(2)) : w);

// ---- parameter expansion: $X ${X} ${X:-d} ${X-d} ${X:=d} ${A[0]}
function param(inner, vars) {
  const m = inner.match(/^(\w+)(?:\[(\d+|@|\*)\])?(?:(:?[-=+?])(.*))?$/);
  if (!m) return null;
  const [, name, , op, def] = m;
  const val = name in vars ? vars[name] : name === 'HOME' ? home() : name === 'PWD' ? vars.__dir : undefined;
  if (!op) return val ?? null;
  const unset = val === undefined || (op.startsWith(':') && val === '');
  if (op.endsWith('-') || op.endsWith('=')) return unset ? def : val;
  if (op.endsWith('+')) return unset ? '' : def;
  return val ?? null;
}

// $(echo x), `printf x`: only literal echo/printf can be followed.
function substitute(inner, vars) {
  const words = lex(inner, vars)[0]?.words ?? [];
  if (words[0] === 'echo' || words[0] === 'printf') return words.slice(1).filter((w) => !/^-[neE]+$/.test(w)).join(' ');
  return null;
}

// ---- lexer
function lex(src, vars) {
  const cmds = [];
  let cur = { words: [], redirs: [], heredoc: null, herestring: null, opAfter: null };
  let pendingHeredoc = null;
  let i = 0;
  const n = src.length;

  const endCmd = (op = null) => {
    if (cur.words.length || cur.redirs.length || cur.heredoc !== null) { cur.opAfter = op; cmds.push(cur); }
    else if (cmds.length && op) cmds[cmds.length - 1].opAfter ??= op;
    cur = { words: [], redirs: [], heredoc: null, herestring: null, opAfter: null };
  };
  const dollar = () => { // at src[i] === '$'
    if (src[i + 1] === "'") { // $'…' ANSI-C quoting
      let w = ''; i += 2;
      while (i < n && src[i] !== "'") {
        if (src[i] === '\\' && i + 1 < n) { const e = src[i + 1]; w += { n: '\n', t: '\t', '\\': '\\', "'": "'" }[e] ?? e; i += 2; continue; }
        w += src[i++];
      }
      i++;
      return w;
    }
    if (src[i + 1] === '{') {
      const j = src.indexOf('}', i);
      const v = param(src.slice(i + 2, j < 0 ? n : j), vars);
      const raw = src.slice(i, j < 0 ? n : j + 1);
      i = j < 0 ? n : j + 1;
      return v ?? raw;
    }
    if (src[i + 1] === '(') {
      let depth = 0; const s = i;
      for (; i < n; i++) { if (src[i] === '(') depth++; else if (src[i] === ')' && --depth === 0) { i++; break; } }
      const raw = src.slice(s, i);
      return substitute(raw.slice(2, -1), vars) ?? raw;
    }
    const m = src.slice(i).match(/^\$(\w+)/);
    if (m) { i += m[0].length; return param(m[1], vars) ?? m[0]; }
    i++;
    return '$';
  };
  const readWord = () => {
    let w = '';
    while (i < n) {
      const c = src[i];
      if (/\s/.test(c) || ';&|()<>'.includes(c)) break;
      if (c === '\\' && i + 1 < n) { w += src[i + 1]; i += 2; continue; }
      if (c === "'") { const j = src.indexOf("'", i + 1); w += src.slice(i + 1, j < 0 ? n : j); i = j < 0 ? n : j + 1; continue; }
      if (c === '`') { const j = src.indexOf('`', i + 1); const inner = src.slice(i + 1, j < 0 ? n : j); i = j < 0 ? n : j + 1; w += substitute(inner, vars) ?? `\`${inner}\``; continue; }
      if (c === '"') {
        i++;
        while (i < n && src[i] !== '"') {
          if (src[i] === '\\' && i + 1 < n) { w += src[i + 1]; i += 2; continue; }
          if (src[i] === '$' && src[i + 1] !== "'") { w += dollar(); continue; }
          if (src[i] === '`') { const j = src.indexOf('`', i + 1); const inner = src.slice(i + 1, j < 0 ? n : j); i = j < 0 ? n : j + 1; w += substitute(inner, vars) ?? `\`${inner}\``; continue; }
          w += src[i++];
        }
        i++;
        continue;
      }
      if (c === '$') { w += dollar(); continue; }
      w += c; i++;
    }
    return w;
  };

  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      endCmd(';');
      i++;
      if (pendingHeredoc) {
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
    if (c === ';' || c === '(' || c === ')') { endCmd(';'); i++; continue; }
    if (c === '&' && src[i + 1] === '&') { endCmd('&&'); i += 2; continue; }
    if (c === '|' && src[i + 1] === '|') { endCmd('||'); i += 2; continue; }
    if (c === '|') { endCmd(src[i + 1] === '&' ? '|' : '|'); i += src[i + 1] === '&' ? 2 : 1; continue; }
    if (c === '&' && src[i + 1] !== '>') { endCmd('&'); i++; continue; }
    const r = src.slice(i).match(/^(\d*|&)(>>|>\||>&|>|<<<|<<-?|<&|<)/);
    if (r) {
      i += r[0].length;
      while (i < n && /[ \t]/.test(src[i])) i++;
      const w = readWord();
      const op = r[2];
      if (op === '<<' || op === '<<-') pendingHeredoc = { delim: w, cmd: cur };
      else if (op === '<<<') cur.herestring = w;
      else if (op === '<') cur.stdin = w;
      else if (op === '>&' ? !/^\d*-?$/.test(w) : op.startsWith('>')) cur.redirs.push(w);
      continue;
    }
    const w = readWord();
    if (w === '' && i < n && !/\s/.test(src[i])) i++;
    else cur.words.push(w);
  }
  endCmd(null);
  if (pendingHeredoc && pendingHeredoc.cmd.heredoc === null) pendingHeredoc.cmd.heredoc = '';
  return cmds;
}

// Top-level statements (newline, ";" outside quotes; heredoc bodies kept), so a VAR=x
// or cd in one statement affects the next ones.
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
      if (c === '\\' && q !== "'") { buf += src[i + 1] ?? ''; i += 2; continue; }
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === '\\') { buf += c + (src[i + 1] ?? ''); i += 2; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; buf += c; i++; continue; }
    if (c === '$' && src[i + 1] === "'") { q = "'"; buf += "$'"; i += 2; continue; }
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

// ---- command prefixes that run another command: strip them, keep what they change
const takesValue = {
  sudo: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T'], doas: ['-u', '-C'],
  timeout: ['-s', '-k', '--signal', '--kill-after'], nice: ['-n', '--adjustment'], ionice: ['-c', '-n', '-p'],
  env: ['-u', '--unset'], flock: ['-w', '-E', '--timeout', '--conflict-exit-code'], exec: ['-a'],
  xargs: ['-I', '-i', '-n', '-P', '-d', '-L', '-s', '-E', '-a', '--arg-file', '--max-args', '--max-procs', '--delimiter', '--replace'],
  stdbuf: [], nohup: [], setsid: [], time: [], command: [], builtin: [], chroot: ['--userspec', '--groups'], taskset: [], chrt: [],
  watch: ['-n', '-d', '--interval'], strace: ['-o', '-e', '-p'], unbuffer: [], caffeinate: [],
};

function stripPrefixes(words, ctx) {
  const out = { words, dir: ctx.dir, code: null, xargs: null, env: {} };
  let w = words;
  for (let guard = 0; guard < 8 && w.length; guard++) {
    const name = path.basename(w[0]);
    if (!(name in takesValue) && name !== 'script') break;
    if (name === 'script') { // script -qc "cmd" logfile
      const k = w.findIndex((x) => /^-\w*c$/.test(x) || x === '--command');
      if (k >= 0) out.code = w[k + 1];
      w = [];
      break;
    }
    const vals = takesValue[name];
    let k = 1;
    const opts = {};
    while (k < w.length && (w[k].startsWith('-') || (name === 'env' && /^[A-Za-z_]\w*=/.test(w[k])))) {
      const f = w[k];
      if (name === 'env' && /^[A-Za-z_]\w*=/.test(f)) { const e = f.indexOf('='); out.env[f.slice(0, e)] = f.slice(e + 1); k++; continue; }
      if (name === 'env' && (f === '-C' || f === '--chdir')) { out.dir = path.resolve(out.dir, expandHome(w[k + 1] ?? '')); k += 2; continue; }
      if (name === 'env' && f.startsWith('--chdir=')) { out.dir = path.resolve(out.dir, expandHome(f.slice(8))); k++; continue; }
      if (name === 'env' && (f === '-S' || f === '--split-string')) { w = [...w.slice(0, k), ...String(w[k + 1] ?? '').split(/\s+/).filter(Boolean), ...w.slice(k + 2)]; continue; }
      if (name === 'flock' && (f === '-c' || f === '--command')) { out.code = w[k + 1]; w = []; break; }
      if (vals.includes(f)) { opts[f] = w[k + 1]; k += 2; continue; }
      if (/^-\w$/.test(f) === false && f.includes('=')) { k++; continue; }
      k++;
    }
    if (!w.length) break;
    if (name === 'timeout' && /^[\d.]+[smhd]?$/.test(w[k] ?? '')) k++;
    if (name === 'flock' && w[k]) k++; // lock file
    if (name === 'chroot' && w[k]) k++; // new root
    if (name === 'taskset' && w[k]) k++;
    if (name === 'chrt' && w[k]) k++;
    if (name === 'xargs') out.xargs = { replace: opts['-I'] ?? opts['-i'] ?? opts['--replace'] ?? null, file: opts['-a'] ?? opts['--arg-file'] ?? null };
    w = w.slice(k);
  }
  out.words = w;
  return out;
}

const nonFlags = (words) => words.slice(1).filter((w) => w && !w.startsWith('-'));

function inlineCode(words) {
  for (let k = 1; k < words.length - 1; k++) {
    if (/^-(c|e|E|r|-eval|-command|p|pe|ne|pi|lne|i?e)$/.test(words[k]) || /^-\w*[ceE]$/.test(words[k])) return words[k + 1];
  }
  return null;
}

function readScript(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_SCRIPT) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// What a pipeline feeds into the next command: literal text, if we can know it.
function pipeText(prev, dir) {
  if (!prev) return null;
  if (prev.heredoc !== null && prev.heredoc !== undefined) return prev.heredoc;
  if (prev.herestring) return prev.herestring;
  const name = prev.name;
  if (name === 'echo' || name === 'printf') return prev.words.slice(1).filter((w) => !/^-[neE]+$/.test(w)).join(' ').replace(/\\n/g, '\n');
  if (name === 'cat' && prev.words.length > 1) return nonFlags(prev.words).map((f) => readScript(path.resolve(dir, f)) ?? '').join('\n');
  if (name === 'find' || name === 'ls') return nonFlags(prev.words).filter((w) => !/[*?[]/.test(w)).map((r) => path.join(path.resolve(dir, r), '(found)')).join('\n');
  return null;
}

// ---- one command: which files does it write?
function analyze(words, c, ctx) {
  const { add, recurse } = ctx;
  let dir = ctx.dir;
  const name = words.length ? path.basename(words[0]) : '';
  if (!name) return;
  const args = nonFlags(words);
  const opt = (...flags) => {
    for (let k = 1; k < words.length; k++) {
      for (const f of flags) {
        if (words[k] === f) return words[k + 1];
        if (f.startsWith('--') && words[k].startsWith(f + '=')) return words[k].slice(f.length + 1);
        if (!f.startsWith('--') && words[k].startsWith(f) && words[k].length > f.length && /^-\w$/.test(f) && !words[k].startsWith('--')) {
          // -ofile style (sort -oFILE), but not grouped flags like -xf
          if (['-o', '-O', '-C', '-d', '-t', '-P'].includes(f) && /^-[oOCdtP][^-]/.test(words[k]) && words[k].length > 2 && !/^-[a-z]{2,4}$/.test(words[k])) return words[k].slice(2);
        }
      }
    }
    return null;
  };

  if (name === 'tee') return args.forEach((a) => add(dir, a));
  if ((name === 'sed' || name === 'perl') && words.some((w) => /^-\w*i/.test(w) || /^--in-place(=.*)?$/.test(w))) {
    const files = args.filter((a) => !/^s(.).*\1.*\1\w*$/.test(a) && !/^(-?e|[\d,$]*[dpi])$/.test(a));
    return add(dir, files.at(-1));
  }
  if (name === 'awk' || name === 'gawk' || name === 'mawk' || name === 'nawk') {
    const prog = words.slice(1).find((w) => !w.startsWith('-')) ?? '';
    for (const m of prog.matchAll(/>>?\s*"([^"]+)"/g)) add(dir, m[1]);
    if (words.some((w) => w === 'inplace' || w === '-i')) args.slice(1).forEach((a) => add(dir, a));
    return;
  }
  if (EDITORS.test(name)) {
    const files = [];
    for (let k = 1; k < words.length; k++) {
      if (['-c', '--cmd', '-S', '-u', '-i', '-T', '--eval', '-l'].includes(words[k])) { k++; continue; }
      if (!words[k].startsWith('-') && !words[k].startsWith('+')) files.push(words[k]);
    }
    if (!words.includes('-R') && name !== 'view') files.forEach((f) => add(dir, f));
    return;
  }
  if (['cp', 'install', 'ln', 'mv', 'rsync', 'scp'].includes(name)) {
    const t = opt('-t', '--target-directory');
    const srcs = args.filter((a) => a !== t);
    if (name === 'mv') srcs.slice(0, t ? undefined : -1).forEach((s) => add(dir, s)); // moved away
    if (t) srcs.forEach((s) => add(dir, path.join(t, path.basename(s))));
    else if (args.length) add(dir, args.at(-1));
    return;
  }
  if (name === 'dd') { const of = words.find((w) => w.startsWith('of=')); if (of) add(dir, of.slice(3)); return; }
  if (['rm', 'touch', 'truncate', 'unlink', 'rmdir', 'shred', 'chmod', 'mkdir'].includes(name)) {
    const a = name === 'chmod' ? args.slice(1) : args;
    return a.forEach((x) => add(dir, x));
  }
  if (name === 'sort' || name === 'shuf' || name === 'uniq') { const o = opt('-o', '--output'); if (o) add(dir, o); if (name === 'uniq' && args.length > 1) add(dir, args[1]); return; }
  if (name === 'split' || name === 'csplit') { add(dir, path.join(path.dirname(args.at(-1) ?? '.'), '(split)')); return; }
  if (name === 'curl') { const o = opt('-o', '--output'); if (o) add(dir, o); if (words.some((w) => /^-\w*O/.test(w) || w === '--remote-name')) add(dir, '(curl)'); return; }
  if (name === 'wget') { const o = opt('-O', '--output-document'); if (o && o !== '-') add(dir, o); else if (!o) add(opt('-P', '--directory-prefix') ?? dir, '(wget)'); return; }
  if (name === 'tar' || name === 'bsdtar') {
    // the mode is the first argument (xf, -xzf) or a long option; file names don't count
    const extracting = /^-?[a-wyzA-Z]*x[a-zA-Z]*$/.test(words[1] ?? '') || words.some((w) => w === '--extract' || w === '--get' || (/^-[a-zA-Z]*x[a-zA-Z]*$/.test(w)));
    if (extracting) add(opt('-C', '--directory') ? path.resolve(dir, opt('-C', '--directory')) : dir, '(tar)');
    return;
  }
  if (name === 'unzip') { if (!words.some((w) => /^-\w*[lt]/.test(w))) add(opt('-d') ? path.resolve(dir, opt('-d')) : dir, '(unzip)'); return; }
  if (name === 'patch') {
    const d = opt('-d', '--directory');
    const pdir = d ? path.resolve(dir, d) : dir;
    const target = args.find((a) => !a.endsWith('.patch') && !a.endsWith('.diff') && a !== opt('-i', '--input'));
    if (!words.includes('--dry-run')) { if (target) add(pdir, target); add(pdir, '(patch)'); }
    return;
  }
  if (name === 'git') {
    let k = 1;
    let gdir = dir;
    while (k < words.length && words[k].startsWith('-')) {
      const f = words[k];
      if (f === '-C' && words[k + 1]) { gdir = path.resolve(gdir, expandHome(words[k + 1])); k += 2; continue; }
      if (f === '--work-tree' && words[k + 1]) { gdir = path.resolve(gdir, expandHome(words[k + 1])); k += 2; continue; }
      if (f.startsWith('--work-tree=')) { gdir = path.resolve(gdir, expandHome(f.slice(12))); k++; continue; }
      if (['-c', '--git-dir', '--namespace'].includes(f)) { k += 2; continue; }
      k++;
    }
    const sub = words[k];
    const rest = words.slice(k + 1);
    if (!sub || !GIT_WRITES.test(sub)) return;
    if (sub === 'stash' && ['list', 'show'].includes(rest[0])) return;
    if (sub === 'clean' && rest.some((w) => w === '--dry-run' || /^-\w*n/.test(w))) return;
    if (sub === 'apply' && rest.some((w) => ['--check', '--stat', '--numstat', '--summary'].includes(w))) return;
    const sd = rest.find((w) => w.startsWith('--directory='));
    add(sd ? path.resolve(gdir, sd.slice(12)) : gdir, '(git)');
    return;
  }
  if (name === 'find') {
    const roots = [];
    let k = 1;
    while (k < words.length && !/^[-(!]/.test(words[k])) roots.push(words[k++]);
    const rootDirs = (roots.length ? roots : ['.']).map((r) => path.resolve(dir, expandHome(r)));
    const writes = words.includes('-delete') || words.some((w) => /^-f(print|printf|ls|print0)$/.test(w));
    if (writes) rootDirs.forEach((r) => add(r, '(found)'));
    for (let e = 0; e < words.length; e++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(words[e])) continue;
      let end = e + 1;
      while (end < words.length && words[end] !== ';' && words[end] !== '+') end++;
      const inner = words.slice(e + 1, end);
      for (const r of rootDirs) analyze(inner.map((w) => (w === '{}' ? path.join(r, '(found)') : w)), c, { ...ctx, dir: r });
      e = end;
    }
    return;
  }
  if (SHELL.test(name) || name === 'source' || name === '.') {
    const code = SHELL.test(name) ? inlineCode(words) : null;
    if (code !== null) return recurse(code, dir);
    const file = SHELL.test(name) ? args[0] : args[0];
    if (file && file !== '-') { const body = readScript(path.resolve(dir, expandHome(file))); if (body !== null) return recurse(body, path.dirname(path.resolve(dir, file)) === dir ? dir : dir); }
    const fed = c.heredoc ?? c.herestring ?? pipeText(ctx.prev, dir);
    if (fed) recurse(fed, dir);
    return;
  }
  if (name === 'eval') return recurse(args.join(' '), dir);
  if (INTERP.test(name)) {
    let code = inlineCode(words);
    if (code === null && (args[0] === '-' || !args.length)) code = c.heredoc ?? c.herestring ?? pipeText(ctx.prev, dir);
    if (code === null && args[0]) code = readScript(path.resolve(dir, expandHome(args[0])));
    if (!code || !WRITE_HINT.test(code)) return;
    let found = false;
    for (const m of code.matchAll(PATH_LITERAL)) { if (!/^(fs|os|path|utf-?8)$/i.test(m[1])) { add(dir, m[1]); found = true; } }
    for (const m of code.matchAll(STRING_LITERAL)) { // shell commands inside the script
      if (/[>|]|\b(sed|tee|cp|mv|rm|touch|dd)\b/.test(m[2])) { const before = ctx.count(); recurse(m[2].replace(/\\n/g, '\n'), dir); if (ctx.count() > before) found = true; }
    }
    if (!found) add(dir, '(script)');
  }
}

// Visit each simple command with the folder it runs in.
export function walkShell(cmd, cwd, visit, vars = {}) {
  let dir = path.resolve(cwd);
  let src = String(cmd ?? '').replace(/\\\r?\n/g, ' '); // line continuations
  src = src.replace(/(^|[\s;&|(])([A-Za-z_]\w*)=\(([^)]*)\)/g, (m, pre, name, items) => { // arrays: keep the first item
    const first = items.trim().split(/\s+/)[0] ?? '';
    vars[name] = first.replace(/^['"]|['"]$/g, '');
    return pre;
  });
  for (const st of splitTopLevel(src)) {
    vars.__dir = dir;
    let prev = null;
    for (const c of lex(st, vars)) {
      let words = c.words.slice();
      const local = {};
      while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) {
        const e = words[0].indexOf('=');
        local[words[0].slice(0, e)] = expandHome(words[0].slice(e + 1));
        words.shift();
      }
      if (!words.length) Object.assign(vars, local);
      while (['do', 'then', 'else', 'elif', '{', '!', 'if', 'while', 'until', 'time'].includes(words[0])) words.shift();
      if (!words.length || ['done', 'fi', '}', 'esac'].includes(words[0])) { prev = c; continue; }
      if (['export', 'declare', 'local', 'readonly', 'typeset'].includes(words[0])) {
        for (const w of words.slice(1)) { const m = w.match(/^([A-Za-z_]\w*)=(.*)$/); if (m) vars[m[1]] = expandHome(m[2]); }
        prev = c; continue;
      }
      if (words[0] === 'for' && words[2] === 'in') { vars[words[1]] = words[3] ?? ''; prev = c; continue; }
      if (words[0] === 'read' && (c.herestring || prev)) {
        const v = nonFlags(words).at(-1);
        const text = c.herestring ?? pipeText(prev, dir);
        if (v && text) vars[v] = text.split('\n')[0].trim();
        prev = c; continue;
      }
      const pre = stripPrefixes(words, { dir });
      words = pre.words;
      const name = words.length ? path.basename(words[0]) : '';
      if (name === 'cd' || name === 'pushd') {
        const arg = expandHome(words.slice(1).find((w) => !w.startsWith('-')) ?? home());
        let next = path.resolve(pre.dir, arg);
        const cdpath = local.CDPATH ?? vars.CDPATH ?? process.env.CDPATH;
        if (!path.isAbsolute(arg) && !arg.startsWith('.') && cdpath && !fs.existsSync(next)) {
          const hit = cdpath.split(':').map((p) => path.resolve(p || '.', arg)).find((p) => fs.existsSync(p));
          if (hit) next = hit;
        }
        dir = next;
        vars.__dir = dir;
        prev = c; continue;
      }
      visit({ ...c, words, name, dir: pre.dir, code: pre.code, xargs: pre.xargs, prev, prevDir: dir });
      prev = { ...c, words, name };
    }
  }
}

// Absolute paths a command writes. Pseudo targets end in "(git)", "(script)", "(found)", …
export function shellWrites(cmd, cwd, vars = {}, depth = 0) {
  const out = [];
  const push = (abs) => { if (!out.includes(abs)) out.push(abs); };
  const add = (dir, p) => {
    if (!p || DEVICE.test(p) || /^&?\d+$/.test(p) || p.includes('$(') || p.includes('`') || /^\$/.test(p) || /^[\w.-]+@?[\w.-]*:/.test(p) && !p.startsWith('/')) return;
    let abs = path.resolve(dir, expandHome(p));
    try { abs = fs.realpathSync(abs); } catch { // follow symlinks; for new files, their folder
      try { abs = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch { /* keep */ }
    }
    push(abs);
  };
  if (depth > 4) return out;
  const recurse = (code, dir) => shellWrites(code, dir, { ...vars }, depth + 1).forEach(push);
  walkShell(cmd, cwd, (c) => {
    if (touchesOwnFiles(c.words.join(' '))) return; // Déjà Vu's own CLI (rethink, annotate…)
    for (const r of c.redirs) add(c.dir, r);
    const ctx = { dir: c.dir, add, recurse, prev: c.prev, count: () => out.length };
    if (c.code !== null && c.code !== undefined) return recurse(c.code, c.dir);
    if (c.xargs) {
      // xargs: input comes from the pipe (or -a file)
      const text = c.xargs.file ? readScript(path.resolve(c.dir, c.xargs.file)) : pipeText(c.prev, c.dir);
      const inputs = (text ?? '').split(/\s+/).filter(Boolean);
      const words = c.words.length ? c.words : ['echo'];
      if (!inputs.length) { analyze(words, c, ctx); return; }
      for (const inp of inputs) {
        const w = c.xargs.replace ? words.map((x) => x.split(c.xargs.replace).join(inp)) : [...words, inp];
        analyze(w, c, ctx);
      }
      return;
    }
    analyze(c.words, c, ctx);
  }, vars);
  return out;
}

// Project-relative view, for callers that work inside one known project.
export function writeTargets(cmd, cwd) {
  let root = path.resolve(cwd);
  try { root = fs.realpathSync(root); } catch { /* keep */ }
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
