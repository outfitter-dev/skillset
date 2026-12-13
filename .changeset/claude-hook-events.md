---
"skillset": patch
---

Record Claude Code's `DirectoryAdded`, `Interrupt`, `PreModelSwitch`, `PostModelSwitch` and `PreSkillShellCommand` events in the hooks legend. Use each event's documented matchers and handler types when checking plugin hooks. Report skill- and agent-local pre-command hooks that cannot guard every injected command, and shared interrupt filters that Codex ignores.
