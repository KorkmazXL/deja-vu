---
name: rollback
description: Show and, only with the user's explicit yes, restore the last known-good state recorded by Déjà Vu.
---

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" rollback-info` and show the user what would change.
2. Ask the user plainly whether to roll back. Their current state is backed up first, so it can be restored.
3. Only after a clear yes: `node "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" rollback-apply --yes`. Report the backup command it prints.
