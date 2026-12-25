---
"skillset": minor
"@skillset/core": patch
"@skillset/lint": patch
"@skillset/schema": patch
---

Add a lint policy. `skillset check --only lint` and `skillset explain` read `skillset.lint.yaml` or `skillset.lint.json` at the workspace root. It can set the severity and limit of each lint rule, extend the `strict` preset and other policy files in the workspace, and override settings for some paths. Without a policy, every default is unchanged, and other commands don't read the file.

`skillset explain <path>` shows which file set each option for that path. `skillset check --only lint --since <ref>` lists the rules whose severity, limit, or scope changed since that ref, including through an extended file.
