# @skillset/env

## 0.34.1

### Patch Changes

- 252d15b: `apply` now writes its files as one set through `@skillset/writer`. If a write fails or a target changes part-way, every file this apply already wrote is put back, instead of leaving a half-applied worktree setup. Emitted file contents are unchanged.

## 0.34.0

### Minor Changes

- 3e7ea96: Add the `t3code` target and `t3.json` emitter to `@skillset/env`, sourcing its worktree capability facts from `@skillset/legend/worktrees`, preserving foreign keys and user-defined scripts via in-band setup/teardown provenance markers, and detecting T3 Code host environments.

### Patch Changes

- f41dd7e: Refuse to overwrite hand edits to the managed portions of merged environment files while preserving foreign content and source-driven updates.
- 7b99d3a: Source Claude, Codex, and Cursor worktree capability facts from `@skillset/legend/worktrees` and delegate shared JSONC field merging, diff rendering, and target ownership classification to `@skillset/writer`.

## 0.33.0

### Minor Changes

- 6f3da5b: Publish the standalone environment compiler through the coordinated Skillset release. Support Bun and Node 20 or newer, recover checkout-specific Climb ownership, and preserve authored files during upgrades.
