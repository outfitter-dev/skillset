---
"skillset": minor
---

`skillset reconcile AGENTS.md --use output` now maps an edit inside a rule section back to the rule named in its `source` attribute, and an edit to several sections becomes one patch. An edit to a section's tag is refused and names `paths:`, and text outside the sections is refused and names the rules around it. The new `skillset check --reverse` prints the source patch for every edited generated file without writing anything, and the workflow from `skillset init --include ci` adds it to its pull request comment. It can't be combined with `--fix`.
