---
"skillset": minor
---

Add `skillset check --only lint`, a read-only lint report for a workspace. It exits `0` when nothing blocks, `1` for a blocking finding, and `2` when lint could not finish. `--since <ref>` reports only the units that changed files affect, including every reader of a changed shared file. `skillset explain <path>` now also shows lint findings and measured sizes, and explains shared files by listing their readers. Plain `check`, `check --only outputs`, and `check --ci` are unchanged.
