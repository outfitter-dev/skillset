# @skillset/env

## 0.34.0

### Minor Changes

- 3e7ea96: Add the `t3code` target and `t3.json` emitter to `@skillset/env`, sourcing its worktree capability facts from `@skillset/legend/worktrees`, preserving foreign keys and user-defined scripts via in-band setup/teardown provenance markers, and detecting T3 Code host environments.

### Patch Changes

- 7b99d3a: Source Claude, Codex, and Cursor worktree capability facts from `@skillset/legend/worktrees` and delegate shared JSONC field merging, diff rendering, and target ownership classification to `@skillset/writer`.

## 0.33.0

### Minor Changes

- 6f3da5b: Publish the standalone environment compiler through the coordinated Skillset release. Support Bun and Node 20 or newer, recover checkout-specific Climb ownership, and preserve authored files during upgrades.
