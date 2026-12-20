---
name: rethink
description: Unblock edits paused by Déjà Vu by writing a new root-cause hypothesis that differs from every failed attempt.
argument-hint: "[hypothesis]"
---

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" status` and read the active (▶) entry and its failed attempts.
2. Investigate before writing: the full error, the code path, recent changes. Do not edit files yet.
3. Write ONE new root-cause hypothesis. It must say how it differs from each failed attempt. If the user gave one ($ARGUMENTS), use it.
4. Record it: `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" rethink active "<hypothesis — differs from #0 because …, from #1 because …>"`
5. Tell the user the hypothesis in one or two plain sentences, then continue with a fix based on it.
