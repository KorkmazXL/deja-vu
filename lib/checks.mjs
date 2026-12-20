// Detects "check commands": commands whose exit code tells whether the project works.

const CHECK_PATTERNS = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|check|typecheck|type-check|tsc|e2e|verify)\b/,
  /\bbun\s+test\b/,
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

export function isCheckCommand(cmd, extra = []) {
  if (typeof cmd !== 'string' || !cmd.trim()) return false;
  for (const e of extra) if (e && cmd.includes(e)) return true;
  // Only look at real command segments, not echo/grep arguments.
  const segments = cmd.split(/&&|\|\||;|\|/).map((s) => s.trim());
  return segments.some((seg) => {
    if (/^(echo|printf|grep|rg|cat|ls|find|sed|awk)\b/.test(seg)) return false;
    if (INSTALL.test(seg)) return false;
    return CHECK_PATTERNS.some((re) => re.test(seg));
  });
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
  const s = String(cmd ?? '');
  return /(^|[^|])\|(?!\|)/.test(s) || s.includes(';') || s.includes('||');
}

export function looksFailed(output, { strong = false } = {}) {
  if (typeof output !== 'string') return false;
  return (strong ? STRONG : FAIL_MARKERS).some((re) => re.test(output));
}
