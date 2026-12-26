---
"@skillset/env": minor
---

Add `managedTargets` to the source input of `check`, `apply` and `doctor`. When it is set, only the listed targets, and the shared files that only they produce, are retired when the source stops selecting them, so a consumer that manages some targets no longer refuses or removes another tool's files. Without it, behavior is unchanged.

The package no longer ships its TypeScript source. That source imported workspace packages that are not published; the built entry and declarations are unchanged.
