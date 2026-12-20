<p align="center">
  <img src=".claude-plugin/icon.png" width="120" alt="Déjà Vu">
</p>

<h1 align="center">Déjà Vu</h1>

<p align="center"><b>Claude never tries the same failed fix twice.</b><br>
A Claude Code plugin that remembers every fix that already failed, for every error, across sessions — and stops the loop.</p>

<p align="center"><a href="README.tr.md">Türkçe</a></p>

---

## The loop you know

```
You:     fix the crash
Claude:  Added a null check. Fixed!          ← test fails, same error
Claude:  Added optional chaining. Fixed!     ← same idea, new outfit
(new session, two days later)
Claude:  Added a null check. Fixed!          ← it forgot
```

Rules like "stop after 3 tries" in `CLAUDE.md` don't work: the model can ignore them, and it forgets between sessions.

## What Déjà Vu does

Déjà Vu runs as hooks, so it doesn't depend on Claude following instructions.

| When | What happens |
|---|---|
| A test or build fails | Each failing test gets its own **fingerprint** that survives changing line numbers, paths, timestamps, durations and values — so three broken tests in one run are three errors, each with its own counter |
| Claude edits files after a failure | The edits are recorded as an **attempt** against the errors whose tests load that file (or show it in their stack trace); if no failing test is linked to the file, against all of them |
| **The same error comes back (2nd time)** | Claude gets a short note: *"seen 2 times — already tried: `src/player.js` (null check) — failed because …"* |
| **3rd time** | Code edits — including shell commands that write files (`echo >`, `sed -i`, `tee`, `cp`, `bash -c`, `python -c`, `node -e`…) — are **paused** until Claude writes a new root-cause hypothesis and says how it differs from every failed attempt |
| **5th time** | If a known-good state exists, Claude **offers you** a rollback to it. Nothing is rolled back without your yes |
| Next session | Unresolved repeat errors are announced at start — even when the session starts in another folder — and the memory survives |

Everything stays in your project folder (`.dejavu/` at the root of your git repo, wherever Claude runs commands from). No cloud, no account, no API keys, no telemetry. If Déjà Vu itself hits a bug, it steps aside and never blocks your session.

## Install

```
/plugin marketplace add KorkmazXL/deja-vu
/plugin install deja-vu@deja-vu
```

Requires Node 18+ (already installed with Claude Code). Optional: git, for rollback.

## Commands

| Command | What it does |
|---|---|
| `/deja-vu:status` | Repeating errors, their failed attempts and hypotheses |
| `/deja-vu:rethink` | Write a new root-cause hypothesis and unlock edits |
| `/deja-vu:rollback` | Show the last known-good state; restore it only after you say yes |
| `/deja-vu:mute <id>` | Silence one error (`/deja-vu:unmute <id>` turns it back on) |
| `/deja-vu:forget <id>` | Delete one error's history |

## Which commands count as checks?

Tests, builds, linters and exports for most stacks: `npm/pnpm/yarn/bun test|build|lint`, `node --test`, `pytest`, `go test`, `cargo test|build`, `gradle`, `mvn`, `dotnet`, `tsc`, `eslint`, `jest`, `vitest`, `flutter`, `godot --headless`, `make test`, and more. Piped runs like `npm test 2>&1 | tail` are handled when the visible output still shows the failure; they're counted against the same error as the full run. When a pipe or a trailing `; …` hides both the exit code and the failure (`| grep -c ok`, a short `| tail`), Déjà Vu records nothing rather than guess, and tells Claude each time to run checks without the pipe. A piped or redirected run never opens a new error on its own; it only counts against that check's error that is already open.

Add your own in `.dejavu/config.json`:

```json
{
  "extraChecks": ["just check", "./run-tests.sh"],
  "thresholds": { "inject": 2, "block": 3, "rollback": 5 },
  "language": "en"
}
```

`language` can be `en` or `tr`.

## Team mode

By default the ledger stays out of git: Déjà Vu writes `.dejavu/.gitignore` for you, which still lets you commit `.dejavu/config.json`. To share failed attempts with your whole team (and every agent), add `!ledger.json` to that file and commit `.dejavu/ledger.json`.

## How rollback stays safe

Known-good states are stored as git objects under `refs/dejavu/*`, labelled `deja-vu: known-good snapshot`. They include new files you haven't committed yet (anything not in `.gitignore`), and work even in a repo with no commits. Your branches, index, history and stash list are never touched, and ignored folders like `node_modules` are never captured or removed. Before a rollback, your current state is saved too — including files that the rollback removes — and Déjà Vu prints the command that brings it back (it works from any folder). A known-good state is only recorded when the full check passes, not a single test file or filter (`npm test -- test/a.test.js`, `pytest -k x`).

## FAQ

**Will it block me by mistake?** It blocks only code edits (notes and docs like `.md`/`.txt` stay editable), only on the 3rd return of the *same* error, and only once per level. Re-running a test without changing anything never counts. `/deja-vu:mute` silences an error for good.

**Can Claude get around the pause?** Déjà Vu reads shell commands the way a shell does — `cd` chains and `CDPATH`, variables and `${X:-default}`, subshells, `bash -c`/`sh -c`, `| sh`, script files run with `bash`/`source`, `sudo`/`env -C`/`timeout`/`flock`/`script -c` prefixes, `find -exec`/`-delete`, `xargs`, `git -C`/`--work-tree`, symlinks, heredocs, and `python`/`node`/`perl`/`ruby`/`php` scripts (including the shell commands they run) — to find which files a command writes, in whichever project they live. It's a guardrail that keeps Claude out of a loop, not a security sandbox. Known limits: code that builds its target at run time (`eval "$(…)"`, `f['append'+'File']`, compiled programs, files downloaded and then run) can't be followed.

**Does it slow Claude down?** Each hook is a tiny Node script with no dependencies and a hard timeout.

**Does it read my code or send anything anywhere?** It reads only command output and the names of edited files. Nothing leaves your machine.

## Development

```
npm test
```

This runs `node --test`, which finds every `test/*.test.mjs` file by itself. On Node 22, don't pass the folder (`node --test test/` fails); pass files instead: `node --test test/*.test.mjs`. No dependencies to install.

## License

MIT © 471 Game
