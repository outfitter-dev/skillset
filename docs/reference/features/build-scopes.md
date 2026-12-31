---
description: Output kinds select generated destinations for preview, writing, inspection, and isolated builds.
---

# Output Kinds

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `workflows` | `implemented` | `not_applicable` | `not_applicable` | `not_applicable` |
<!-- skillset:generated:end feature-support -->

Registry feature: `workflows`

Support vocabulary: [Feature Reference](README.md#support-vocabulary)

An output-kind filter selects the [destinations](../../glossary.md#destination) that Skillset previews, writes, or inspects. It does not change [canonical source](../../glossary.md#canonical-source), provider meaning, source-change coverage, or which standard profiles are adopted and applicable.

## Choose a Build Mode

Root `skillset.yaml` sets the default mode:

```yaml
compile:
  build: updated
```

`updated` is the default and selects missing, changed, or stale managed output. `all` selects every configured generated file. `--updated` and `--all` override the manifest for one command and cannot be combined.

`skillset build` is plan-first: without `--yes` it previews, including in an interactive terminal. Rerun with `--yes` to write generated output:

```bash
skillset build
skillset build --yes
```

The generated [`build` reference](../cli/build.md) owns the exact flags. The [development loop](../../guides/development-loop.md) shows the normal preview, write, and check sequence.

## Filter Destinations

`--only` filters output kinds for `build`, `diff`, `list`, and `explain`. Repeat it to select several kinds. Omit it to select all kinds. `check --only <kind>` checks generated output for the selected kinds; `check --only outputs` checks all kinds and cannot be combined with a kind filter. `check --only lint` is separate: it runs the [lint report](../cli/check.md) instead of checking output, and can't be combined with output kinds.

| Kind      | Selected destination                              |
| --------- | ------------------------------------------------- |
| `skills`  | Agent Skills, provider standalone skill roots and the optional workspace MCP catalog |
| `plugins` | Agent Plugins packages, provider plugin bundles and optional plugin MCP catalogs |
| `instructions` | Agent Instructions, project agents, and provider source |

A rule-owned `AGENTS.md` belongs to `instructions` even when its directory lies inside a plugin or skill output root. Its workspace lock records that ownership. A package asset or skill resource named `AGENTS.md` keeps its package or skill scope; the filename alone does not establish instruction ownership.

Output kinds select destinations. They cannot substitute for plugin or skill ids, enable or disable a standard profile, or change provider targets. `change status` and `change check` reject them because those commands measure source coverage rather than generated destinations.

`compile.targets: []` requests no provider output. It is valid only when the selected output kinds still contain at least one applicable adopted Agent standard projection; otherwise the build fails with an actionable no-projections diagnostic.

## Use an Isolated Mirror

`--isolated` on `build`, `diff`, or `check --only outputs` reroots the complete [projection](../../glossary.md#projection) under the logical `.skillset/cache/latest/` mirror in the repository's XDG cache bucket. Reports and locks retain repository-relative paths, while live generated roots remain untouched.

Writes, [drift](../../glossary.md#drift) checks, stale-file removal, collision backups, and locks operate against the mirror. This is useful for inspection and tests; it does not install or activate the result.

## Read the Result

| Command | Result | Generated-output writes |
| --- | --- | --- |
| `skillset build` | Planned additions, changes, missing files, and removals | No generated-output writes; `--yes` applies |
| `skillset diff` | Content and state differences | Never |
| `skillset list` | Lock-backed generated inventory | Never |
| `skillset explain <path>` | Source, destination, provenance, and [render-result](../../glossary.md#render-result) facts | Never |
| `skillset check --only outputs` | Whether checked-in output matches source | Never |

Missing managed output appears separately from newly [generated output](../../glossary.md#generated-output). Unsupported or lossy destinations fail unless the [workspace](../../glossary.md#workspace) has an explicit visible policy that permits the result.

## Errors and Recovery

| Problem | Result | Recovery |
| --- | --- | --- |
| Unknown output kind | Command fails instead of guessing | Choose an output kind from the table or omit `--only` |
| Conflicting build modes | Command fails | Pass only `--updated` or `--all` |
| Missing lock | Preview derives the configured projection; a confirmed build writes a new baseline | Review the full plan before confirming |
| Corrupt lock | Build and inspection fail because ownership is unsafe to infer | Repair or regenerate the lock from trusted source |
| Missing managed file | Diff and output check report the missing path | Preview and confirm a build |
| Unmanaged collision or edited output | Confirmed build creates a recovery snapshot before replacement | Follow [Output Safety](output-safety.md) |

A build preview does not write generated files, locks, [target](../../glossary.md#target) configuration, or provider user-level settings. A successful preview can register the workspace in Skillset's user-global XDG operational index; preview-only output does not mean the process makes no filesystem writes.

Write authority is command-specific. [`dev`](../cli/dev.md) watches in preview mode by default and uses `--write`, not `--yes`, for generated-output writes. [`eval run`](../cli/eval.md#skillset-eval-run) starts execution directly: it stages a disposable workspace, invokes available provider adapters and records run artifacts without a `--yes` gate. Choose it only with authority for provider execution and its possible external effects; it is not an output-preview command. Inspect each command's help rather than transferring build's confirmation rule to other routes.

## Provenance

Nearby `skillset.lock` files record the configured build mode, source and generated hashes, target state, preprocessing dependencies, warnings, and skipped or unsupported facts. One-off `--all` and `--updated` flags select the current operation without changing that persisted workspace default. Generated frontmatter remains lightweight; use [`status`](../cli/status.md) or [`explain`](../cli/explain.md) to inspect the lock-backed decision.
