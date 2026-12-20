// Turns one Claude Code hook event into a ledger update and (maybe) a reply.
import fs from 'node:fs';
import path from 'node:path';
import { isCheckCommand, looksFailed, exitCodeMasked, checkKey, touchesOwnFiles, stripQuotes, isPartialCheck } from './checks.mjs';
import { splitFailures } from './fingerprint.mjs';
import { loadLedger, saveLedger, recordFailure, recordEdit, recordSuccess } from './ledger.mjs';
import { historyText, blockText, sessionText, nudgeText } from './messages.mjs';
import { loadConfig } from './config.mjs';
import { snapshotGood, readGood } from './git.mjs';
import { shellWrites, dirOfCheck } from './shellwrites.mjs';
import { projectRoot } from './root.mjs';
import { listProjects, touchProject } from './registry.mjs';

// Source files a test file loads (require/import of relative paths), relative to the project.
function testImports(root, testFile) {
  if (!testFile) return [];
  const abs = path.resolve(root, testFile);
  let src;
  try { src = fs.readFileSync(abs, 'utf8'); } catch { return []; }
  const out = [];
  const specs = [...src.matchAll(/(?:require\(\s*|from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  for (const sp of specs) {
    const base = path.resolve(path.dirname(abs), sp);
    for (const cand of [base, ...['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py'].map((x) => base + x), path.join(base, 'index.js'), path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { out.push(path.relative(root, cand).split(path.sep).join('/')); break; }
    }
  }
  // python: "from pkg.mod import x" / "import pkg.mod"
  for (const m of src.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
    const mod = (m[1] ?? m[2]).replace(/\./g, '/');
    for (const cand of [`${mod}.py`, `src/${mod}.py`, `${mod}/__init__.py`]) if (fs.existsSync(path.join(root, cand))) out.push(cand);
  }
  return out;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const DAY = 24 * 3600 * 1000;

// Notes and docs are not fix attempts, and stay editable while edits are paused.
const isDoc = (f) => /\.(md|markdown|txt|rst|adoc|log)$/i.test(f) || /(^|\/)(README|CHANGELOG|LICENSE|NOTES)[^/]*$/i.test(f);

// stdout sent to a file or /dev/null: the exit code is real, the output isn't here.
const outputRedirected = (cmd) => /(^|[^\d&>])1?>>?\s*[^&\s]/.test(stripQuotes(cmd));

const reply = (event, extra) => ({ hookSpecificOutput: { hookEventName: event, ...extra } });
const ledgerExists = (root) => fs.existsSync(path.join(root, '.dejavu', 'ledger.json'));

// The known-good point: in the ledger, or (for projects that never failed) in git.
const goodOf = (l, root) => l.good ?? readGood(root);

function firstLine(s) {
  return String(s ?? '').split(/\r?\n/).map((x) => x.trim()).find(Boolean)?.slice(0, 80) ?? '';
}

function editSummary(input = {}) {
  if (input.new_string != null) return firstLine(input.new_string);
  if (Array.isArray(input.edits) && input.edits[0]) return firstLine(input.edits[0].new_string);
  if (input.content != null) return 'rewrote file';
  if (input.new_source != null) return firstLine(input.new_source);
  return '';
}

const rel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
const inside = (root, abs) => { const r = path.relative(root, abs); return !r.startsWith('..') && !path.isAbsolute(r); };

// Nearest existing folder (a file may not exist yet).
function existingDir(p) {
  let d = p;
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

// Group absolute write targets by the project they fall in.
function byProject(abs) {
  const groups = new Map();
  for (const a of abs) {
    const root = projectRoot(existingDir(path.dirname(a)));
    if (!inside(root, a)) continue;
    const f = rel(root, a);
    if (f.startsWith('.dejavu/') || isDoc(f)) continue;
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(f);
  }
  return groups;
}

// The most recent open error of the same check.
function openErrorOf(l, key) {
  return Object.values(l.entries)
    .filter((e) => !e.resolved && checkKey(e.check) === key)
    .sort((a, b) => b.lastAt - a.lastAt)[0] ?? null;
}

// Any repeating error that pauses edits in this session — not just the latest one.
export function lockingEntry(l, sessionId, cfg) {
  return Object.values(l.entries)
    .filter((e) => !e.resolved && !e.muted
      && !(sessionId && e.session && sessionId !== e.session)
      && e.count >= cfg.thresholds.block && (e.rethinkAt ?? 0) < e.count)
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)[0] ?? null;
}

const deny = (root, l, e, cfg, extra = '') => reply('PreToolUse', {
  permissionDecision: 'deny',
  permissionDecisionReason: blockText(e, cfg.language, e.count >= cfg.thresholds.rollback && !!goodOf(l, root)) + extra,
});

function notes(root, l, entries, cfg) {
  const shown = entries.filter((e) => !e.muted && e.count >= cfg.thresholds.inject).sort((a, b) => b.count - a.count).slice(0, 2);
  const good = !!goodOf(l, root);
  return shown.map((e) => historyText(e, cfg.language, e.count >= cfg.thresholds.rollback && good)).join('\n\n');
}

function onFailure(ev, root, now, cfg, output, key, partial) {
  const l = loadLedger(root);
  const { failures, passed } = splitFailures(output, root, key);
  const touched = [];
  for (const f of failures) {
    let id = f.id;
    if (partial && !l.entries[id]) {
      // A piped/redirected run shows a fragment (or nothing): only count it against the
      // check's error that is already open, never open a new one.
      const same = f.test ? null : openErrorOf(l, key);
      if (!same) continue;
      id = same.id;
    }
    const e = recordFailure(l, { check: key, fp: id, label: f.label, now, test: f.test, file: f.file });
    e.session = ev.session_id ?? null;
    e.related = [...new Set([...(e.related ?? []), ...(f.paths ?? []), ...testImports(root, e.file)])].slice(0, 30);
    touched.push(e);
  }
  // Tests that passed in this same full run are fixed.
  if (!partial && passed.length) recordSuccess(l, { check: key, now, goodRef: null, partial: true, passedTests: passed });
  if (!touched.length) {
    return reply(ev.hook_event_name, { additionalContext: nudgeText(ev.tool_input.command, cfg.language, ev.hook_event_name === 'PostToolUseFailure') });
  }
  saveLedger(root, l);
  touchProject(root, now);
  const text = notes(root, l, touched, cfg);
  return text ? reply(ev.hook_event_name, { additionalContext: text }) : null;
}

function otherProjects(root, now) {
  const out = [];
  for (const [r, at] of Object.entries(listProjects()).sort((a, b) => b[1] - a[1])) {
    if (r === root || now - at > 14 * DAY || !fs.existsSync(r)) continue;
    const cfg = loadConfig(r);
    const n = Object.values(loadLedger(r).entries).filter((e) => !e.resolved && !e.muted && e.count >= cfg.thresholds.inject).length;
    if (n) out.push({ root: r, n, language: cfg.language });
    if (out.length >= 3) break;
  }
  return out;
}

const hasOwnConfig = (root) => fs.existsSync(path.join(root, '.dejavu', 'config.json'));

export function handle(ev, ctx = {}) {
  if (!ev || typeof ev !== 'object') return null;
  const sessionCwd = path.resolve(ctx.cwd || ev.cwd || process.cwd());
  const now = ctx.now ?? Date.now();
  const name = ev.hook_event_name;
  const tool = ev.tool_name;
  const sid = ev.session_id;

  if (name === 'SessionStart') {
    const root = projectRoot(sessionCwd);
    const cfg = loadConfig(root);
    const l = loadLedger(root);
    const open = Object.values(l.entries).filter((e) => !e.resolved && !e.muted && e.count >= cfg.thresholds.inject);
    const others = otherProjects(root, now);
    if (!open.length && !others.length) return null;
    const lang = hasOwnConfig(root) || !others.length ? cfg.language : others[0].language;
    return reply(name, { additionalContext: sessionText(open, lang, others) });
  }

  if (tool === 'Bash') {
    const cmd = ev.tool_input?.command;
    if (typeof cmd !== 'string') return null;
    const isCheck = isCheckCommand(cmd);

    // Shell commands that write project files are edits too — in whichever project
    // the written file lives, however the command got there.
    if (!isCheck && (name === 'PreToolUse' || name === 'PostToolUse')) {
      const groups = byProject(shellWrites(cmd, sessionCwd));
      for (const [root, files] of groups) {
        if (!ledgerExists(root)) continue;
        const cfg = loadConfig(root);
        const l = loadLedger(root);
        if (name === 'PreToolUse') {
          const e = lockingEntry(l, sid, cfg);
          if (e) return deny(root, l, e, cfg, cfg.language === 'tr' ? ' (Dosyaya yazan kabuk komutları da durduruldu.)' : ' (This includes shell commands that write files.)');
        } else {
          for (const file of files) recordEdit(l, { file, summary: `shell: ${cmd.split('\n')[0].slice(0, 70)}`, now, session: sid });
          saveLedger(root, l);
        }
      }
      return null;
    }
    if (!isCheck || name === 'PreToolUse') return null;

    const root = projectRoot(dirOfCheck(cmd, sessionCwd, (t) => isCheckCommand(t)));
    const cfg = loadConfig(root);
    if (cfg.extraChecks.length && !isCheckCommand(cmd, cfg.extraChecks)) return null;
    const key = checkKey(cmd, cfg.extraChecks);
    const masked = exitCodeMasked(cmd);
    // Déjà Vu's own output (status lists "failed" attempts) must never be read as a test result.
    const trustOutput = !touchesOwnFiles(cmd);

    if (name === 'PostToolUseFailure') {
      if (ev.is_interrupt) return null;
      const out = trustOutput ? String(ev.error ?? '').replace(/^Exit code \d+\s*\n?/, '') : '';
      return onFailure(ev, root, now, cfg, out, key, masked || outputRedirected(cmd) || !trustOutput);
    }
    if (name === 'PostToolUse') {
      const r = ev.tool_response || {};
      if (r.interrupted) return null;
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      if (masked) {
        // Exit code hidden: unless a failure is visible AND matches an open error, we can't tell.
        if (trustOutput && looksFailed(out)) return onFailure(ev, root, now, cfg, out, key, true);
        return reply(name, { additionalContext: nudgeText(cmd, cfg.language) });
      }
      if (trustOutput && looksFailed(out, { strong: true })) return null;
      const partial = isPartialCheck(cmd);
      const goodRef = ctx.git === false || partial ? null : snapshotGood(root);
      if (!ledgerExists(root)) return null; // never failed here: nothing to write (good point lives in git)
      const l = loadLedger(root);
      recordSuccess(l, { check: key, now, goodRef, partial });
      saveLedger(root, l);
    }
    return null;
  }

  if (EDIT_TOOLS.has(tool)) {
    const filePath = ev.tool_input?.file_path ?? ev.tool_input?.notebook_path;
    if (!filePath) return null;
    const abs = path.resolve(sessionCwd, filePath);
    const root = projectRoot(existingDir(path.dirname(abs)));
    const file = inside(root, abs) ? rel(root, abs) : null;
    if (!file || file.startsWith('.dejavu/') || isDoc(file) || !ledgerExists(root)) return null;
    const cfg = loadConfig(root);
    const l = loadLedger(root);
    if (name === 'PostToolUse') {
      recordEdit(l, { file, summary: editSummary(ev.tool_input), now, session: sid });
      saveLedger(root, l);
      return null;
    }
    if (name === 'PreToolUse') {
      const e = lockingEntry(l, sid, cfg);
      return e ? deny(root, l, e, cfg) : null;
    }
  }
  return null;
}
