---
"skillset": patch
---

Adoption no longer reports a file that a nested hook or script mentions with a bare or `./` path as a missing plugin dependency, unless that file also uses a plugin-root variable such as `$CLAUDE_PLUGIN_ROOT`. Hooks and scripts run in the user's project, so a prompt that mentions `AGENTS.md` names the user's file.
