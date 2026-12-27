---
description: The lint operation runs every check and capability rule over one workspace for the CLI, explain, and editors.
---

# Lint Operation

`lintWorkspace` runs the existing checks and the capability rules over one resolved [workspace](../../glossary.md#workspace) and returns one report. It renders once, writes nothing, and makes no network or model calls.

Five readers share it, so they can't disagree about a problem:

| Reader | What it shows |
| --- | --- |
| `skillset check --only lint [--since <ref>] [--json]` | The report. The JSON envelope carries it whole in `data`. |
| `skillset explain <path> [--json]` | The findings and measured facts for the unit that owns the path, in the `lint` field |
| `skillset trial <draft-path> [--json]` | The report with and without a draft's rules, in a `skillset.lint.draft@1` report. See [Trying a Draft](#trying-a-draft). |
| `skillset trial facts`, `check`, `brief`, and `serve` | The facts a rule can read, the problems in a draft or package, and a request for a missing fact. See [Rule Authoring Steps](#rule-authoring-steps). |
| `workbenchDiagnosticFromLintFinding` in `@skillset/workbench` | A finding as an editor diagnostic, at the same path and line, with the rule ID prefixed by `lint/` |

`skillset check`, `skillset check --only outputs`, `skillset check --ci`, and `skillset build` don't run it and keep their output.

## Ownership

| Part | Owner |
| --- | --- |
| The report contract, `skillset.lint.report@1` | `packages/schema/src/lint-report.ts` |
| The policy contract and the rules a policy can set | `packages/schema/src/lint-policy.ts` |
| The capability rules' default limits and advice | `packages/lint/src/capability-catalog.ts` |
| Judging the capability rules | `packages/lint/src/capability-rules.ts` |
| Deciding whether one set of access is wider than another | `packages/lint/src/access.ts` |
| What each skill and project agent may do on each target | `packages/core/src/lint-access.ts` |
| Where a target gets less than the source asks for | `packages/core/src/lint-losses.ts` |
| Presets, policy order, the setting for a path, and comparing two policies | `packages/lint/src/policy.ts` |
| Finding and reading policy files | `loadLintPolicy` in `packages/core/src/lint-policy-files.ts` |
| The package manifest contract, and judging its examples | `parseLintPackage` in `packages/schema/src/lint-package.ts` |
| The condition a package rule can have: its parser, limits, and evaluator | `packages/schema/src/lint-when.ts` |
| Reading the headings of a Markdown body | `markdownHeadings` in `packages/core/src/markdown-headings.ts` |
| Finding a declared package in the workspace or `node_modules` | `loadLintPackage` in `packages/core/src/lint-package-files.ts` |
| Loading, rendering, wrapping the existing checks, and the status | `lintWorkspace` in `packages/core/src/lint-operation.ts` |
| Choosing the units that changed files affect | `packages/core/src/lint-selection.ts` |
| What lint knows about one path | `explainWithLint` in `packages/core/src/lint-explain.ts` |
| The draft trial contract, `skillset.lint.draft@1` | `packages/schema/src/lint-draft.ts` |
| Trying a draft against the workspace, the digest, and adoption | `previewLintDraft` in `packages/core/src/lint-draft.ts` |
| Setting rules and packages in a policy file without rewriting it | `editLintPolicy` in `packages/core/src/lint-policy-edit.ts` |
| Arguments, text output, and exit codes of `skillset trial` | `trial-args.ts` and `trial-cli.ts` in `apps/skillset/src/` |
| Git, text output, and exit codes | `check-cli.ts`, `git-changes.ts`, `git-baseline-access.ts`, and `lint-presentation.ts` in `apps/skillset/src/` |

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
| A lint policy, a file it extends, or the manifest of a package kept in the workspace | Everything |
| A deleted source file outside a surviving skill | Everything, because nothing left says who used it |
| A submodule or nested repository in the source, because Git doesn't list the files that changed in it | Everything |
| Any file or none, when the source holds a symbolic link, or one leads to a directory a rule covers or to an `AGENTS.override.md`, because Git doesn't report what changed behind a link | Everything |
| Outside the source root: a file added or deleted, an `AGENTS.override.md` that Git ignores, or a changed submodule or nested repository | Every rule, because rules check that directories exist and that nothing shadows them. A new generated file doesn't count. |
| A source file that no unit owns or reads, such as `.gitkeep` | None. `unownedPaths` lists it. |
| New or edited generated output, change records, or an edit to any other file outside the source root | None |

`changedPaths` lists the changed source and config files, and `ignoredPaths` says how many of them Git ignores. `otherChangedPaths` counts every other changed file.

When any unit is selected, its plugin and the workspace are too, so totals across units are still judged. Errors and warnings in units that weren't selected are counted in `notSelected`; they aren't reported and don't block. Three things always show: incomplete rules, `unrecognized` codes, and findings with no known owner.

`policyChanges` compares the policy at the merge base with the current one, over every unit in the workspace as it is now, selected or not. It lists the rules that run differently for a unit, and leaves out a setting that only moved to another file. A rule from a package has only `before` or `after` where only one side judges the unit, because the other side doesn't define the rule or gives it another subject. `judges` says what the rule read before and reads now, as a count's name or a condition in words, when a package changed it. A baseline policy that can't be read makes the comparison `unavailable` and selects everything. That includes one that pins a package at a version that is no longer installed, because a pinned package is always read from `node_modules` as it is now. The report isn't incomplete, because the current policy is still known. A changed built-in default or preset doesn't show, because both policies are resolved by the same version of Skillset.

`missingEvidence` says why a selection can't be trusted. Any entry makes the report `incomplete` and selects everything:

| Code | Cause |
| --- | --- |
| `baseline-unavailable` | The ref doesn't resolve, it has no merge base with `HEAD`, or the workspace isn't in Git |
| `references-unavailable` | The render failed, so the readers of a shared file are unknown |

## Explaining a Path

`skillset explain <path>` accepts a source file, a generated file, or a shared file. For a shared file it lists the units that read it, the size it adds, and the findings that it contributes to or that point at it. A skill's evals file is explained as part of the skill. `lint.state` is `absent` for a path lint doesn't measure, which doesn't change the exit code.

When the render fails, `explain` still shows the findings and measurements for a source file that a unit owns. It exits `1` with the error under `explain.render-failed`, because the file's outputs are unknown.

With a policy, `lint.policy` gives the setting of each rule for the units that own the path, and the default, preset, file, or override each option came from. `lint.policyLayers` lists where the policy comes from. Without a policy it is empty, `lint.policy` has the defaults, and the text leaves them out.

`explain` takes only paths, so it doesn't describe a rule. Each finding carries its message, limit, and advice, and the table below lists the rules.

## Trying a Draft

`previewLintDraft` takes a loaded workspace and the path of a [draft](../../configuration/lint-policy.md#try-a-draft), and returns a `LintDraftReport`. `skillset trial` parses arguments and prints that report as text or JSON. It holds no logic of its own, so another caller can use the same operation.

The operation observes the workspace once with `observeForLint`. `lintObserved` then judges the same facts twice: with the policy as it is, for `baseline`, and with the policy that adoption would write, for `current`. The second policy is the root policy file's text after `editLintPolicy`, loaded through `loadLintPolicy` with a reader that returns that text for the one file. Adoption writes the same text, so a lint run after adoption reports what `current` reported.

| Field | Meaning |
| --- | --- |
| `draft.rules` | Each rule the draft sets, whether it is selected, its setting on each side, and `notJudged` with the reason when a selected rule judged nothing |
| `examples` | Each example of the declared packages, with `expect`, `actual`, and a `problem` when they differ |
| `baseline`, `current` | Status, summary, incomplete rules, `renderFailure` when the workspace could not be rendered, and the coverage and findings of the selected rules. Each finding has its sources, `expansionPaths`, and `possiblePaths`. |
| `comparison` | `added` findings only `current` has, `removed` ones only `baseline` has, `changed` ones whose severity or limit differs, with the earlier finding in `before`, `unchanged` ones of the selected rules, the sources of the first three, and `complete` |
| `policy.changes` | The entries adoption would set in the policy file |
| `policy.activates` | Each rule that nobody selected and that a newly declared package turns on, with its setting and where that comes from |
| `digest` | A SHA-256 over the draft, the selection, each policy file and package manifest read, the facts, both reports, the policy text to write, and the rest of this report |
| `status` | `ready`, `blocked` when an example of a needed package is wrong, or `incomplete` when either side is. `incomplete` wins. |
| `adoptCommand` | The command that adopts what the preview shows: `argv` with the workspace root, and `shell`, the same command quoted. Only a `ready` preview with something to write has it. `rule-authoring.ts` adds it after the digest is made, so the text output, `--json`, and `trial_preview` give the same one. |
| `adoption` | Present when adoption was asked for: `adopted`, `unchanged`, or `refused` with the reasons. An adoption that wrote has `undo`: the file, whether adoption created it, and one step for each entry with `remove` or `restore`, what was written, the earlier setting, and the draft and package it came from. |

Two findings are the same when the same rule reports the same units at the same file. A finding on both sides is `changed` when its severity or limit differs, and `unchanged` otherwise. `comparison.complete` is `false` when either report is `incomplete`, and adoption is then refused.

An expansion path is an include chain from the unit to a file that is behind the finding. `compareFindings` in `packages/core/src/lint-draft-matches.ts` works out which ones are:

- For a heading, the chains to each included file that has the heading. A heading that the skill writes itself has none.
- For the size of a body, every chain, because each include adds to the size.
- For a finding that points at a shared file, each reader's chain to it.
- For a description, a file count, or a finding about authored text, none.

`possiblePaths` lists the unit's includes when the facts can't say which one is behind the finding. That is so for a heading that no file has as written, for one that the skill's own text and the files have more often than the rendered body does, for a condition that holds because a heading is missing, and for the output rules. The text output words these as `this skill includes`, and not as `through`. When the rendered body has a heading more often than the text and the files do, a variable makes the rest: the files that have it are in `expansionPaths`, and the other includes are in `possiblePaths`.

`parseLintPackage` and `loadLintPackage` take a reporter for example outcomes. With one, a wrong example is reported and the package still loads, which is how the preview can show what the rule would do. Without one, a wrong example is an error, as before.

`editLintPolicy` splices entries into the text by position and reads the result back. It refuses when the result would not be exactly the old settings plus the new ones. The write goes through `prepareRepositoryMutationPath` and `publishAtomicFile`, so it stays inside the workspace, refuses links, and replaces the file in one step. Just before that step, adoption reads the draft and every policy file and package manifest in the digest again, loads the policy again, and refuses on any difference.

`withLintAdoptionLock` in `packages/core/src/lint-adoption-lock.ts` holds a `withOwnedDirectoryLock` around that check and the write, so two adoptions can't both pass the check. The lock is `lint-adoption.lock` in the workspace's directory of the user's Skillset cache, keyed by the workspace's real path, so nothing about it is ever in the checkout. It is released on success and failure. One whose process has ended is taken over after 5 seconds without a heartbeat. One whose process is running never is, and the wait for it ends with an error after 10 seconds. Processes with different cache directories, or on different hosts, don't see each other's lock.

`skillset trial` exits `0` for a preview that can be adopted, an adoption, or an adoption with nothing to write. It exits `1` when an example is wrong or adoption is refused, and `2` when the preview is incomplete.

## Rule Authoring Steps

Four more operations in `@skillset/core` cover the steps around a preview. None of them writes to the workspace, runs code from the workspace, or makes a network call. `listLintFacts` and the preview render the workspace, and a render can start `git check-ignore`, which reads Git's configuration. `previewLintFixes` also starts `git apply`, in a temporary directory.

| Operation | Returns | Notes |
| --- | --- | --- |
| `listLintFacts(graph)` | `LintFactListing`, schema `skillset.lint.facts@1` | Every entry of `lintFacts` with its meaning, its kind, the key a condition reads it with, and for each phase how many values were observed, absent, and unavailable, with one sample. `status` is `incomplete` when the render failed or any value is unavailable. |
| `validateLintSource(rootPath, path)` | `LintValidationReport`, schema `skillset.lint.validation@1` | A directory or a manifest is read as a package, the policy file at the root as the policy, and any other file as a draft. Each error has a file, a `where` key path, and a line and column when the key can be found. A wrong example is an error at its own entry. `missingFacts` lists each name a rule reads that its subject doesn't have. A pinned package is read where it is installed, and a problem in it is located in its own manifest. |
| `briefMissingLintFact(request)` | `LintFactBrief`, schema `skillset.lint.fact-brief@1` | `exists` with the fact's entry, `other-kind` when the fact by that name can't answer a question of the kind asked, or `missing` with a proposed manifest and draft, the error that manifest fails with today, and what an issue must say. The error is the one `parseLintPackage` gives for the proposed text, not a copy of its wording. |
| `previewLintFixes(rootPath, patches)` | `LintFixReport`, schema `skillset.lint.fix@1` | Each patch is applied to a copy of the authored source, and the files it changes become source operations. `lintInIsolation` applies those to a disposable workspace, and `compareRefactorLint` compares the two reports, as it does for a refactor. |

`validateLintSource` reads through `readLintDraft` and `loadLintPackage`, the readers the preview uses, and follows each preset with `followPreset`, as loading a policy does, so it can't accept what a preview rejects. Those readers stop at the first problem in a file, and so does the report. The line and column come from a second parse of the same text that keeps positions, and are left out when the key isn't in the file.

`judgeLintPromises(policy, label)` in `packages/core/src/lint-promises.ts` judges each example with `promise: policy` under an ordered policy. It is pure and runs the same rule definitions as `runLint` on facts made from the example. `possibleSettings` in `@skillset/lint` gives the settings a rule can have over every combination of overrides, which is how an example without a path gets a conflict only when no scope avoids it. Each layer records the `chain` it was first reached through, so a conflict can name the presets between the policy and the setting. `validateLintSource` judges a package under each preset, and `previewLintDraft` judges the policy before and after the draft and refuses with `broken-promise` only for a conflict that is new.

`apps/skillset/src/rule-authoring.ts` maps each step to one `SkillsetCliResult`. The CLI prints that envelope for `--json`, and the server returns the same object, so the two can't differ in a field. A blank path, intent, rule, or digest is refused there too, as a usage error, so the two give the same code. The command line and the tools check only that a value was given. `trial-authoring-render.ts` holds the text forms, which only the CLI uses. Text from a draft, a package, or the workspace goes through `printable.ts` first, which spells out control and formatting characters and joins lines. A name goes into a command to copy only when `isLintFactName`, the check that `trial brief` makes, accepts it.

`skillset trial serve` is `apps/skillset/src/mcp-stdio.ts`, a server for newline-delimited JSON-RPC that knows `initialize`, `ping`, `tools/list`, and `tools/call`, and `trial-serve.ts`, which declares the tools. It is written by hand and adds no dependency, so the bundled CLI and the native binary stay as they were. The rules it keeps:

- The root is fixed when the server starts. No tool has a root argument, and each operation refuses a path outside it.
- `trial_adopt` is declared only with `--write`. Without the flag it is absent from `tools/list`, and `tools/call` answers `-32602` with the reason. With the flag it runs `previewLintDraft` with `adopt`, which writes only when the digest is the same.
- A tool result has `structuredContent` with the envelope, the same JSON as text, and `isError` when `ok` is false. A JSON-RPC error is kept for a request the server can't read, a method it doesn't have, and a tool it doesn't declare.
- Requests are handled one at a time, in order. There is no cancellation, and a line over 4 MiB, counted in bytes, is refused. When the client closes its end of standard output, the server finishes the request it is on and exits `0`.
- It speaks three of the four protocol versions that start with `initialize`. `2025-03-26` is left out, because it requires a server to accept batches. A client that asks for it is offered the newest version. The server answers `-32601` to any method it doesn't have, which a client that probes for a later version reads as a reason to fall back.

Adding a step means one case in `RuleAuthoringOperation`, its route in `trial-args.ts` and the CLI contract, and its tool in `trial-serve.ts`. The parity test in `trial-serve.test.ts` then has to list it.

## Capability Rules

| Rule | Default | What it judges |
| --- | --- | --- |
| `skill/body-characters` | 20,000 characters | The authored body and each rendered body |
| `skill/body-lines` | 500 lines | The authored body and each rendered body |
| `skill/description-budget` | 500 characters | The skill's description |
| `skill/duplicate-description` | On | Skills with the same description |
| `plugin/skill-count` | 30 skills | Skills in one plugin, without drafts |
| `eval/skill-coverage` | Off | A skill with no eval case and no activation probe |
| `plugin/discovery-budget` | No limit | Every description a plugin adds to discovery, for each [target](../../glossary.md#target) |
| `workspace/plugin-count` | No limit | Plugins in the workspace |
| `workspace/output-unsupported` | Off | Source that a target has no place for |
| `workspace/output-degraded` | Off | Source that a target receives as an approximation |
| `workspace/output-unproven` | Off | A policy that a target receives only as a record, with no known way to enforce it |
| `workspace/grant-widened` | Off | A skill or project agent that may do more than it could at the baseline |

Every rule that is on by default is a warning. A [lint policy](../../configuration/lint-policy.md) can change all of them, for the whole workspace or for some paths.

Under a policy, each unit is judged by its own setting. A finding that several skills share, for one description, is as severe as the strictest setting among them, and a skill with that rule off isn't compared at all.

Body counts start right after the frontmatter, so the usual blank line there counts as one line and one character. The discovery budget covers plugins only: standalone skills also load descriptions up front, but no rule adds those up.

A finding is reported once for each mistake:

- When a rendered body is over a limit, one finding gives the largest rendered value and lists every rendered file that is over. It points at the reference in the authored file that adds the most, and names each contributing file with its authored size, in the unit of the limit.
- When the authored body is over too and includes add to it, that same finding also states the authored value. When nothing is included, the finding is about the authored body.
- When a description is over the 1,024 characters that providers accept, `skill/description-length` is an error and `skill/description-budget` stays quiet.
- Skills that share one description give one finding, even when each target loads a different set of them.

Duplicate descriptions are compared within one plugin, and separately among standalone skills. The comparison trims the text and collapses whitespace, and it's case-sensitive.

A skill that a target loads only on explicit request is left out of that target's discovery budget and duplicate comparison. Coverage lists it as `explicit-only`.

## Default Limits

The defaults are the recommended policy. They flag outliers in the collections we measured. They aren't provider limits, and nothing here measures whether a shorter skill works better.

We counted what each limit flags in two groups, in December 2026:

- **Ours:** 60 skills from eight Outfitter repositories, with 6 plugins among them. A ninth repository didn't load, so it isn't counted.
- **Independent:** 73 skills in 14 installed plugins that don't come from those repositories. Only their source was measured, because they aren't Skillset workspaces.

| Limit | Ours | Independent | Decision |
| --- | --- | --- | --- |
| Description over 300 characters | 27 | 35 | |
| Description over 400 | 3 | 17 | `lean` |
| Description over 500 | 1 | 15 | Default |
| Body over 10,000 characters, authored | 3 | 24 | |
| Body over 10,000, rendered | 5 | Not measured | `lean` |
| Body over 15,000, authored | 0 | 14 | |
| Body over 20,000, authored | 0 | 9 | Default |
| Body over 500 lines | 0 | 1 | Default |
| Plugins over 20 skills | 1 | 0 | `lean` |
| Plugins over 30 skills | 0 | 0 | Default |
| Plugins over 50 skills | 0 | 0 | |

- **Body characters** went from 10,000 to 20,000. The old limit flagged a third of the independent skills. The [Agent Skills specification](https://agentskills.io/specification) recommends under 5,000 tokens and 500 lines, and 20,000 characters is about 5,000 tokens at four characters each, which is an estimate.
- **Eval coverage** went from on to off. In our eight repositories it gave 28 of 34 findings, about half of all skills, which buried the other six. Turn it on where evals are expected.
- **Skill count** stays at 30. The one plugin that has been over it had 48 skills, and was later consolidated to 29. A limit of 20 would still flag it, and 50 would never have.
- **Discovery budget** stays off. `lean` sets 8,000 characters. [Claude Code](https://code.claude.com/docs/en/skills) gives its skill listing 1% of the context window, which is about that for a 200,000-token window. The number is our inference, and the listing is shared by every installed plugin.

In the same eight repositories, the old defaults gave 34 budget and coverage findings and the new ones give 1.

Findings that can be false positives:

- A long body that a skill needs on every use, such as a reference table. The nine independent bodies over 20,000 characters are all long guides to one tool. Raise the limit for that skill.
- A description that lists many trigger phrases on purpose. That is most of the independent ones over 500.
- `workspace/output-unsupported` for a project-use copy of a plugin skill. It reports that the plugin's hooks or MCP servers aren't in the copy, also when the skill doesn't use them.

To try a different limit on a workspace, set it in a policy and run `skillset check --only lint`. When you change a default, measure at least one collection that isn't ours, update this table, and say in the Changeset how to keep the old value.

## Output Loss

The three `workspace/output-*` rules read the render results that a build records, before the [unsupported-destination policy](render-results.md) decides whether to stop. The list is the same whatever that policy says. They cover hooks, tool and MCP policies, rules, and plugin manifests.

| Rule | Render results | Example |
| --- | --- | --- |
| `workspace/output-unsupported` | `unsupported`, `lossy`, `failed` | A hook attached to one skill, where Codex has only plugin hooks |
| `workspace/output-degraded` | `degraded` | A plugin hook on Codex or Cursor, where fewer events and matchers exist |
| `workspace/output-unproven` | `metadata_only`, for a target | `tools: { mcp: false }`, which Codex and Cursor get as a file that nothing there enforces |

A finding belongs to the unit that asked, so an override can exempt one skill. One loss with the same reason on several targets is one finding.

Plugin hooks are always `degraded` on Codex and Cursor, because the compiler grades the feature and not each hook. A hook that uses only events and matchers that every target has loses nothing, so exempt it once you've checked.

## Wider Access

`workspace/grant-widened` renders the workspace as it was at the merge base with the `--since` ref, and compares what each unit may do on each target. It works on rendered files, so it also sees a change in a plugin's or the workspace's defaults.

| Unit | What is compared |
| --- | --- |
| Skill | Whether only a person can start it, on every target. On Claude, also `allowed-tools` and `disallowed-tools`. |
| Project agent | Claude `tools`, `disallowedTools`, `permissionMode`, and the tools that `memory` adds. Codex `sandbox_mode`, and `network_access` and `writable_roots` in `sandbox_workspace_write`. Cursor `readonly`. |

A skill that stops waiting for a person gives a finding like `claude, codex: no longer waits for a person to invoke it`. An edit to its body gives none, and neither does a narrower grant. When it isn't certain that an old grant covers a new one, such as two path patterns, the change is reported.

A unit or target that is new since the baseline has nothing to compare with, so coverage lists it as `absent`, and the text report names it. Review a new skill's access when you add it. Without `--since` the rule is `not-applicable`. A baseline that can't be rendered, or that has a symbolic link, a submodule, or a text file with a Git filter (such as Git LFS or git-crypt) in its source or config, makes the rule `incomplete`.

The baseline is written to a temporary directory and removed. The repository, its index, and its working tree aren't changed, and nothing is fetched. Git runs there without your settings, so no hook or content filter runs.

Not compared yet:

- Hooks, such as a matcher that covers more tools
- MCP servers that are added or changed
- Agents that a plugin ships
- Other settings on a Claude agent, such as `isolation`
- Codex approval settings, the `exclude_*` options in `sandbox_workspace_write`, or access set by a target's own settings files
- A renamed skill, which counts as new

## Policy

`loadLintPolicy` reads each file as data, checks it with `parseLintPolicy`, and puts the layers in order with `orderPolicyLayers`. YAML, JSON, and a typed `LintPolicy` all go through the same parser, which expands shorthand and gives each pattern one spelling. That is why a pattern that `Bun.Glob` would silently read as literal text, such as one with an unclosed brace, is an error and not a policy that matches nothing.

The policy covers the capability rules only. Making an existing check a warning would report a pass for a workspace that then fails to build.

`packages/schema/src/lint-schema.ts` builds the JSON Schemas for policies and packages from the same rule, preset, and fact lists that the parsers read, and `bun run schema:generate` writes them. The parsers stay the authority. Their tests run each accepted and refused input through the schema too, and name the ones only a parser can refuse.

Not supported yet:

- `skillset.lint.ts`. `LintPolicy` is typed, but `@skillset/schema` isn't published, so authors can't import the type. The fixtures in `scripts/__tests__/lint-policy/` show a typed policy read without running it, and one compiled to JSON with explicit trust.

## Packages

A policy can declare [packages](../../configuration/lint-policy.md#packages) of rules and presets. `loadLintPolicy` reads each one before it checks the file's rules, because the rules a file can set are the built-in ones plus those of the packages it declares.

- **One manifest.** `parseLintPackage` checks the manifest and judges every example with the code that judges real units: `isOverLimit` for a count, as in `judgeBudget`, and `evaluateLintWhen` for a condition, as in `judgeCondition`. An example's Markdown body is read by `markdownHeadings`, which core passes in, because the schema package has no Markdown parser. Each preset is parsed by `parseLintPolicy`, so a preset and a policy file can't drift apart.
- **No code.** A package is found by a path in the workspace, or as `node_modules/<name>` at the workspace root with the pinned name and version in its `package.json`. Nothing resolves modules, reads `exports`, walks up from the root, or runs. The compiled CLI has no runtime beside it, and doesn't need one.
- **Two rule forms.** `count` is a limit on one count of one subject, judged by the code that judges the built-in budgets. `when` is a [condition](../../configuration/lint-policy.md#conditions): a tree of `all`, `any`, and `not` over tests of entries in the `lintFacts` catalog. A rule has exactly one form. A manifest that uses a key this version doesn't know is an error, not a rule that is quietly skipped.
- **Data only.** `parseLintWhen` reads a closed set of keys and checks every fact name against the catalog for the rule's subject. Text is compared for equality, so a string that looks like code or a pattern is plain text. There is one Markdown selector, for a heading by text and level. A condition holds at most `LINT_WHEN_LIMITS.nodes` parts at `LINT_WHEN_LIMITS.depth` levels. The parser fills in every phase and unwraps a list of one, so `comparePolicies` sees no change between two ways to write the same condition.
- **Four answers.** `evaluateLintWhen` returns true, false, `absent`, or `unavailable` for one unit. `all` is false when any part is false, and `any` is true when any part is true. Otherwise `unavailable` wins over `absent`, and `not` keeps both. `present` is the one test that turns a value that doesn't exist into an answer. `judgeCondition` reports true as a finding, skips `absent` as settled, and skips `unavailable` as incomplete. A test is true when any of the unit's values makes it true, because a standalone skill has one rendered file for each skill root.
- **Limits.** `max` exists only when a comparison reads it, and only a `gt` that isn't below a `not` can, so "over the limit" is true of every rule with a limit. `policyRuleOf` gives such a rule a limit a policy can set, and gives any other rule a severity alone. `LintPackageRules` says the same in types.
- **Findings.** A finding for a condition names what made it true. It has `actual` and `threshold` when a comparison with `max` did. Its range is the largest include for a rendered limit, the heading's line for a source heading, the shared file for a fact about one, and the unit's own file otherwise.
- **Names.** A namespace can't be a `LintScope`, and every rule and preset starts with its namespace, so no package rule can take a built-in rule's ID or another package's.
- **Order.** A package preset is a layer like a file. `orderPolicyLayers` places it by its full name, so a preset that two others extend is one layer at its first place.
- **Origins.** A layer from a package preset, and the default of a package rule, have a `package` origin with the namespace, the directory, and the name and version when pinned.
- **Baselines.** A package in the workspace is read from Git at the merge base, like a policy file. A pinned package is always the installed one, and loads only at the pinned version, so a baseline that pins another version is `unavailable`.

Not supported yet:

- A package that depends on another package, or a preset that extends another package's.
- Rules for the `eval` and `rules` scopes.
- A comparison of one fact with another, a pattern over text, and a selector for anything in Markdown but a heading. Each needs a declared fact or a new test first. The policy guide says [how to ask for a fact](../../configuration/lint-policy.md#when-a-fact-is-missing).
- Two tests held to the same rendered file. Each test is judged over all of a unit's files.
- An example with several rendered files, or with a value that couldn't be read. Those cases are tested in `packages/lint/src/__tests__/capability-rules.test.ts` instead.
- A pinned package outside the workspace root's `node_modules`, such as one hoisted to a parent directory.
- Proof that a pinned version's content is unchanged. The version is trusted, and no hash is recorded.

## Existing Checks

Each check that existed before the report keeps its code, message, path, and severity. The report adds a rule ID, the owner, and the authored line and advice when the check knows them. Rules registered in `@skillset/lint` as `skill-<name>` become `skill/<name>`. `SOURCE_CHECKS` and `RENDER_CHECKS` map the compiler's own codes.

The source warnings that `skillset build` prints are listed as `workspace/source-warning`. Their text names the file, so they have no `range`.

A Markdown link missing from the rendered package is `skill/bundle-link-missing` in a skill, and `plugin/bundle-link-missing` in a plugin's own README or agents.

A code with no rule ID goes to `unrecognized`. Its severity still counts, so an unmapped error blocks.

A link in a skill body that escapes its skill is found by a source rule and also stops the render. It's listed once. When the render stopped on a different link, both are listed.

A render error without a diagnostic code is listed in `unrecognized` as `render-failed`. A source rule can list the same mistake in its own words, because such an error has nothing to match on.

The report doesn't include checks that need managed output on disk, such as a duplicate root `CLAUDE.md`. Loss that the unsupported-destination policy reports is there only when a policy turns on the [output rules](#output-loss).

## Running Lint From Another Tool

A tool that runs lint for a repository, such as [Ropes](https://github.com/outfitter-dev/ropes), starts `skillset check --only lint --json --root <workspace>` and reads the result. Skillset keeps deciding what each rule means, how severe it is, and what it covers. The other tool decides when lint runs, and shows the answer.

No Ropes adapter exists yet. `scripts/__tests__/lint-consumer/consumer.ts` is a test-only model of one, written against the adapter interface in Ropes at commit [`196cc25`](https://github.com/outfitter-dev/ropes/tree/196cc2591900b04826a002e6ffb38005aa999991). A real adapter would also need a key in the Ropes config that turns it on. A repository should keep its own lint script until a real adapter agrees with it.

A consumer follows these rules:

- **Start it once.** One run judges the whole workspace. Don't start it for each file, and don't retry it.
- **Trust an answer only when all of it agrees.** The output is one JSON document with `schemaVersion` `skillset.cli.result@1`, and `data.schema` is `skillset.lint.report@1`. The process exit code, `exitCode`, `ok`, `data.status`, the counts in `summary`, and the states in `coverage` all have to agree, and at least one rule has to have run. The state of every rule in `coverage` is `disabled`, `incomplete`, `not-applicable`, or `ran`, and any other state makes the run incomplete. Every count is a whole number, zero or more. A run that passed has no diagnostic with severity `error`, so reject one that does. Ignore keys you don't know.
- **Treat everything else as incomplete.** That includes a missing binary, a crash, another exit code, output that is cut short, and an unknown schema version.
- **Don't read exit `1` alone as a finding.** It also means that the workspace, its policy, or a lint package couldn't be read. Then `data` has no report, and `diagnostics` says why.
- **Keep the IDs.** Use `ruleId` as the rule's name, not `code`. An entry in `unrecognized` has no rule ID, so use its `code`, and count its severity. Keep the order that Skillset gives.
- **Keep warnings from blocking.** Ropes blocks on a finding that has no enforcement level, so a warning has to be marked advisory.
- **Give every finding a place.** `range.path` is the authored file. A finding without a range belongs to `skillset.yaml`. If a finding is about a file that the other tool didn't select, the run is incomplete. Dropping it would report a pass.

| Skillset | Consumer |
| --- | --- |
| Exit `0`, `passed` | Exit `0`. Warnings are shown. |
| Exit `1`, `blocked` | Exit `1` |
| Exit `2`, `incomplete` | Exit `2`. The findings are still shown. |
| Exit `1` without a report | Exit `2`, with the reason from `diagnostics` |
| Anything else | Exit `2` |

### Changed Files

Check the whole workspace when any file changes. A list of changed files isn't enough: a problem can be in a skill that includes the changed file, and a file outside the source root can change what a rule finds.

`--since <ref>` selects those readers, but its report names the selected units and not their files. It also only counts the problems it leaves out. So a consumer that answers for each file can call a file clean only when it is in `changedPaths`, or when nothing was left out.

### A Delegation Is Not a Result

A `[delegates.skillset]` entry in `ropes.toml` records that Skillset owns some paths. Ropes doesn't start Skillset for it. With only that entry, the result of `rope check` depends on Ropes' own checks alone. When those checks pass, it prints `Clean` and exits `0`, even in a workspace where lint exits `1` or `skillset` isn't installed. Its output lists the delegated paths as not run. Keep running `skillset check --only lint` beside it, and never take the exit code of `rope check` as a lint result.

## Adding a Rule

1. For a limit on a numeric fact, add the rule to `countRules` in `@skillset/schema` and to `capabilityRules` in `@skillset/lint`. For a capability rule without a limit, add it to `policyRules` instead of `countRules`. A rule that reads something other than facts takes it from `LintEvidence`, which is gathered only when the policy can turn the rule on. List it in [Lint Policy](../../configuration/lint-policy.md#rules).
2. For a new compiler diagnostic, add its code to `SOURCE_CHECKS` or `RENDER_CHECKS`.
3. Cover the limit and one above it, and each reason the rule can skip a unit.

```bash
bun run test:focused -- packages/core/src/__tests__/lint-operation.test.ts packages/lint/src/__tests__/capability-rules.test.ts
```

## Evidence

- `packages/lint/src/__tests__/capability-rules.test.ts` covers the boundary of every limit, unavailable values, contributors in the unit of the limit, and the single finding for source and rendered breaches. For a package rule with a condition, it covers the range of each kind of finding, policy settings, and values that don't exist or couldn't be read.
- `packages/lint/src/__tests__/evidence-rules.test.ts` covers the presets, when one grant covers another, and the output and access rules, with exemptions and unknown evidence.
- `packages/core/src/__tests__/lint-evidence.test.ts` covers the access each target's files give, a user-only skill that opens up, and the losses of a real fixture.
- `apps/skillset/src/__tests__/lint-access-cli.test.ts` compares access with a Git baseline, with a harmless edit, a new skill, and baselines that can't be used.
- `packages/lint/src/__tests__/policy.test.ts` covers shared ancestors, collisions, turning a rule off and on, inherited options, cycles, origins, and the comparison.
- `packages/schema/src/__tests__/lint-policy.test.ts` and `packages/core/src/__tests__/lint-policy-files.test.ts` cover invalid settings, patterns, and files, and that YAML and JSON agree.
- `scripts/__tests__/lint-policy/policy.test.ts` checks that a typed policy agrees with both, in a native binary that runs none of its code.
- `packages/schema/src/__tests__/lint-package.test.ts` covers the manifest: versions, names, counts, conditions, examples that don't hold or leave out what the rule reads, and presets.
- `packages/schema/src/__tests__/lint-when.test.ts` covers every key, operator, name, and type a condition rejects, the size limits, text that looks like code, and each answer under `all`, `any`, and `not`.
- `packages/core/src/__tests__/lint-promises.test.ts` covers promises under presets, defaults, a policy, overrides with and without a path, and a draft, with both rules, the chain, and the value of each conflict, and the unknown results.
- `packages/core/src/__tests__/lint-replay.test.ts` covers a plugin that goes from 48 skills to 29 under limits of 30 and 50, missing and unusable revisions, a renamed skill, a partial clone, links that lead outside, and a repository whose filters and hooks would run on a checkout. It checks that no file of the workspace or its repository changes.
- `packages/core/src/__tests__/lint-comparison.test.ts` runs both policies over both revisions for content-only, policy-only, mixed, and unsupported changes. It covers a 31st skill beside a limit that goes from 30 to 50, and a replacement rule that drops an example while the counts stay equal.
- `packages/core/src/__tests__/lint-fix.test.ts` covers a fix that breaks a link beside one that works, each other state, patches that reach outside the authored source, and a workspace that doesn't render. It checks that no file of the workspace changes.
- `packages/core/src/__tests__/markdown-headings.test.ts` covers what is a heading and what is only text that looks like one, such as a line in a code fence.
- `packages/core/src/__tests__/lint-package-files.test.ts` covers finding a package by path and by pin, links, every way a declaration can fail, shared presets, origins, and comparing two policies with packages.
- `scripts/__tests__/lint-package/package.test.ts` packs a fixture package, unpacks it into `node_modules`, and checks in a native binary that it resolves and judges exactly as its directory does, with no install and none of its code run. It also compiles a consumer against the package's own types, and checks that two rules typed as `LintPackageRule` are the rules the manifest holds.
- `packages/core/src/__tests__/lint-selection.test.ts` covers the selection table, every kind of source file, missing evidence, and explained paths.
- `packages/core/src/__tests__/lint-authoring.test.ts` covers the fact listing against a real render and one that fails, located errors in drafts and packages, wrong examples, missing facts, preset cycles, pinned packages, symbolic links, paths outside the workspace, and the brief for a fact that exists, one that doesn't, and a request it refuses.
- `apps/skillset/src/__tests__/trial-serve.test.ts` starts the server as a process and runs the steps from intent to adoption through a client. It compares each tool's result with the command's JSON field by field, compares the tree before and after a read-only session, and covers a stale digest, an adoption without the flag, and a workspace that doesn't render. `mcp-stdio.test.ts` covers the protocol: versions, order, malformed lines, and unknown methods.
- `apps/skillset/src/__tests__/trial-authoring-cli.test.ts` covers the text of each step, the undo lines after an adoption, and the arguments each route refuses.
- `apps/skillset/src/__tests__/lint-cli.test.ts` covers exit codes, usage errors, Git states, and explain through the CLI.
- `scripts/__tests__/lint-consumer/consumer.test.ts` runs the CLI alone and through the model consumer, and compares selection, findings, and exit codes. It also covers missing packages, a missing binary, output that can't be trusted, how often the CLI starts, and a recorded Ropes run that has only a delegation.
- `scripts/__tests__/lint-agreement.test.ts` checks that the CLI and Workbench agree on one problem that a partial causes.
- `packages/core/src/__tests__/lint-operation.test.ts` compares the report with `skillset check` and `skillset build` diagnostics over the repository's fixtures, and covers failed renders, unmapped codes, and explicit-only skills.
