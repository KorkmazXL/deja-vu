// Turns one Claude Code hook event into a ledger update and (maybe) a reply.
import path from 'node:path';
import { isCheckCommand, looksFailed, exitCodeMasked } from './checks.mjs';
import { fingerprint } from './fingerprint.mjs';
import { loadLedger, saveLedger, recordFailure, recordEdit, recordSuccess } from './ledger.mjs';
import { historyText, blockText, sessionText } from './messages.mjs';
import { loadConfig } from './config.mjs';
import { snapshotGood } from './git.mjs';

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

function onFailure(ev, cwd, now, cfg, output) {
  const l = loadLedger(cwd);
  const { id, label } = fingerprint(output, cwd, ev.tool_input.command);
  const e = recordFailure(l, { check: ev.tool_input.command.slice(0, 200), fp: id, label, now });
  e.session = ev.session_id ?? null;
  saveLedger(cwd, l);
  if (e.muted || e.count < cfg.thresholds.inject) return null;
  return reply(ev.hook_event_name, { additionalContext: historyText(e, cfg.language) });
}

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
    if (!isCheckCommand(cmd, cfg.extraChecks)) return null;
    if (name === 'PostToolUseFailure') {
      if (ev.is_interrupt) return null;
      const out = String(ev.error ?? '').replace(/^Exit code \d+\s*\n?/, '');
      return onFailure(ev, cwd, now, cfg, out);
    }
    if (name === 'PostToolUse') {
      const r = ev.tool_response || {};
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      if (r.interrupted) return null;
      // A piped run hides the exit code; otherwise don't trust a "success" that prints a failure summary.
      if (exitCodeMasked(cmd) && looksFailed(out)) return onFailure(ev, cwd, now, cfg, out);
      if (looksFailed(out, { strong: true })) return null;
      const l = loadLedger(cwd);
      const goodRef = ctx.git === false ? null : snapshotGood(cwd);
      recordSuccess(l, { check: cmd.slice(0, 200), now, goodRef });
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
      const l = loadLedger(cwd);
      const e = l.active && l.entries[l.active];
      if (!e || e.resolved || e.muted) return null;
      // Only block in the session where the error keeps coming back.
      if (ev.session_id && e.session && ev.session_id !== e.session) return null;
      if (e.count < cfg.thresholds.block || (e.rethinkAt ?? 0) >= e.count) return null;
      return reply(name, {
        permissionDecision: 'deny',
        permissionDecisionReason: blockText(e, cfg.language, e.count >= cfg.thresholds.rollback),
      });
    }
  }
  return null;
}
