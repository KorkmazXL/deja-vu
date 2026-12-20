// The ledger: which errors came back, and what was tried against each one.
import fs from 'node:fs';
import path from 'node:path';
import { checkKey, baseKey } from './checks.mjs';

export const MAX_ENTRIES = 200;
const MAX_ATTEMPTS = 20;
const MAX_FILES = 12;

export function emptyLedger() {
  return { version: 1, active: null, good: null, entries: {} };
}

const fileOf = (dir) => path.join(dir, '.dejavu', 'ledger.json');

export function loadLedger(dir) {
  const f = fileOf(dir);
  let raw;
  try {
    raw = fs.readFileSync(f, 'utf8');
  } catch {
    return emptyLedger();
  }
  try {
    const l = JSON.parse(raw);
    if (!l || typeof l !== 'object' || typeof l.entries !== 'object' || l.entries === null) throw new Error('bad shape');
    return { ...emptyLedger(), ...l };
  } catch {
    try {
      fs.renameSync(f, path.join(path.dirname(f), `ledger.corrupt-${Date.now()}.json`));
    } catch { /* ignore */ }
    return emptyLedger();
  }
}

function prune(l) {
  const ids = Object.keys(l.entries);
  if (ids.length <= MAX_ENTRIES) return;
  const byAge = (a, b) => l.entries[a].lastAt - l.entries[b].lastAt;
  const resolved = ids.filter((id) => l.entries[id].resolved).sort(byAge);
  const open = ids.filter((id) => !l.entries[id].resolved).sort(byAge);
  let extra = ids.length - MAX_ENTRIES;
  for (const id of [...resolved, ...open]) {
    if (extra-- <= 0) break;
    delete l.entries[id];
    if (l.active === id) l.active = null;
  }
}

export function saveLedger(dir, l) {
  prune(l);
  const f = fileOf(dir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const ignore = path.join(path.dirname(f), '.gitignore');
  if (!fs.existsSync(ignore)) {
    fs.writeFileSync(ignore, '*\n!.gitignore\n!config.json\n# Déjà Vu keeps its ledger out of git; config.json can be shared.\n# To share failed attempts with your team too, add: !ledger.json\n');
  }
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(l, null, 2));
  fs.renameSync(tmp, f);
}

export function isWeakLabel(s) {
  return !s || /^(\(no output\)|[-+] |\+ actual - expected)|\sfailed$/.test(s) || /^[\d\s.,:;-]*$/.test(s);
}

const openAttempt = (e) => (e.attempts.at(-1)?.status === 'open' ? e.attempts.at(-1) : null);
const newAttempt = (now) => ({ status: 'open', files: [], summary: [], why: null, at: now });

export function recordFailure(l, { check, fp, label, now, test = null, file = null }) {
  let e = l.entries[fp];
  if (!e) {
    e = l.entries[fp] = {
      id: fp, label, check, count: 0, resolved: false, muted: false,
      rethinkAt: null, hypotheses: [], attempts: [], firstAt: now, lastAt: now,
    };
  }
  if (test) e.test = test;
  if (file) e.file = file;
  const open = openAttempt(e);
  if (open && open.files.length === 0 && !e.resolved) {
    // Re-run with no edits in between: not a new attempt, no escalation.
    e.lastAt = now;
    if (label && !isWeakLabel(label)) e.lastLabel = label;
    l.active = fp;
    return e;
  }
  if (open) open.status = 'failed';
  e.count += 1;
  e.resolved = false;
  e.check = check;
  // Keep the first informative label; only replace a weak one.
  if (label && (!e.label || isWeakLabel(e.label)) && !isWeakLabel(label)) e.label = label;
  if (label && !isWeakLabel(label)) e.lastLabel = label;
  e.lastAt = now;
  e.attempts.push(newAttempt(now));
  if (e.attempts.length > MAX_ATTEMPTS) e.attempts.splice(0, e.attempts.length - MAX_ATTEMPTS);
  l.active = fp;
  return e;
}

// We can't know which open error an edit is aimed at, so it counts for each of them
// (in this session): otherwise another failing test would hide a repeat.
export function recordEdit(l, { file, summary, now, session }) {
  const open = Object.values(l.entries).filter((e) => !e.resolved && openAttempt(e) && !(session && e.session && e.session !== session));
  // An edit counts for the errors whose test (or stack trace) is linked to that file;
  // if no failing test is linked to it, we can't tell, so it counts for all of them.
  const linked = open.filter((e) => e.file === file || (e.related ?? []).includes(file));
  for (const e of linked.length ? linked : open) {
    const a = openAttempt(e);
    if (!a.files.includes(file) && a.files.length < MAX_FILES) a.files.push(file);
    if (summary && a.summary.length < MAX_FILES && !a.summary.includes(summary)) a.summary.push(summary);
    a.at = now;
  }
}

// Which open errors does a passing run settle? The same check always; a full run (no file
// or filter) settles every variant of it; a single-file run settles that file's errors.
function settles(e, check, partial) {
  const k = checkKey(check);
  if (checkKey(e.check) === k) return true;
  if (baseKey(e.check) !== baseKey(k)) return false;
  if (!partial) return true;
  return !!(e.file && k.includes(e.file));
}

export function recordSuccess(l, { check, now, goodRef, partial = false, passedTests = null }) {
  const resolved = [];
  for (const e of Object.values(l.entries)) {
    if (e.resolved) continue;
    if (passedTests) {
      // a full run that still failed: only the tests that passed in it are fixed
      if (!(e.test && passedTests.includes(e.test) && baseKey(e.check) === baseKey(checkKey(check)))) continue;
    } else if (!settles(e, check, partial)) continue;
    const a = openAttempt(e);
    if (a) {
      if (a.files.length) a.status = 'passed';
      else e.attempts.pop();
    }
    e.resolved = true;
    e.lastAt = now;
    resolved.push(e.id);
  }
  if (l.active && l.entries[l.active]?.resolved) l.active = null;
  if (goodRef) l.good = { ref: goodRef, at: now };
  return resolved;
}

export function recordRethink(l, id, hypothesis, now) {
  const e = l.entries[id];
  if (!e) return false;
  e.rethinkAt = e.count;
  e.hypotheses.push({ text: String(hypothesis).slice(0, 500), at: now, atCount: e.count });
  return true;
}

export function annotate(l, id, index, why) {
  const a = l.entries[id]?.attempts[index];
  if (!a) return false;
  a.why = String(why).slice(0, 300);
  return true;
}

export function mute(l, id) {
  if (!l.entries[id]) return false;
  l.entries[id].muted = true;
  return true;
}

export function unmute(l, id) {
  if (!l.entries[id]) return false;
  l.entries[id].muted = false;
  return true;
}

export function forget(l, id) {
  if (!l.entries[id]) return false;
  delete l.entries[id];
  if (l.active === id) l.active = null;
  return true;
}
