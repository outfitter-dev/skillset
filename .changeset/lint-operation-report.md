---
"@skillset/core": patch
"@skillset/lint": patch
"@skillset/schema": patch
---

Add a lint operation that runs the existing checks and new capability rules over one workspace and returns a versioned report. The rules cover skill size, descriptions, plugin size, discovery text and eval coverage. No command calls it yet, and `skillset check` and `skillset build` output is unchanged.
