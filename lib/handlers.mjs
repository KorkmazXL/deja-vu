// Turns one Claude Code hook event into a ledger update and (maybe) a reply.
import path from 'node:path';
import { isCheckCommand, looksFailed, exitCodeMasked, checkKey, touchesOwnFiles } from './checks.mjs';
import { fingerprint } from './fingerprint.mjs';
import { loadLedger, saveLedger, recordFailure, recordEdit, recordSuccess } from './ledger.mjs';
import { historyText, blockText, sessionText, nudgeText } from './messages.mjs';
import { loadConfig } from './config.mjs';
import { snapshotGood } from './git.mjs';
import { writeTargets } from './shellwrites.mjs';
import { projectRoot, commandDir } from './root.mjs';
import { listProjects, touchProject } from './registry.mjs';
import fs from 'node:fs';
import { stripQuotes } from './checks.mjs';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// Notes and docs are not fix attempts, and stay editable while edits are paused.
const isDoc = (f) => /\.(md|markdown|txt|rst|adoc|log)$/i.test(f) || /(^|\/)(README|CHANGELOG|LICENSE|NOTES)[^/]*$/i.test(f);

// "npm test -- test/a.test.js", "pytest -k x": a subset passing doesn't make the project good.
const isPartialCheck = (cmd) => /\s--\s+\S|\S+\.(test|spec)\.\w+|\btests?\/\S+|::|\s-k\s|\s-t\s|--grep|--filter|--testNamePattern|--test-name-pattern|--test-only/.test(stripQuotes(cmd));

const DAY = 24 * 3600 * 1000;
function otherProjects(root, cfg, now) {
  const out = [];
  for (const [r, at] of Object.entries(listProjects()).sort((a, b) => b[1] - a[1])) {
    if (r === root || now - at > 14 * DAY || !fs.existsSync(r)) continue;
    const n = Object.values(loadLedger(r).entries).filter((e) => !e.resolved && !e.muted && e.count >= cfg.thresholds.inject).length;
    if (n) out.push({ root: r, n });
    if (out.length >= 3) break;
  }
  return out;
}

const reply = (event, extra) => ({ hookSpecificOutput: { hookEventName: event, ...extra } });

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

function relFile(cwd, p) {
  if (!p) return null;
  const r = path.relative(cwd, path.resolve(cwd, p)).split(path.sep).join('/');
  return r.startsWith('..') ? p : r;
}

// stdout sent to a file or /dev/null: the exit code is real, the output isn't here.
const outputRedirected = (cmd) => /(^|[^\d&>])1?>>?\s*[^&\s]/.test(stripQuotes(cmd));

// The most recent open error of the same check.
function openErrorOf(l, key) {
  return Object.values(l.entries)
    .filter((e) => !e.resolved && checkKey(e.check) === key)
    .sort((a, b) => b.lastAt - a.lastAt)[0] ?? null;
}

function onFailure(ev, cwd, now, cfg, output, key, partial) {
  const l = loadLedger(cwd);
  let { id, label } = fingerprint(output, cwd, key);
  // A piped/redirected run shows a fragment of the output (or none): count it as the
  // same check's open error coming back, never as a new one.
  if (partial) {
    const same = openErrorOf(l, key);
    if (same) id = same.id;
    else return reply(ev.hook_event_name, { additionalContext: nudgeText(ev.tool_input.command, cfg.language) });
  }
  const e = recordFailure(l, { check: key, fp: id, label, now });
  touchProject(cwd, now);
  e.session = ev.session_id ?? null;
  saveLedger(cwd, l);
  if (e.muted || e.count < cfg.thresholds.inject) return null;
  return reply(ev.hook_event_name, { additionalContext: historyText(e, cfg.language, e.count >= cfg.thresholds.rollback && !!l.good) });
}

// The repeating error that currently pauses edits in this session, if any.
// Any repeating error that pauses edits in this session — not just the latest one:
// another test failing must not lift the pause.
function lockingEntry(l, ev, cfg) {
  return Object.values(l.entries)
    .filter((e) => !e.resolved && !e.muted
      && !(ev.session_id && e.session && ev.session_id !== e.session)
      && e.count >= cfg.thresholds.block && (e.rethinkAt ?? 0) < e.count)
    .sort((a, b) => b.lastAt - a.lastAt)[0] ?? null;
}

const deny = (l, e, cfg, extra = '') => reply('PreToolUse', {
  permissionDecision: 'deny',
  permissionDecisionReason: blockText(e, cfg.language, e.count >= cfg.thresholds.rollback && !!l.good) + extra,
});

export function handle(ev, ctx = {}) {
  if (!ev || typeof ev !== 'object') return null;
  const sessionCwd = ctx.cwd || ev.cwd || process.cwd();
  const now = ctx.now ?? Date.now();
  const name = ev.hook_event_name;
  const tool = ev.tool_name;
  // The project this event belongs to: where the command ran / the edited file lives.
  const filePath = ev.tool_input?.file_path ?? ev.tool_input?.notebook_path;
  let where = sessionCwd;
  if (tool === 'Bash') {
    where = commandDir(ev.tool_input?.command, sessionCwd);
    // No "cd": a shell write to an absolute path belongs to that file's project.
    if (where === sessionCwd) {
      const cmd0 = String(ev.tool_input?.command);
      const fsRoot = path.parse(sessionCwd).root;
      const abs = writeTargets(cmd0, fsRoot).find((f) => !f.startsWith('(') && cmd0.includes(fsRoot + f));
      if (abs) where = path.dirname(path.resolve(path.parse(sessionCwd).root, abs));
    }
  } else if (filePath) where = path.dirname(path.resolve(sessionCwd, filePath));
  const cwd = projectRoot(where);
  const cfg = loadConfig(cwd);

  if (name === 'SessionStart') {
    const l = loadLedger(cwd);
    const open = Object.values(l.entries).filter((e) => !e.resolved && !e.muted && e.count >= cfg.thresholds.inject);
    const others = otherProjects(cwd, cfg, now);
    return open.length || others.length ? reply(name, { additionalContext: sessionText(open, cfg.language, others) }) : null;
  }

  if (tool === 'Bash') {
    const cmd = ev.tool_input?.command;
    if (typeof cmd !== 'string') return null;
    const isCheck = isCheckCommand(cmd, cfg.extraChecks);
    // Shell commands that write project files are edits too.
    if (!isCheck && (name === 'PreToolUse' || name === 'PostToolUse')) {
      const files = writeTargets(cmd, cwd).filter((f) => !isDoc(f));
      if (!files.length) return null;
      const l = loadLedger(cwd);
      if (name === 'PreToolUse') {
        const e = lockingEntry(l, ev, cfg);
        return e ? deny(l, e, cfg, cfg.language === 'tr' ? ' (Dosyaya yazan kabuk komutları da durduruldu.)' : ' (This includes shell commands that write files.)') : null;
      }
      if (!l.active) return null;
      for (const file of files) recordEdit(l, { file, summary: `shell: ${cmd.split('\n')[0].slice(0, 70)}`, now, session: ev.session_id });
      saveLedger(cwd, l);
      return null;
    }
    if (!isCheck || name === 'PreToolUse') return null;
    const key = checkKey(cmd, cfg.extraChecks);
    const masked = exitCodeMasked(cmd);
    // Déjà Vu's own output (status lists "failed" attempts) must never be read as a test result.
    const trustOutput = !touchesOwnFiles(cmd);
    if (name === 'PostToolUseFailure') {
      if (ev.is_interrupt) return null;
      const out = String(ev.error ?? '').replace(/^Exit code \d+\s*\n?/, '');
      return onFailure(ev, cwd, now, cfg, out, key, masked || outputRedirected(cmd));
    }
    if (name === 'PostToolUse') {
      const r = ev.tool_response || {};
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      if (r.interrupted) return null;
      // A piped run hides the exit code; otherwise don't trust a "success" that prints a failure summary.
      if (masked) {
        // Exit code hidden: unless a failure is visible AND matches an open error, we can't tell.
        if (trustOutput && looksFailed(out)) return onFailure(ev, cwd, now, cfg, out, key, true);
        return reply(name, { additionalContext: nudgeText(cmd, cfg.language) });
      }
      if (trustOutput && looksFailed(out, { strong: true })) return null;
      const l = loadLedger(cwd);
      const goodRef = ctx.git === false || isPartialCheck(cmd) ? null : snapshotGood(cwd);
      recordSuccess(l, { check: key, now, goodRef });
      saveLedger(cwd, l);
    }
    return null;
  }

  if (EDIT_TOOLS.has(tool)) {
    const file = relFile(cwd, ev.tool_input?.file_path ?? ev.tool_input?.notebook_path);
    if (!file || file.startsWith('.dejavu/') || isDoc(file)) return null;
    if (name === 'PostToolUse') {
      const l = loadLedger(cwd);
      if (!l.active) return null;
      recordEdit(l, { file, summary: editSummary(ev.tool_input), now, session: ev.session_id });
      saveLedger(cwd, l);
      return null;
    }
    if (name === 'PreToolUse') {
      const l = loadLedger(cwd);
      const e = lockingEntry(l, ev, cfg);
      return e ? deny(l, e, cfg) : null;
    }
  }
  return null;
}
