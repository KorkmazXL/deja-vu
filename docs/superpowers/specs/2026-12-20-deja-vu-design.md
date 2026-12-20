# Déjà Vu — Design

*A Claude Code plugin that remembers every fix that already failed, and stops Claude from trying it again.*

Date: 2026-12-20 · Owner: Ümit Korkmaz (471 Game) · Status: awaiting approval

## 1. Intent and why

Coding agents get stuck in "fix loops": a bug comes back, the agent writes a fix that looks different but repeats an approach that already failed — in the same session or two sessions later, when the earlier attempt has been forgotten. Developers burn tokens and hours; non-coders ("vibe coders") can't even tell it's happening and end up in "fix it → new bug → fix it" spirals.

Existing answers are prompt rules ("stop after 3 tries" in CLAUDE.md) that the model can ignore, or verification plugins that check *"is it done?"* — nobody tracks *"what was already tried for this exact error, and why it didn't work"*, across sessions, enforced by code rather than by the model's goodwill.

Goal of the project: an open-source plugin good enough, and instantly understandable enough, to earn a large number of GitHub stars. One-line pitch: **"Claude never tries the same failed fix twice."**

## 2. Goals

- G1. Detect when the same error comes back (error **fingerprint**), across sessions.
- G2. Record each fix **attempt** made between two occurrences of an error, and mark it failed when the error returns.
- G3. Before Claude works on a recurring error, inject a short history: "seen N times; tried A (failed because …), B (failed because …)".
- G4. On the 3rd recurrence, **hard-stop** further edits until Claude states a new root-cause hypothesis that differs from past attempts; offer (never force) a rollback to the last known-good state.
- G5. One-command install, zero runtime dependencies beyond the Node that Claude Code already ships with; works on macOS, Linux, Windows.
- G6. A README and demo GIF that make the value obvious in 10 seconds.

## 3. Non-goals

- Not a "did the agent lie about being done" verifier (crowded space: gotcha, Verify, truthguard).
- Not a general memory or "why was this code written" system (git-why, cogit, Lore).
- No cloud, no accounts, no telemetry, no API keys, no embeddings.

## 4. Anti-goals (failure even if it "works")

- **Nagging:** false alarms or repeated blocks. Each fingerprint blocks at most once per recurrence level; the user can silence any fingerprint.
- **Token bloat:** injected context must stay small (target ≤ 300 tokens per injection).
- **Breaking the session:** any internal error must fail open (hook exits 0, logs the problem). The plugin must never create its own stop-hook loop.
- **Destroying work:** rollback is always an offer requiring the user's yes; nothing is reverted automatically.

## 5. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Skill only (instructions + a ledger file Claude maintains) | Easiest, works in other agents, but relies on the model obeying — the exact weakness of today's solutions. |
| **B** | **Hooks + local ledger (chosen)** | Deterministic: code observes commands and edits and enforces the stop. Still simple to install. Claude Code–specific at first. |
| C | MCP server with semantic similarity search | Smarter matching but heavy install, API keys, fewer users. |

**Chosen: B**, with a small skill layered on top so Claude writes the human-readable "why it failed" line. Picked by Claude (owner handed over technical choices).

## 6. How it works

### 6.1 Concepts
- **Check command:** a command whose exit code says whether the project works — tests, build, lint, type-check, game export. Detected by a built-in list (npm/pnpm/yarn test|build, pytest, go test, cargo test|build, gradle(w) build|test, mvn test, dotnet test, tsc, eslint, godot --headless, flutter test, etc.) plus user additions in `.dejavu/config.json`.
- **Fingerprint:** hash of the failing check's key error lines after normalization (strip ANSI, timestamps, absolute paths → relative, line/column numbers, hex addresses, temp names, durations). Stored with a readable label (first meaningful error line).
- **Attempt:** the set of edits (files + short diff summary) made after a fingerprint failure and before the next run of the same check.
- **Known-good point:** the last moment every tracked check passed; stored as a git commit hash or a `git stash create` snapshot under `refs/dejavu/good/*` (no effect on the user's branches or stash list). Without git: no rollback feature, everything else works.

### 6.2 Hooks
- **PostToolUse (Bash):** if the command is a check command → on failure compute fingerprint, increment its count, close the open attempt as *failed*; on success mark open attempts for that check *passed*, record a known-good point.
- **PostToolUse (Edit / Write / MultiEdit):** append file + diff summary to the open attempt for the most recent failing fingerprint.
- **PostToolUse after a recurring failure (count ≥ 2):** return `additionalContext` with the compact history (G3).
- **PreToolUse (Edit / Write / MultiEdit) at count ≥ 3:** deny once with a message asking Claude to run `/dejavu:rethink` — write a new root-cause hypothesis and say how it differs from each failed attempt. After it's recorded, edits are allowed again. At count ≥ 5, the message also tells Claude to offer the user a rollback to the last known-good point.
- **SessionStart:** if unresolved fingerprints exist in this project, inject a one-line notice.

All hooks: Node script, no dependencies, hard timeout ~2 s, fail open.

### 6.3 Skill and commands
- Skill `deja-vu`: when history is injected, Claude adds one line per failed attempt: *why it likely failed* (stored in the ledger).
- `/dejavu:status` — open fingerprints, counts, attempts.
- `/dejavu:rethink` — guided new-hypothesis step that unlocks edits.
- `/dejavu:rollback` — show the last known-good point and what would change; act only on the user's yes.
- `/dejavu:forget <id>` / `/dejavu:mute <id>` — remove or silence a fingerprint.

### 6.4 Storage
`.dejavu/ledger.json` in the project root (one file, append-friendly, capped — oldest resolved entries pruned beyond 200). `.dejavu/config.json` for extra check commands, thresholds (defaults 2 / 3 / 5) and language. Users choose whether to commit it (sharing failed attempts with a team) or gitignore it; README explains both.

### 6.5 Language
Messages to the user and to Claude in English by default; Turkish included (`"language": "tr"`). Structure allows more languages via PRs.

## 7. Constraints
- Claude Code plugin format (`.claude-plugin/plugin.json`, `hooks/hooks.json`, `skills/`, `commands/`), installable via `/plugin marketplace add <owner>/deja-vu`.
- Node ≥ 18, no npm dependencies.
- MIT license.

## 8. Quality bar
- Unit tests for fingerprint normalization (same error with different line numbers/paths/timestamps → same fingerprint; different errors → different) and for ledger state transitions.
- An end-to-end fixture: a small repo with a planted bug, scripted hook events simulating three failed fixes → verify injection at 2, block at 3, unblock after rethink, known-good recorded on pass.
- README: one-sentence pitch, demo GIF, 2-line install, "how it works" diagram, FAQ (privacy, false positives, team sharing).

## 9. Calls made by Claude (owner can override)
- Name "Déjà Vu", repo `deja-vu`.
- Thresholds 2 / 3 / 5.
- Ledger in the project folder, not the home folder.
- Claude Code first; Codex/Cursor ports later.
- English first, Turkish built in.

## 10. Left to the builder
Exact normalization regexes, ledger schema details, diff-summary format, wording of messages, README/GIF production.
