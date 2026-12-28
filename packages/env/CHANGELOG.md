# @skillset/env

## 0.36.0

## 0.35.0

### Minor Changes

- a5bd906: Breaking: reject a `[share]` copy pattern that starts with `./` and show the pattern to use instead. Such a pattern follows gitignore syntax, where `./` never matches, so the file was silently not copied into new worktrees. Replace `./.env.local` with `/.env.local`.
- a5bd906: Breaking: refuse to update a generated environment file when Git fails or times out while Skillset looks up its local history. Previously a Git failure was treated as "no history", so an update could overwrite hand edits. Fix the reported Git error and apply again, or delete the generated file to have it written again. A broken `.git` entry counts as a Git failure too, and a repository reached through a linked folder now uses its own history.
- da27992: Add `managedTargets` to the source input of `check`, `apply` and `doctor`. When it is set, only the listed targets, and the shared files that only they produce, are retired when the source stops selecting them, so a consumer that manages some targets no longer refuses or removes another tool's files. Without it, behavior is unchanged.

  The package no longer ships its TypeScript source. That source imported workspace packages that are not published; the built entry and declarations are unchanged.

### Patch Changes

- 252d15b: `apply` now writes its files as one set through `@skillset/writer`. If a write fails or a target changes part-way, every file this apply already wrote is put back, instead of leaving a half-applied worktree setup. Emitted file contents are unchanged.
- a5bd906: Document what a rewrite keeps in a file shared with a host: managed fields always return to their declared values, and comments in Codex's `environment.toml` are not preserved.
- a5bd906: Run every step of a T3 Code setup or teardown script that contains a quote or backslash, even when a step reads standard input, and fail the script when it cannot be decoded. Emitted files now carry emitter format v4, so the next apply rewrites generated files once.
- a5bd906: Edit a `__proto__` key in a JSON file like any other key, so `editJson` no longer reports a removal that left the key in place.

## 0.34.0

### Minor Changes

- 3e7ea96: Add the `t3code` target and `t3.json` emitter to `@skillset/env`, sourcing its worktree capability facts from `@skillset/legend/worktrees`, preserving foreign keys and user-defined scripts via in-band setup/teardown provenance markers, and detecting T3 Code host environments.

### Patch Changes

- f41dd7e: Refuse to overwrite hand edits to the managed portions of merged environment files while preserving foreign content and source-driven updates.
- 7b99d3a: Source Claude, Codex, and Cursor worktree capability facts from `@skillset/legend/worktrees` and delegate shared JSONC field merging, diff rendering, and target ownership classification to `@skillset/writer`.

## 0.33.0

### Minor Changes

- 6f3da5b: Publish the standalone environment compiler through the coordinated Skillset release. Support Bun and Node 20 or newer, recover checkout-specific Climb ownership, and preserve authored files during upgrades.
