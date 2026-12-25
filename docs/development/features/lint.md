---
description: The lint operation runs every check and capability rule over one workspace for the CLI, explain, and editors.
---

# Lint Operation

`lintWorkspace` runs the existing checks and the capability rules over one resolved [workspace](../../glossary.md#workspace) and returns one report. It renders once, writes nothing, and makes no network or model calls.

Three readers share it, so they can't disagree about a problem:

| Reader | What it shows |
| --- | --- |
| `skillset check --only lint [--since <ref>] [--json]` | The report. The JSON envelope carries it whole in `data`. |
| `skillset explain <path> [--json]` | The findings and measured facts for the unit that owns the path, in the `lint` field |
| `workbenchDiagnosticFromLintFinding` in `@skillset/workbench` | A finding as an editor diagnostic, at the same path and line, with the rule ID prefixed by `lint/` |

`skillset check`, `skillset check --only outputs`, `skillset check --ci`, and `skillset build` don't run it and keep their output.

## Ownership

| Part | Owner |
| --- | --- |
| The report contract, `skillset.lint.report@1` | `packages/schema/src/lint-report.ts` |
| The policy contract and the rules a policy can set | `packages/schema/src/lint-policy.ts` |
| The capability rules' default limits and advice | `packages/lint/src/capability-catalog.ts` |
| Judging the capability rules | `packages/lint/src/capability-rules.ts` |
| Presets, policy order, the setting for a path, and comparing two policies | `packages/lint/src/policy.ts` |
| Finding and reading policy files | `loadLintPolicy` in `packages/core/src/lint-policy-files.ts` |
| Loading, rendering, wrapping the existing checks, and the status | `lintWorkspace` in `packages/core/src/lint-operation.ts` |
| Choosing the units that changed files affect | `packages/core/src/lint-selection.ts` |
| What lint knows about one path | `explainWithLint` in `packages/core/src/lint-explain.ts` |
| Git, text output, and exit codes | `check-cli.ts`, `git-changes.ts`, and `lint-presentation.ts` in `apps/skillset/src/` |

`lintWorkspace` is a private core internal, imported as `@skillset/core/internal/lint-operation`. It takes a loaded build graph, and optionally the changed files and a policy from `loadLintPolicy`. It doesn't run Git or look for a policy file, so a caller that leaves the policy out gets the defaults.

## Status

| Status | Meaning |
| --- | --- |
| `passed` | Every rule that applies ran, and nothing reported is an error. Warnings can remain. |
| `blocked` | Every rule that applies ran, and at least one reported finding is an error. |
| `incomplete` | A rule could not judge something, or the selection lacks evidence. This wins over `blocked`, and the errors are still listed. |

`check --only lint` exits `0`, `1`, and `2` for these, in that order.

A workspace that can't load throws from `loadBuildGraph`, and a policy that can't be used throws from `loadLintPolicy`. The command then fails exactly as `skillset check --only outputs` does: exit `1`, the error on standard error, and a `cli.failure` envelope with no report under `--json`. A workspace that loads but can't render gives an `incomplete` report: the source rules still run, each rule that needs the [render](../../glossary.md#render) is `incomplete`, and the error that stopped the render is listed once with its message.

`coverage` has one entry for each rule:

| State | Meaning |
| --- | --- |
| `ran` | The rule ran. A capability rule judged everything it applies to, and `evaluated` says how many. An older check doesn't report what it looked at, so it has no `evaluated`. |
| `incomplete` | A value was unavailable. `skipped` names the unit and the reason. |
| `disabled` | The policy turns the rule off or it has no limit, for every unit it could judge. |
| `not-applicable` | The workspace has nothing for the rule to judge. |

Drafts, explicit-only skills, absent values, and units for which the policy disables the rule are also listed under `skipped`, but they don't make a rule incomplete. The text output leaves them out, along with disabled rules; the JSON report has both.

## Changed Files Only

`--since <ref>` compares the merge base of `HEAD` and the ref with the working tree, so it covers committed, staged, unstaged, and untracked files. A rename counts as a deletion and an addition. Git keeps no history for a file it ignores, so an ignored source or config file always counts as changed. Reading the changes doesn't refresh Git's index, so a file that was touched but not edited can be listed until another Git command refreshes it.

When Git can't tell exactly what changed, more is selected, not less. Some changes Git doesn't report at all, so `--since` misses them: edits to a file marked with `git update-index --assume-unchanged` or `--skip-worktree`, ignored files inside a submodule, and the removal of a directory that held only ignored or untracked files. Run without `--since` to check everything.

The whole workspace is still linted, and `selection` then decides which findings are reported:

| Changed file | Units selected |
| --- | --- |
| A file in a skill, rule, subagent, or [target-native island](../../reference/features/target-native-islands.md) | That unit |
| A shared file | Every unit that reads it, directly or through another shared file, or declares it as a resource |
| A plugin's `skillset.yaml` | The plugin and all its skills |
| Another file in a plugin | The plugin |
| The workspace manifest or config, a file outside the source root that a source file names, native `AGENTS.md`, the workspace `LICENSE.txt`, a test declaration, or a workspace hook | Everything |
| A lint policy, or a file it extends | Everything |
| A deleted source file outside a surviving skill | Everything, because nothing left says who used it |
| A submodule or nested repository in the source, because Git doesn't list the files that changed in it | Everything |
| Any file or none, when the source holds a symbolic link, or one leads to a directory a rule covers or to an `AGENTS.override.md`, because Git doesn't report what changed behind a link | Everything |
| Outside the source root: a file added or deleted, an `AGENTS.override.md` that Git ignores, or a changed submodule or nested repository | Every rule, because rules check that directories exist and that nothing shadows them. A new generated file doesn't count. |
| A source file that no unit owns or reads, such as `.gitkeep` | None. `unownedPaths` lists it. |
| New or edited generated output, change records, or an edit to any other file outside the source root | None |

`changedPaths` lists the changed source and config files, and `ignoredPaths` says how many of them Git ignores. `otherChangedPaths` counts every other changed file.

When any unit is selected, its plugin and the workspace are too, so totals across units are still judged. Errors and warnings in units that weren't selected are counted in `notSelected`; they aren't reported and don't block. Three things always show: incomplete rules, `unrecognized` codes, and findings with no known owner.

`policyChanges` compares the policy at the merge base with the current one, over every unit in the workspace as it is now, selected or not. It lists the rules that run differently for a unit, and leaves out a setting that only moved to another file. A baseline policy that can't be read makes the comparison `unavailable` and selects everything. The report isn't incomplete, because the current policy is still known. A changed built-in default or preset doesn't show, because both policies are resolved by the same version of Skillset.

`missingEvidence` says why a selection can't be trusted. Any entry makes the report `incomplete` and selects everything:

| Code | Cause |
| --- | --- |
| `baseline-unavailable` | The ref doesn't resolve, it has no merge base with `HEAD`, or the workspace isn't in Git |
| `references-unavailable` | The render failed, so the readers of a shared file are unknown |

## Explaining a Path

`skillset explain <path>` accepts a source file, a generated file, or a shared file. For a shared file it lists the units that read it, the size it adds, and the findings it contributes to. A skill's evals file is explained as part of the skill. `lint.state` is `absent` for a path lint doesn't measure, which doesn't change the exit code.

When the render fails, `explain` still shows the findings and measurements for a source file that a unit owns. It exits `1` with the error under `explain.render-failed`, because the file's outputs are unknown.

With a policy, `lint.policy` gives the setting of each rule for the units that own the path, and the default, preset, file, or override each option came from. `lint.policyLayers` lists where the policy comes from. Without a policy it is empty, `lint.policy` has the defaults, and the text leaves them out.

`explain` takes only paths, so it doesn't describe a rule. Each finding carries its message, limit, and advice, and the table below lists the rules.

## Capability Rules

| Rule | Default | What it judges |
| --- | --- | --- |
| `skill/body-characters` | 10,000 characters | The authored body and each rendered body |
| `skill/body-lines` | 500 lines | The authored body and each rendered body |
| `skill/description-budget` | 500 characters | The skill's description |
| `skill/duplicate-description` | On | Skills with the same description |
| `plugin/skill-count` | 30 skills | Skills in one plugin, without drafts |
| `eval/skill-coverage` | On | A skill with no eval case and no activation probe |
| `plugin/discovery-budget` | No limit | Every description a plugin adds to discovery, for each [target](../../glossary.md#target) |
| `workspace/plugin-count` | No limit | Plugins in the workspace |

The default limits are hypotheses, not provider limits or measured quality thresholds. Every default is a warning. A [lint policy](../../configuration/lint-policy.md) can change all of them, for the whole workspace or for some paths.

Under a policy, each unit is judged by its own setting. A finding that several skills share, for one description, is as severe as the strictest setting among them, and a skill with that rule off isn't compared at all.

Body counts start right after the frontmatter, so the usual blank line there counts as one line and one character. The discovery budget covers plugins only: standalone skills also load descriptions up front, but no rule adds those up.

A finding is reported once for each mistake:

- When a rendered body is over a limit, one finding gives the largest rendered value and lists every rendered file that is over. It points at the reference in the authored file that adds the most, and names each contributing file with its authored size, in the unit of the limit.
- When the authored body is over too and includes add to it, that same finding also states the authored value. When nothing is included, the finding is about the authored body.
- When a description is over the 1,024 characters that providers accept, `skill/description-length` is an error and `skill/description-budget` stays quiet.
- Skills that share one description give one finding, even when each target loads a different set of them.

Duplicate descriptions are compared within one plugin, and separately among standalone skills. The comparison trims the text and collapses whitespace, and it's case-sensitive.

A skill that a target loads only on explicit request is left out of that target's discovery budget and duplicate comparison. Coverage lists it as `explicit-only`.

## Policy

`loadLintPolicy` reads each file as data, checks it with `parseLintPolicy`, and puts the layers in order with `orderPolicyLayers`. YAML, JSON, and a typed `LintPolicy` all go through the same parser, which expands shorthand and gives each pattern one spelling. That is why a pattern that `Bun.Glob` would silently read as literal text, such as one with an unclosed brace, is an error and not a policy that matches nothing.

The policy covers the capability rules only. Making an existing check a warning would report a pass for a workspace that then fails to build.

Not supported yet:

- `skillset.lint.ts`. `LintPolicy` is typed, but `@skillset/schema` isn't published, so authors can't import the type. The fixtures in `scripts/__tests__/lint-policy/` show a typed policy read without running it, and one compiled to JSON with explicit trust.
- Policies from packages.
- A JSON Schema file for completion in editors.

## Existing Checks

Each check that existed before the report keeps its code, message, path, and severity. The report adds a rule ID, the owner, and the authored line and advice when the check knows them. Rules registered in `@skillset/lint` as `skill-<name>` become `skill/<name>`. `SOURCE_CHECKS` and `RENDER_CHECKS` map the compiler's own codes.

The source warnings that `skillset build` prints are listed as `workspace/source-warning`. Their text names the file, so they have no `range`.

A Markdown link missing from the rendered package is `skill/bundle-link-missing` in a skill, and `plugin/bundle-link-missing` in a plugin's own README or agents.

A code with no rule ID goes to `unrecognized`. Its severity still counts, so an unmapped error blocks.

A link in a skill body that escapes its skill is found by a source rule and also stops the render. It's listed once. When the render stopped on a different link, both are listed.

A render error without a diagnostic code is listed in `unrecognized` as `render-failed`. A source rule can list the same mistake in its own words, because such an error has nothing to match on.

The report doesn't include checks that need managed output on disk, such as a duplicate root `CLAUDE.md`, or loss that the unsupported-destination policy reports.

## Adding a Rule

1. For a limit on a numeric fact, add the rule to `countRules` in `@skillset/schema` and to `capabilityRules` in `@skillset/lint`. For a capability rule without a limit, add it to `policyRules` instead of `countRules`. List it in [Lint Policy](../../configuration/lint-policy.md#rules).
2. For a new compiler diagnostic, add its code to `SOURCE_CHECKS` or `RENDER_CHECKS`.
3. Cover the limit and one above it, and each reason the rule can skip a unit.

```bash
bun run test:focused -- packages/core/src/__tests__/lint-operation.test.ts packages/lint/src/__tests__/capability-rules.test.ts
```

## Evidence

- `packages/lint/src/__tests__/capability-rules.test.ts` covers the boundary of every limit, unavailable values, contributors in the unit of the limit, and the single finding for source and rendered breaches.
- `packages/lint/src/__tests__/policy.test.ts` covers shared ancestors, collisions, turning a rule off and on, inherited options, cycles, origins, and the comparison.
- `packages/schema/src/__tests__/lint-policy.test.ts` and `packages/core/src/__tests__/lint-policy-files.test.ts` cover invalid settings, patterns, and files, and that YAML and JSON agree.
- `scripts/__tests__/lint-policy/policy.test.ts` checks that a typed policy agrees with both, in a native binary that runs none of its code.
- `packages/core/src/__tests__/lint-selection.test.ts` covers the selection table, every kind of source file, missing evidence, and explained paths.
- `apps/skillset/src/__tests__/lint-cli.test.ts` covers exit codes, usage errors, Git states, and explain through the CLI.
- `scripts/__tests__/lint-agreement.test.ts` checks that the CLI and Workbench agree on one problem that a partial causes.
- `packages/core/src/__tests__/lint-operation.test.ts` compares the report with `skillset check` and `skillset build` diagnostics over the repository's fixtures, and covers failed renders, unmapped codes, and explicit-only skills.
