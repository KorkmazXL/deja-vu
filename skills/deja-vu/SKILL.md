---
name: deja-vu
description: Use whenever a "Déjà Vu:" note appears after a failing test or build, or when an edit is blocked by Déjà Vu. Explains how to record why past fixes failed and how to break a repeat-fix loop.
---

# Déjà Vu

Déjà Vu watches your check commands (tests, builds, linters, exports). When the same error comes back, it shows what was already tried. Your job is to never repeat a failed approach.

## When a "Déjà Vu: this error has come back N times" note appears

1. Read the list of failed attempts. Treat each one as ruled out, including variants of it (same idea, different file or syntax).
2. For every attempt without a reason, record in one sentence why it most likely failed:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" annotate <id> <attempt-number> "<why>"`
3. Before editing again, find the root cause: read the full error, the code path that produces it, and what changed since the last known-good point (`node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" rollback-info`).

## When an edit is blocked ("Déjà Vu: edits paused")

Do not try to get around the block with another tool. Run the `rethink` skill (/deja-vu:rethink): write a new root-cause hypothesis and say how it differs from every failed attempt. Edits unlock after that.

## Rollback

If the note says to offer a rollback, ask the user first, in plain words, showing what would change. Never roll back on your own.
