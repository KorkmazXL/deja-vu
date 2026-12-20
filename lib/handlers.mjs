// Turns one Claude Code hook event into a ledger update and (maybe) a reply.
import path from 'node:path';
import { isCheckCommand, looksFailed, exitCodeMasked, checkKey, touchesOwnFiles } from './checks.mjs';
import { fingerprint } from './fingerprint.mjs';
import { loadLedger, saveLedger, recordFailure, recordEdit, recordSuccess } from './ledger.mjs';
import { historyText, blockText, sessionText, nudgeText } from './messages.mjs';
import { loadConfig } from './config.mjs';
import { snapshotGood } from './git.mjs';
import { writeTargets } from './shellwrites.mjs';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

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

function onFailure(ev, cwd, now, cfg, output, key, masked) {
  const l = loadLedger(cwd);
  let { id, label } = fingerprint(output, cwd, key);
  // A piped run (| tail) only shows a fragment of the output: if the same check is
  // already failing, count it as that error coming back rather than a new one.
  const active = l.active && l.entries[l.active];
  if (masked && active && !active.resolved && checkKey(active.check) === key) ({ id, label } = active);
  const e = recordFailure(l, { check: key, fp: id, label, now });
  e.session = ev.session_id ?? null;
  saveLedger(cwd, l);
  if (e.muted || e.count < cfg.thresholds.inject) return null;
  return reply(ev.hook_event_name, { additionalContext: historyText(e, cfg.language, e.count >= cfg.thresholds.rollback) });
}

// The repeating error that currently pauses edits in this session, if any.
function lockingEntry(l, ev, cfg) {
  const e = l.active && l.entries[l.active];
  if (!e || e.resolved || e.muted) return null;
  if (ev.session_id && e.session && ev.session_id !== e.session) return null;
  if (e.count < cfg.thresholds.block || (e.rethinkAt ?? 0) >= e.count) return null;
  return e;
}

const deny = (e, cfg, extra = '') => reply('PreToolUse', {
  permissionDecision: 'deny',
  permissionDecisionReason: blockText(e, cfg.language, e.count >= cfg.thresholds.rollback) + extra,
});

export function handle(ev, ctx = {}) {
  if (!ev || typeof ev !== 'object') return null;
  const cwd = ctx.cwd || ev.cwd || process.cwd();
  const now = ctx.now ?? Date.now();
  const cfg = loadConfig(cwd);
  const name = ev.hook_event_name;
  const tool = ev.tool_name;

  if (name === 'SessionStart') {
    const l = loadLedger(cwd);
    const open = Object.values(l.entries).filter((e) => !e.resolved && !e.muted && e.count >= cfg.thresholds.inject);
    return open.length ? reply(name, { additionalContext: sessionText(open, cfg.language) }) : null;
  }

  if (tool === 'Bash') {
    const cmd = ev.tool_input?.command;
    if (typeof cmd !== 'string') return null;
    const isCheck = isCheckCommand(cmd, cfg.extraChecks);
    // Shell commands that write project files are edits too.
    if (!isCheck && (name === 'PreToolUse' || name === 'PostToolUse')) {
      const files = writeTargets(cmd, cwd);
      if (!files.length) return null;
      const l = loadLedger(cwd);
      if (name === 'PreToolUse') {
        const e = lockingEntry(l, ev, cfg);
        return e ? deny(e, cfg, cfg.language === 'tr' ? ' (Dosyaya yazan kabuk komutları da durduruldu.)' : ' (This includes shell commands that write files.)') : null;
      }
      if (!l.active) return null;
      for (const file of files) recordEdit(l, { file, summary: `shell: ${cmd.split('\n')[0].slice(0, 70)}`, now });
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
      return onFailure(ev, cwd, now, cfg, out, key, masked);
    }
    if (name === 'PostToolUse') {
      const r = ev.tool_response || {};
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      if (r.interrupted) return null;
      // A piped run hides the exit code; otherwise don't trust a "success" that prints a failure summary.
      if (masked) {
        if (trustOutput && looksFailed(out)) return onFailure(ev, cwd, now, cfg, out, key, true);
        // Exit code hidden and no failure visible: we can't tell. Record nothing, nudge once.
        const l = loadLedger(cwd);
        const sid = ev.session_id ?? 'none';
        if (l.nudged === sid) return null;
        l.nudged = sid;
        saveLedger(cwd, l);
        return reply(name, { additionalContext: nudgeText(cmd, cfg.language) });
      }
      if (trustOutput && looksFailed(out, { strong: true })) return null;
      const l = loadLedger(cwd);
      const goodRef = ctx.git === false ? null : snapshotGood(cwd);
      recordSuccess(l, { check: key, now, goodRef });
      saveLedger(cwd, l);
    }
    return null;
  }

  if (EDIT_TOOLS.has(tool)) {
    const file = relFile(cwd, ev.tool_input?.file_path ?? ev.tool_input?.notebook_path);
    if (!file || file.startsWith('.dejavu/')) return null;
    if (name === 'PostToolUse') {
      const l = loadLedger(cwd);
      if (!l.active) return null;
      recordEdit(l, { file, summary: editSummary(ev.tool_input), now });
      saveLedger(cwd, l);
      return null;
    }
    if (name === 'PreToolUse') {
      const e = lockingEntry(loadLedger(cwd), ev, cfg);
      return e ? deny(e, cfg) : null;
    }
  }
  return null;
}
