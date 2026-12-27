---
description: Records the installed-CLI walk-through of lint adoption, its timings and limits, and the decision to leave the workspace config as YAML.
---

# Lint adoption walk-through

On December 27, 2026, we followed lint adoption from an empty repository to a verified refactor with an installed CLI, then tried lint and trial in three existing repositories. The user-facing steps are in [Adopt Lint Rules](../../guides/lint-adoption.md). Work was tracked in [SET-984](https://linear.app/outfitter/issue/SET-984).

## What was tested

- **Revision:** [ca623e36](https://github.com/outfitter-dev/skillset/commit/ca623e364a3d). The package version still reads 0.34.0, but the 0.34.0 on npm was published before this work and has no lint.
- **Install:** the launcher and one native package were packed, then installed with npm from local tarballs into a private prefix. `PATH` had Node and no Bun.
- **Platform:** Linux x64 with glibc, 4 cores. Darwin, Windows, musl and arm64 builds were not run.
- **Not tested:** model judgments, which are outside this record. No package was released and no repository was changed.

## New repository

| Step | Result |
| --- | --- |
| `init`, `new skill`, `build`, `check` | Passed. |
| Lint with no policy | Passed with the built-in defaults. |
| A YAML rule in a local package | `trial facts`, `trial check`, preview and `explain` agreed. Two findings appeared only with the draft. |
| Adoption without a digest | Refused, exit 2, nothing written. |
| Adoption after a source change | Refused, exit 1, nothing written. |
| Adoption as reviewed, then again | Wrote `skillset.lint.yaml`. The second run wrote nothing and exited 0. |
| A preset from a pinned installed package | An `error` finding exited 1. `--since HEAD` named each changed rule. The package's install script never ran. |
| A missing package or the wrong version | Lint stopped with exit 1. `check` and `build` still passed. |
| A `skillset.lint.ts` file | Refused, exit 1. |
| Rule names typed from the package's JSON manifest | A TypeScript consumer compiled, and a misspelled rule name was a type error. |
| Offline rehearsal | The preview and `trial serve` ran in a namespace with no network. A trace of the preview showed no `connect` call. |
| Fold one skill into another | The digest-checked write passed `check`. The menu went from 153 to 69 characters, and the text a reader opens went from 135 to 290. |
| Recovery | `git stash` and `git restore` brought back a passing `check`. |
| Policy moved from YAML to JSON | `--since HEAD` listed no rule with a different setting. |

The walk-through found that `skillset trial --help` hid its subcommands, and one wording slip in the refactor plan. Both are fixed in the change that adds this record.

## Existing repositories

These ran in scratch clones.

| Repository | Result |
| --- | --- |
| [Ropes 196cc25](https://github.com/outfitter-dev/ropes/commit/196cc25) | Lint passed with 2 warnings. A trial found 6 skills with no Examples section, and adoption worked. Each run took about 0.5 s. |
| [Trails a0dd9e1](https://github.com/outfitter-dev/trails/commit/a0dd9e1) | Lint stopped: the workspace lock has schema 3, which needs the generated-state rebuild first. |
| A third repository, not public | Lint stopped: `codex.skills.path` is no longer supported. |

A workspace that the current compiler can't load can't be linted. The last two need a Skillset upgrade before they can adopt lint.

## Performance

Three runs each on generated skills of 150 body lines, with three targets.

| Command | 25 skills | 250 skills |
| --- | --- | --- |
| `check --only lint` | 0.65 to 0.69 s | 2.25 to 2.44 s |
| `trial` preview | 0.65 to 0.69 s | 2.39 to 2.49 s |
| `trial facts` | 0.62 s | 2.37 to 2.46 s |
| `refactor fold` preview | 2.15 to 2.18 s | 14.6 to 15.4 s |
| `check` | 0.70 s | 3.29 to 3.46 s |

Peak memory for the fold preview on 250 skills was 320 to 344 MB. These are observations on one shared machine, not limits that a check enforces.

## Checks

- **Local:** [`lint-adoption-guide.test.ts`](../../../scripts/__tests__/lint-adoption-guide.test.ts) uses the guide's files and runs its main steps in order against the compiled CLI. It also checks that each command it runs is one the guide shows. Run it with `bun run test:focused -- scripts/__tests__/lint-adoption-guide.test.ts`.
- **Hosted:** CI runs the same test with the rest of the suite. The result for the merged revision is recorded on [SET-984](https://linear.app/outfitter/issue/SET-984), not here, because this file is part of the change it tests.

## Known limits

- The refactor preview doesn't run the lint policy, and it is slow on large workspaces. [SET-1027](https://linear.app/outfitter/issue/SET-1027) tracks both.
- The policy and package files have no JSON Schema, so editors can't complete rule names. [SET-1026](https://linear.app/outfitter/issue/SET-1026) tracks it.
- Extract is refused while the other skill links to the reference file, which is the link a fold asks the author to add.
- Lint results describe text and structure. They are not evidence of how an agent behaves.

## Decision: keep the workspace config as YAML

A typed workspace config, such as `skillset.config.ts`, doesn't deserve separate work now. `skillset.yaml` stays as it is.

- **Editors already check it.** `skillset init` writes a comment that points at the published JSON Schema, which gives completion and errors without running anything.
- **It would mean running repository code.** The compiler reads config as data. A TypeScript config has to be executed or restricted to a subset that we would have to define and defend.
- **There is nothing to import.** The types live in `@skillset/schema`, which isn't published.

The gap people would notice is in the lint files, which have no schema yet. Close that first with [SET-1026](https://linear.app/outfitter/issue/SET-1026). Reopen this decision if `@skillset/schema` is published, or if authors ask for config that YAML can't express.
