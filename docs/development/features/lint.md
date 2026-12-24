---
description: The lint operation runs every existing check and the capability rules over one resolved workspace and returns a versioned report.
---

# Lint Operation

`lintWorkspace` runs the existing checks and the capability rules over one resolved [workspace](../../glossary.md#workspace) and returns one report. It renders once, writes nothing, and makes no network or model calls.

No command calls it yet. `skillset check`, `skillset check --ci`, and `skillset build` keep their output.

## Ownership

| Part | Owner |
| --- | --- |
| The report contract, `skillset.lint.report@1` | `packages/schema/src/lint-report.ts` |
| The capability rules and their default limits | `packages/lint/src/capability-rules.ts` |
| Loading, rendering, wrapping the existing checks, and the status | `lintWorkspace` in `packages/core/src/lint-operation.ts` |

`lintWorkspace` is a private core internal, imported as `@skillset/core/internal/lint-operation`. It takes a loaded build graph and an optional `LintPolicy`. It doesn't look for a policy file.

## Status

| Status | Meaning |
| --- | --- |
| `passed` | Every rule that applies ran, and nothing is an error. Warnings can remain. |
| `blocked` | Every rule that applies ran, and at least one finding is an error. |
| `incomplete` | A rule could not judge something. This wins over `blocked`, and the errors are still listed. |

A workspace that can't load throws from `loadBuildGraph`, as it does for `skillset check`. A workspace that loads but can't render gives an `incomplete` report: the source rules still run, each rule that needs the [render](../../glossary.md#render) is `incomplete`, and the error that stopped the render is listed once with its message.

`coverage` has one entry for each rule:

| State | Meaning |
| --- | --- |
| `ran` | The rule ran. A capability rule judged everything it applies to, and `evaluated` says how many. An older check doesn't report what it looked at, so it has no `evaluated`. |
| `incomplete` | A value was unavailable. `skipped` names the unit and the reason. |
| `disabled` | The rule has no limit, so it didn't run. |
| `not-applicable` | The workspace has nothing for the rule to judge. |

Drafts, explicit-only skills, and absent values are also listed under `skipped`, but they don't make a rule incomplete.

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

The default limits are hypotheses, not provider limits or measured quality thresholds. Every default is a warning. A policy can change a limit, set one for a rule without a default, or use the `strict` preset to make an error of every breach of a limit. `skill/duplicate-description` and `eval/skill-coverage` have no limit for a version 1 policy to name, so they stay warnings under `strict`. A version 1 policy can't turn off a rule that is on by default.

Body counts start right after the frontmatter, so the usual blank line there counts as one line and one character. The discovery budget covers plugins only: standalone skills also load descriptions up front, but no rule adds those up.

A finding is reported once for each mistake:

- When a rendered body is over a limit, one finding gives the largest rendered value and lists every rendered file that is over. It points at the reference in the authored file that adds the most, and names each contributing file with its authored size, in the unit of the limit.
- When the authored body is over too and includes add to it, that same finding also states the authored value. When nothing is included, the finding is about the authored body.
- When a description is over the 1,024 characters that providers accept, `skill/description-length` is an error and `skill/description-budget` stays quiet.
- Skills that share one description give one finding, even when each target loads a different set of them.

Duplicate descriptions are compared within one plugin, and separately among standalone skills. The comparison trims the text and collapses whitespace, and it's case-sensitive.

A skill that a target loads only on explicit request is left out of that target's discovery budget and duplicate comparison. Coverage lists it as `explicit-only`.

## Existing Checks

Each check that existed before the report keeps its code, message, path, and severity. The report adds a rule ID, the owner, and the authored line and advice when the check knows them. Rules registered in `@skillset/lint` as `skill-<name>` become `skill/<name>`. `SOURCE_CHECKS` and `RENDER_CHECKS` map the compiler's own codes.

The source warnings that `skillset build` prints are listed as `workspace/source-warning`. Their text names the file, so they have no `range`.

A Markdown link missing from the rendered package is `skill/bundle-link-missing` in a skill, and `plugin/bundle-link-missing` in a plugin's own README or agents.

A code with no rule ID goes to `unrecognized`. Its severity still counts, so an unmapped error blocks.

A link in a skill body that escapes its skill is found by a source rule and also stops the render. It's listed once. When the render stopped on a different link, both are listed.

A render error without a diagnostic code is listed in `unrecognized` as `render-failed`. A source rule can list the same mistake in its own words, because such an error has nothing to match on.

The report doesn't include checks that need managed output on disk, such as a duplicate root `CLAUDE.md`, or loss that the unsupported-destination policy reports.

## Adding a Rule

1. For a limit on a numeric fact, add the rule to `countRules` in `@skillset/schema` and to `capabilityRules` in `@skillset/lint`.
2. For a new compiler diagnostic, add its code to `SOURCE_CHECKS` or `RENDER_CHECKS`.
3. Cover the limit and one above it, and each reason the rule can skip a unit.

```bash
bun run test:focused -- packages/core/src/__tests__/lint-operation.test.ts packages/lint/src/__tests__/capability-rules.test.ts
```

## Evidence

- `packages/lint/src/__tests__/capability-rules.test.ts` covers the boundary of every limit, unavailable values, contributors in the unit of the limit, and the single finding for source and rendered breaches.
- `packages/core/src/__tests__/lint-operation.test.ts` compares the report with `skillset check` and `skillset build` diagnostics over the repository's fixtures, and covers failed renders, unmapped codes, and explicit-only skills.
