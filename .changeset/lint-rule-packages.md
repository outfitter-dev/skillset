---
"skillset": minor
---

Add lint packages. A lint policy can declare packages of rules and presets under `packages`, as a directory in the workspace or as a package in `node_modules` pinned to one exact version. A package keeps its rules, their examples, and its presets in one `skillset.lint-package.json` or `.yaml` manifest, which Skillset reads as data. It never runs a package's code, installs one, or looks outside the workspace.

A packaged rule sets a limit on one count of a skill, plugin, or workspace, with its own message, default severity, and default limit. A policy sets it, scopes it, and turns it off like a built-in rule, and extends a package's presets as `<namespace>/<name>`. The built-in `strict` preset sets only built-in rules, so a package that wants one ships its own. `skillset explain`, the lint report, and `--since` show which package, version, and preset each setting came from.

Existing policies are unchanged. In the JSON report, a policy change can now lack `before` or `after`, for a package rule that judges a unit on only one side.

A description limit now reports a target's own description when it is longer than the authored one. It reported the shorter one before.
