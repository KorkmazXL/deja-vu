#!/usr/bin/env node
// Déjà Vu command line, used by the /deja-vu:* commands and by Claude.
//   status | rethink <id|active> <text> | annotate <id> <n> <why>
//   rollback-info | rollback-apply --yes | mute <id> | forget <id>      [--cwd dir]
import { loadLedger, saveLedger, recordRethink, annotate, mute, forget } from '../lib/ledger.mjs';
import { describeRollback, applyRollback } from '../lib/git.mjs';

const argv = process.argv.slice(2);
let cwd = process.cwd();
const ci = argv.indexOf('--cwd');
if (ci !== -1) { cwd = argv[ci + 1]; argv.splice(ci, 2); }
const yes = argv.includes('--yes');
const args = argv.filter((a) => a !== '--yes');
const [cmd, ...rest] = args;

// `status | head` closes the pipe early: that's fine, not a crash.
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
const out = (s) => process.stdout.write(s + '\n');
const die = (s) => { process.stderr.write(s + '\n'); process.exit(1); };

const l = loadLedger(cwd);
const resolveId = (id) => (id === 'active' || !id ? l.active : id);
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

switch (cmd) {
  case 'status': {
    const list = Object.values(l.entries).sort((a, b) => b.lastAt - a.lastAt);
    if (!list.length) { out('No repeated errors recorded yet.'); break; }
    for (const e of list) {
      const state = e.resolved ? 'resolved' : e.muted ? 'muted' : 'OPEN';
      out(`${e.id === l.active ? '▶' : ' '} ${e.id}  ×${e.count}  ${state}  ${ago(e.lastAt)}  ${e.label}`);
      e.attempts.forEach((a, i) => {
        if (a.status === 'open' && !a.files.length) return;
        out(`     #${i + 1} ${a.status.padEnd(6)} ${a.files.join(', ')}${a.why ? `  — ${a.why}` : ''}`);
      });
      for (const h of e.hypotheses || []) out(`     hypothesis @${h.atCount}: ${h.text}`);
    }
    if (l.good) out(`\nLast known-good point: ${l.good.ref.slice(0, 10)} (${ago(l.good.at)})`);
    break;
  }
  case 'rethink': {
    const [id, ...text] = rest;
    const real = resolveId(id);
    const hyp = text.join(' ').trim();
    if (!real || !hyp) die('usage: rethink <id|active> "<new root-cause hypothesis>"');
    if (!recordRethink(l, real, hyp, Date.now())) die(`unknown id ${real}`);
    saveLedger(cwd, l);
    out(`Recorded. Edits are unblocked for ${real} until it fails again.`);
    break;
  }
  case 'annotate': {
    const [id, n, ...why] = rest;
    if (!annotate(l, resolveId(id), Number(n) - 1, why.join(' '))) die('usage: annotate <id> <attempt-number> "<why it failed>"');
    saveLedger(cwd, l);
    out('Saved.');
    break;
  }
  case 'mute':
  case 'forget': {
    const id = resolveId(rest[0]);
    const ok = cmd === 'mute' ? mute(l, id) : forget(l, id);
    if (!ok) die(`unknown id ${rest[0]}`);
    saveLedger(cwd, l);
    out(cmd === 'mute' ? `Muted ${id}.` : `Forgot ${id}.`);
    break;
  }
  case 'rollback-info': {
    if (!l.good) { out('No known-good point yet (it is recorded when a check passes inside a git repository).'); break; }
    const diff = describeRollback(cwd, l.good.ref);
    if (diff === null) { out('No known-good point usable here (git not available).'); break; }
    out(`Last known-good point: ${l.good.ref.slice(0, 10)} (${ago(l.good.at)}).\nRolling back would change:\n${diff}`);
    break;
  }
  case 'rollback-apply': {
    if (!yes) die('Refusing: rollback needs --yes, and only after the user agreed.');
    if (!l.good) die('No known-good point recorded.');
    try {
      const { backup } = applyRollback(cwd, l.good.ref);
      out(`Rolled back tracked files to ${l.good.ref.slice(0, 10)}. Your previous state is saved: git restore --source=${backup} --worktree -- .`);
    } catch (e) {
      die(String(e.message || e));
    }
    break;
  }
  default:
    die('usage: cli.mjs status | rethink <id|active> <text> | annotate <id> <n> <why> | rollback-info | rollback-apply --yes | mute <id> | forget <id> [--cwd dir]');
}
