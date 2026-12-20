// Detects "check commands": commands whose exit code tells whether the project works.

const CHECK_PATTERNS = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|check|typecheck|type-check|tsc|e2e|verify)\b/,
  /\bbun\s+test\b/,
  /\bnode\s+(--\S+\s+)*--test\b/, // node --test
  /\b(pytest|py\.test|tox|nox)\b/,
  /\bpython3?\s+-m\s+(pytest|unittest|mypy)\b/,
  /\bmypy\b/,
  /\bgo\s+(test|build|vet)\b/,
  /\bcargo\s+(test|build|check|clippy)\b/,
  /\b(\.\/)?gradlew?(\.bat)?\s+\S*(build|test|assemble|bundle|check|lint)/i,
  /\bmvn\s+(\S+\s+)*(test|verify|package|compile|install)\b/,
  /\bdotnet\s+(test|build)\b/,
  /\b(npx\s+)?(tsc|eslint|vitest|jest|mocha|ava|playwright\s+test|cypress\s+run)\b/,
  /\bgodot\S*\s+.*--(headless|export|export-release|export-debug|check-only)\b/,
  /\bflutter\s+(test|build|analyze)\b/,
  /\bdart\s+(test|analyze)\b/,
  /\bmake(\s+\S+)*\s+(test|check|build|all)\b/,
  /\b(rspec|phpunit|swift\s+(test|build)|xcodebuild|ctest|deno\s+test|mix\s+test|rake\s+test)\b/,
  /\b(cmake\s+--build|ninja)\b/,
];

const INSTALL = /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci)\b/;
const OWN_FILES = /\.dejavu\b|deja-vu[\\/](\S*[\\/])?scripts/;

// Code inside quotes (node -e "...", python -c '...') is not shell structure.
export function stripQuotes(cmd) {
  return String(cmd ?? '')
    // heredoc bodies (cat <<'EOF' ... EOF) are data, not shell
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g, '<<$2$3')
    // quoted code (node -e "...") is data too
    .replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

const segmentsOf = (cmd) => stripQuotes(cmd).split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);

// Commands that run or read Déjà Vu itself (its CLI, its ledger).
export function touchesOwnFiles(cmd) {
  return OWN_FILES.test(String(cmd ?? ''));
}

function isCheckSegment(seg) {
  if (OWN_FILES.test(seg)) return false;
  if (/^(echo|printf|grep|rg|cat|ls|find|sed|awk|head|tail)\b/.test(seg)) return false;
  if (INSTALL.test(seg)) return false;
  return CHECK_PATTERNS.some((re) => re.test(seg));
}

export function isCheckCommand(cmd, extra = []) {
  if (typeof cmd !== 'string' || !cmd.trim()) return false;
  for (const e of extra) if (e && cmd.includes(e)) return true;
  return segmentsOf(cmd).some(isCheckSegment);
}

// The check itself, without cd prefixes, redirections, pipes or trailing commands:
// "cd app && npm test 2>&1 | tail -20" -> "npm test".
export function checkKey(cmd, extra = []) {
  const segs = segmentsOf(cmd);
  const seg = segs.find(isCheckSegment) ?? segs.find((s) => extra.some((e) => e && s.includes(e))) ?? segs[0] ?? '';
  return seg.replace(/\d?>&\d/g, '').replace(/\d?>>?\s*\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

// Summary lines a runner prints only when it actually failed.
const STRONG = [
  /\b[1-9]\d*\s+(failed|failing|failures?|errors?)\b/i,
  /^\s*#\s*fail\s+[1-9]/m, // node --test / TAP summary: "# fail 1"
  /^not ok\b/m, // TAP
  /^\s*FAIL(ED)?\b/m,
  /\bnpm ERR!/,
  /\bBUILD FAILED\b/,
];

const FAIL_MARKERS = [
  ...STRONG,
  /\bTraceback \(most recent call last\)/,
  /\berror(\[E\d+\])?:/,
  /\bpanicked at\b/,
  /\bAssertionError\b/,
  /\bCompilation failed\b/i,
];

// True when the shell's exit code may not be the check's: pipes, ";" and "||" chains.
export function exitCodeMasked(cmd) {
  const s = stripQuotes(cmd);
  const statements = s.split(/;|\n/).map((x) => x.trim()).filter(Boolean);
  const i = statements.findIndex((st) => st.split(/&&|\|\||\|/).some((seg) => isCheckSegment(seg.trim())));
  const st = statements[i] ?? s;
  // something runs after the check, or the check's own statement pipes / "||"s its status away
  return (i !== -1 && i < statements.length - 1) || /(^|[^|])\|(?!\|)/.test(st) || st.includes('||');
}

export function looksFailed(output, { strong = false } = {}) {
  if (typeof output !== 'string') return false;
  return (strong ? STRONG : FAIL_MARKERS).some((re) => re.test(output));
}

// The check without test-file or filter arguments: "npm test -- test/a.test.js" -> "npm test",
// "pytest tests/x.py -k y" -> "pytest", "node --test test/a.test.js" -> "node --test".
export function baseKey(key) {
  const words = String(key ?? '').replace(/\s+--(\s.*)?$/, '').split(/\s+/).filter(Boolean);
  const out = [];
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (/^(-k|-t|-m|--grep|--filter|--testNamePattern|--test-name-pattern|--run)$/.test(w)) { k++; continue; }
    if (/^--(grep|filter|testNamePattern|test-name-pattern|test-only)(=.*)?$/.test(w)) continue;
    if (/\.(test|spec)\.\w+$|^tests?\/|::|\.py$|_test\.go$|\.test$/.test(w)) continue;
    out.push(w);
  }
  return out.join(' ');
}

// Runs only part of the suite (a file, a filter): its pass doesn't make the project good.
export function isPartialCheck(cmd) {
  const key = checkKey(cmd);
  return baseKey(key) !== key.replace(/\s+--\s*$/, '');
}
