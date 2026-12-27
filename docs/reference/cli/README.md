---
description: Lists Skillset's public CLI commands, shared exit classes, and links to contract-generated command reference.
---

# CLI Reference

These pages are generated from the same typed presentation and flag contracts used by `skillset --help`. Edit those contracts when command behavior changes, then run `bun run docs:generate`.

<!-- skillset:generated:start cli-command-list -->
## Author

- [`skillset create`](./create.md) — Create a named Skillset repository.
- [`skillset draft`](./draft.md) — Preview and atomically fork a shipped skill into its draft sibling.
- [`skillset import`](./import.md) — Import provider-native or Agent standards skills and plugins into source.
- [`skillset init`](./init.md) — Initialize Skillset in an existing directory.
- [`skillset move`](./move.md) — Preview and atomically move a skill between workspace and plugin collections.
- [`skillset new`](./new.md) — Create a new plugin, skill, project agent, rule, or hook in source.
- [`skillset promote`](./promote.md) — Preview and atomically promote a draft skill to its shipped sibling.
- [`skillset refactor`](./refactor.md) — Plan and write a fold of a skill into a playbook, or its extract.
- [`skillset rename`](./rename.md) — Preview and atomically rename an authored source path.

## Build

- [`skillset build`](./build.md) — Preview or write generated provider outputs.
- [`skillset check`](./check.md) — Validate source, generated outputs, and CI readiness.
- [`skillset dev`](./dev.md) — Watch source and continuously preview or write changes.
- [`skillset diff`](./diff.md) — Show the generated-output plan without writing it.
- [`skillset update`](./update.md) — Update provider-format snapshots and generated outputs.

## Inspect

- [`skillset eval`](./eval.md) — List, run, and inspect portable skill evals.
- [`skillset explain`](./explain.md) — Explain a path's ownership, provenance, lint findings, and readers.
- [`skillset list`](./list.md) — List authored units and their generated outputs.
- [`skillset lookup`](./lookup.md) — Look up schema, provider facts, and scoped capability fidelity.
- [`skillset report`](./report.md) — Inspect immutable operational reports.
- [`skillset status`](./status.md) — Inspect workspace readiness; completed observations exit zero even when output has diverged.
- [`skillset test`](./test.md) — Run declared or ad hoc provider runtime tests.
- [`skillset trial`](./trial.md) — Preview what a draft lint policy changes, and adopt rules from it.

## Changes

- [`skillset change`](./change.md) — Record and inspect source changes before release.
- [`skillset release`](./release.md) — Audit, plan, apply, and amend releases.
- [`skillset reconcile`](./reconcile.md) — Reconcile a managed source/output conflict.
- [`skillset resolve`](./resolve.md) — Repair and stage generated-output conflicts during a rebase or merge.
- [`skillset restore`](./restore.md) — Restore a recorded generated-output backup.

## Distribute

- [`skillset distribute`](./distribute.md) — Plan distribution-ready plugin artifacts.
- [`skillset marketplace`](./marketplace.md) — Check and update curated plugin marketplaces.

## Integrate

- [`skillset hooks`](./hooks.md) — Print and run explicit hook integrations.
<!-- skillset:generated:end cli-command-list -->

For shared argument behavior, see [CLI flag conventions](../cli-flags.md).

## Exit classes

Human, `--json`, and `--jsonl` modes use the same exit class for the same
result. The shared classifier never infers a code from a message prefix.

| Class | Code | Meaning |
| --- | ---: | --- |
| success | `0` | The command completed as requested. |
| failure | `1` | Validation, data, or unexpected failure. |
| usage | `2` | The invocation itself is invalid: unknown option, missing required argument, conflicting flags, or a malformed argument value. |

A malformed argument value is a usage error (`2`); a well-formed value that
does not resolve is a failure (`1`). For example, `change show @zz` exits `2`
because `@zz` is not a hex ref, while a well-formed ref that matches no entry
exits `1`. Malformed `restore` backup ids, explicit `import --name` slugs,
and `create` names that normalize to an invalid slug also exit `2`.
Import source data and existing destination conflicts remain failures (`1`).
For `release amend`, an explicitly blank inline `--reason` is usage (`2`);
empty content read from a file or stdin remains a data failure (`1`).

Codes `3` and `4` are command-specific and appear only when a command sets them
explicitly in its result or through `CliOutputError`. The report command uses
`3` for an unreadable owned bundle. Report and structured-output invariant
failures use `4`.
Interactive prompt cancellation uses `130`.

`check --only lint` reports three outcomes of its own, so its `2` has two meanings:

| Exit | Outcome | With `--json` |
| --- | --- | --- |
| `0` | Lint finished, and nothing blocks. Warnings can remain. | `data.status` is `passed` |
| `1` | Lint finished with a blocking finding | `data.status` is `blocked` |
| `1` | The workspace could not load | `cli.failure`, with no report |
| `2` | Lint is incomplete: a rule could not finish, or `--since` lacks the evidence to choose what to report | `data.status` is `incomplete`, and a diagnostic code starts with `lint.` |
| `2` | Usage error, such as an unknown flag or an empty `--since` | `cli.usage`, with no report |

The accepted [ADR-0023 exit-code contract](../../adrs/0023-versioned-structured-output-for-cli-automation.md#exit-codes-classify-outcomes)
assigns unexpected unclassified exceptions to `4`, while the current shared
classifier defaults them to `1`. The choice between implementing that accepted
contract and formally amending it remains unresolved. The behavior described
here does not resolve that decision.
