---
"@skillset/env": patch
---

`apply` now writes its files as one set through `@skillset/writer`. If a write fails or a target changes part-way, every file this apply already wrote is put back, instead of leaving a half-applied worktree setup. Emitted file contents are unchanged.
