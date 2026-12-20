// Turns noisy failure output into a stable fingerprint of "which error is this".
import { createHash } from 'node:crypto';

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
const ERRORISH = /error|fail|exception|panic|assert|traceback|cannot|undefined|not found|denied|refused|timed? ?out/i;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalize(text, cwd) {
  let s = String(text ?? '').replace(ANSI, '');
  if (cwd) {
    const c = cwd.replace(/[\\/]+$/, '');
    s = s.replace(new RegExp(escapeRe(c) + '[\\\\/]', 'g'), '');
    s = s.replace(new RegExp(escapeRe(c.replace(/\//g, '\\')) + '\\\\', 'g'), '');
  }
  return s
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, '<time>')
    // remaining absolute paths -> last two segments
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:()'"]+){3,}/g, (p) => p.split(/[\\/]/).slice(-2).join('/'))
    .replace(/(\.[A-Za-z0-9]+):\d+(:\d+)?/g, '$1')
    .replace(/\bline \d+/gi, 'line N')
    .replace(/0x[0-9a-fA-F]+/g, '0x')
    .replace(/\(?\b\d+(\.\d+)?\s?(ms|s|sec|seconds|m)\b\)?/g, '')
    .replace(/\b[0-9a-f]{16,}\b/g, '<hash>')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +$/gm, '')
    .trim();
}

// Runner metadata lines (TAP/YAML keys) are never the "real" error.
const META = /^(failureType|code|name|type|location|duration_ms|stack|operator|expected|actual|error)\s*:/i;
// Runner summary counters ("# fail 1", "Tests: 2 failed") say *that* it failed, not *what* failed.
const SUMMARY = /^(#\s*(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|(tests?|test suites?|suites?)\s*:)/i;
const LABEL_PRIORITY = [
  /^\w*(Error|Exception)\b\s*:\s*\S/,          // TypeError: ..., AssertionError [ERR]: ...
  /^error(\[\w+\])?\s*:\s*\S/i,                // error[E0308]: ..., error: ...
  /\bexpected\b|\bassert/i,                       // assertion messages
  /panicked at|traceback|^E\s/i,
  /^(not ok|FAIL|FAILED|✗|×)\b/,
];

// TAP/YAML: `error: "msg"` + `name: 'TypeError'` -> "TypeError: msg".
function yamlError(lines) {
  const quoted = (key) => {
    const l = lines.find((x) => new RegExp(`^${key}\\s*:\\s*(['"]).+\\1\\s*$`).test(x));
    return l ? l.replace(new RegExp(`^${key}\\s*:\\s*`), '').slice(1, -1).trim() : null;
  };
  const msg = quoted('error');
  if (!msg || /^(test failed|tests? failed|failed running test file|test did not finish)/i.test(msg)) return null;
  const name = quoted('name');
  return name && /(Error|Exception)$/.test(name) && !msg.startsWith(name) ? `${name}: ${msg}` : msg;
}

// The line after "...equal:" — or, for node's diff format, "actual !== expected".
function detail(usable, j) {
  if (!/^\+ actual - expected/.test(usable[j])) return usable[j];
  const rest = usable.slice(j + 1);
  const a = rest.find((x) => /^\+\s/.test(x));
  const b = rest.find((x) => /^-\s/.test(x));
  return a && b ? `${a.slice(2).trim()} !== ${b.slice(2).trim()}` : usable[j];
}

function pickLabel(lines, command) {
  const fromYaml = yamlError(lines);
  if (fromYaml) return fromYaml;
  // TAP prints crash output as "# ReferenceError: …" diagnostics: read them without the "# ".
  const usable = lines.filter((l) => !META.test(l) && !SUMMARY.test(l)).map((l) => l.replace(/^#\s+/, '')).filter(Boolean);
  if (!usable.length) return `${String(command || 'check').slice(0, 90)} failed`;
  for (const re of LABEL_PRIORITY) {
    const i = usable.findIndex((l) => re.test(l));
    if (i !== -1) {
      let l = usable[i];
      if (l.endsWith(':') && usable[i + 1]) l = `${l} ${detail(usable, i + 1)}`;
      return l;
    }
  }
  return usable.find((l) => ERRORISH.test(l)) ?? usable[0];
}

// Names/locations of failing tests across common runners.
const IDENTITY = [
  [/^not ok \d+ - (.+)$/, 'test'],            // TAP / node --test
  [/^location:\s*['"](.+?)['"]\s*$/, 'at'],     // node --test
  [/^FAILED\s+(\S+)/, 'test'],                // pytest
  [/^●\s+(.+)$/, 'test'],                      // jest
  [/^--- FAIL:\s+(\S+)/, 'test'],             // go test
  [/^test\s+(\S+)\s+\.\.\.\s+FAILED/, 'test'], // cargo test
  [/^\s*\d+\)\s+(.+)$/, 'test'],              // mocha
];

function testIdentity(lines, cwd) {
  const ids = new Set();
  for (const l of lines) {
    for (const [re, kind] of IDENTITY) {
      const m = l.match(re);
      if (m) ids.add(`${kind}: ${normalize(m[1], cwd)}`);
    }
  }
  return [...ids].sort().join('\n');
}

export function fingerprint(output, cwd, command = '') {
  const clean = String(output ?? '').replace(ANSI, '');
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    // No output at all: tell failures apart by the command that produced them.
    const cmd = normalize(String(command), cwd).slice(0, 100);
    return { id: createHash('sha1').update(`no-output:${cmd}`).digest('hex').slice(0, 12), label: `(no output) — ${cmd}`.slice(0, 120) };
  }
  let keep = lines.filter((l) => ERRORISH.test(l) && !/^at\s/.test(l));
  if (keep.length === 0) keep = lines.slice(-20);
  // Summary counters like "1 failed" vary with suite size; drop pure counter lines.
  const body = keep
    .map((l) => normalize(l, cwd))
    .filter((l) => !/^(tests?|test suites?|suites?)\s*:/i.test(l))
    .join('\n');
  // Which test failed matters as much as how: two different tests failing with the
  // same kind of assertion are two different errors.
  const identity = testIdentity(lines, cwd);
  const basis = [identity, body || keep.map((l) => normalize(l, cwd)).join('\n')].filter(Boolean).join('\n');
  const id = createHash('sha1').update(basis).digest('hex').slice(0, 12);
  const label = normalize(pickLabel(lines, command), cwd).slice(0, 120);
  return { id, label };
}

// Project files named in a failure (stack frames, locations), relative to the project.
function projectPaths(text, cwd) {
  if (!cwd) return [];
  const out = new Set();
  const root = cwd.replace(/[\\/]+$/, '');
  for (const m of text.matchAll(/((?:[A-Za-z]:)?[\\/][^\s'"():]+\.\w{1,6})(?::\d+)*/g)) {
    const p = m[1];
    if (!p.startsWith(root + '/') && !p.startsWith(root + '\\')) continue;
    const rel = p.slice(root.length + 1).split('\\').join('/');
    if (!rel.includes('node_modules/') && !rel.startsWith('.dejavu/')) out.add(rel);
  }
  return [...out].slice(0, 20);
}

// A full run can fail several tests at once. Split it so each failing test is its own
// error (with its own counter), and report which tests passed in the same run.
const TAP_RESULT = /^(not )?ok \d+ - (.+?)(\s+#\s.*)?$/; // top-level only (no indent)

export function splitFailures(output, cwd, command = '') {
  const raw = String(output ?? '').replace(ANSI, '');
  const lines = raw.split(/\r?\n/);
  const results = lines.map((l, i) => ({ i, m: l.match(TAP_RESULT) })).filter((x) => x.m);
  if (results.some((r) => r.m[1])) {
    const failures = [];
    results.forEach((r, k) => {
      if (!r.m[1]) return;
      // this test's lines: after the previous result's YAML block, through its own YAML block
      let start = k ? results[k - 1].i + 1 : 0;
      while (start < r.i && (/^\s/.test(lines[start]) || /^(---|\.\.\.)\s*$/.test(lines[start].trim()))) start++;
      const end = k + 1 < results.length ? results[k + 1].i : lines.length;
      const chunk = lines.slice(start, end).filter((l) => !/^#\s*(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(l)).join('\n');
      const { id, label } = fingerprint(chunk, cwd, command);
      const loc = chunk.match(/^\s*location:\s*['"](.+?)['"]\s*$/m);
      failures.push({ id, label, test: r.m[2].trim(), file: loc ? normalize(loc[1], cwd) : null, paths: projectPaths(chunk, cwd) });
    });
    const passed = results.filter((r) => !r.m[1]).map((r) => r.m[2].trim());
    return { failures, passed };
  }
  // Other runners: one entry per distinct failing test when we can see them apart.
  const marks = lines.map((l, i) => ({ i, m: l.trim().match(/^(?:●\s+(.+)|FAILED\s+(\S+)|--- FAIL:\s+(\S+)|test\s+(\S+)\s+\.\.\.\s+FAILED)/) })).filter((x) => x.m);
  const names = [...new Set(marks.map((x) => x.m.slice(1).find(Boolean)))];
  if (names.length >= 2) {
    const failures = names.map((name) => {
      const at = marks.filter((x) => x.m.slice(1).find(Boolean) === name).map((x) => x.i);
      const chunk = at.map((i) => {
        const next = marks.find((x) => x.i > i)?.i ?? lines.length;
        return lines.slice(i, next).join('\n');
      }).join('\n');
      return { ...fingerprint(chunk, cwd, command), test: name, file: null, paths: projectPaths(chunk, cwd) };
    });
    return { failures, passed: [] };
  }
  const one = fingerprint(raw, cwd, command);
  return { failures: [{ ...one, test: names[0] ?? null, file: null, paths: projectPaths(raw, cwd) }], passed: [] };
}
