---
cursor: false
---

# Skillset repository guide

This repo contains the local `skillset` compiler.

The repo now self-hosts source in the canonical Skillset workspace layout:

- standalone internal skills for developing `skillset` itself;
- one generated `skillset` plugin for using the compiler in other source-first repos.

## Doctrine

Read `docs/project/tenets.md` before changing the source contract, target rendering model, schema vocabulary, or generated-output promises. The tenets are the slow-moving design layer; implementation docs and generated agent guidance should align with them.

For source/config/frontmatter fields, follow `docs/development/schema-contracts.md`. Shared structural shape belongs in `@skillset/schema`; compiler and Workbench consumers should route through that package instead of maintaining parallel field lists. Regenerate schema artifacts with `bun run schema:generate` and verify with `bun run schema:check`.

For repository documentation, follow `docs/development/documentation-system.md`. It defines local ownership, generation, validation, migration accounting, and review expectations under the shared documentation doctrine.

## Transform safety

Follow the transform review contract in `CONTRIBUTING.md` and the meaning-before-syntax tenet. Do not infer portable intent solely from ambiguous tokens, filenames, provider names or directory prefixes. Exact mappings require current source and destination evidence at the recognizer's full breadth; one matched span never authorizes unrelated whole-document transformation.

Inspect recognizers, transformation and exception validators together. Include positive semantic cases and nearby negatives such as `@alice`, `@media`, package scopes, fences and `.claude/` marketplace paths. Reversibility, plausible output, metadata and a passing finite corpus do not establish provider equivalence. Preserve ambiguity or keep it provider-native; report loss/unsupported destinations through existing contracts. Exceptions name an owner, rationale, exact target scope, evidence and regression cases.

## Responsibilities

- Read adaptive source from a repo's `.skillset/` directory with workspace/source config in root `skillset.yaml`.
- Emit one shared plugin package per plugin at `plugins/<plugin>/`, with target-native manifests beside the portable baseline and shared generated provenance in `plugins/skillset.lock` (ADR-0037, `docs/adrs/0037-one-shared-plugin-package-per-plugin.md`).
- Emit standalone skills under configured target skill roots, defaulting to `.claude/skills` and `.agents/skills`, plus `.cursor/skills` for the Cursor target.
- Emit source rules from `<source-root>/rules/**/*.md` to Claude `.claude/rules/**/*.md`, Codex directory-local `AGENTS.md` files, and Cursor `.cursor/rules/*.mdc` files without overwriting unmanaged guidance.
- Preserve plugin boundaries across Claude, Codex, and Cursor outputs.
- Keep source-only `skillset` metadata out of generated artifacts except for lightweight generated `metadata.version` and `metadata["skillset.schema"]` fields.
- Write deterministic `skillset.lock` files near generated outputs.
- Provide local source import helpers for existing plugins and skills.

## Commands

```bash
bun run skillset:build
bun run skillset:check
bun run skillset:check:outputs
bun run skillset:check:ci
bun run conformance:fast
bun run conformance:determinism
bun run conformance:adapters
bun run conformance:external
bun run changeset:check
bun run changeset:status
bun run publish:check
bun run publish:label-release-pr
bun run publish:policy
bun run schema:check
bun run schema:generate
bun run hooks:install
bun run hooks:pre-push
bun run check:fast
bun run check:legend
bun run verify [--jobs <n>] [--force] [--keep] [--status] [<ref>...]
bun run measure:gate -- --label <label> [--repo <dir>] [--lead-in <s>] [--out <dir>] [--note <text>] [--output <path>]... -- <command>
bun run build:native -- --target <suffix>
bun run build:native-packages -- --required --pack-dir <path>
bun run native:check -- --allow-partial
bun run native:global-smoke -- --target <suffix>
bun run native:smoke -- --target <suffix>
bun run ultracite:doctor
bun run typecheck
bun run test
bun run test:focused -- <path>
bun run check
bun run check:workflows
bun run docs:check
bun run docs:generate
bun run package-ownership:guard
bun run standalone-packages:guard
bun run terminology:guard
bun run cli-surface:guard
bun run path-containment:guard
bun run public-closure:guard
bun run target-topology:guard
bun run test-fixture-temp:guard
bun run change-stream:guard
bun run generated-merge-policy:guard
bun run git-env:guard
bun run process-gone:guard
./scripts/bootstrap.sh [repo|agent|codex|claude|cursor|t3code|doctor|teardown]
```

`./scripts/bootstrap.sh sweep` still works as a legacy alias for `teardown`.

`bun run test:focused -- <path>` runs the named test files under the test sandbox; use it while iterating, then run `bun run check` before pushing. `bun run docs:generate` rebuilds generated documentation blocks and reference pages, and `bun run docs:check` (part of `bun run check`) fails when they are stale or a doc breaks the documentation system's rules. `bun run check:workflows` lints `.github/workflows/*.yml` with `actionlint` when it is installed and skips otherwise.

`bun run package-ownership:guard` blocks app-level package facade files from returning under `apps/skillset/src/`. Prefer importing an owned package root API or a documented private workspace internal directly instead of adding `export * from "@skillset/<package>/internal/*"` shims in the CLI app.

`bun run standalone-packages:guard` keeps `@skillset/legend`, `@skillset/writer` and `@skillset/env` installable without the compiler. For each package listed in `STANDALONE_PACKAGES` in `scripts/standalone-package-guard.ts` it rejects any declared dependency other than the ones `ALLOWED_DEPENDENCIES` names for that package (the writer's `jsonc-parser`; env's `jsonc-parser`, `picomatch` and `zod`), any import that is not a relative file inside the package or an allowed specifier (so no `@skillset/core` or other compiler package), and ambient runtime access through `Bun`, `process`, `fetch`, `require`, `Deno`, `import.meta` or the global object (`globalThis`). Readers in a standalone package take explicit inputs, and the writer takes the caller's file system; tests may import `bun:test`. `@skillset/env` is listed in `RUNTIME_PACKAGES` because it reads and writes files and runs Git: it may import `node:` and `bun:` modules and use the runtime globals, and its `tests/` may import `scripts/test-helpers/`. Its type-only packages (`@types/picomatch`) live in the root `devDependencies`. The packed-tarball check in `bun run check:pack` covers what is published.

`bun run terminology:guard` blocks retired compiler vocabulary (the render-result and `compile.unsupportedDestination` cutover, and the pre-ADR-0039 "instruction" spellings of rule source) from drifting back into active source, docs, generated guidance, CLI output, schema names, and tests. Agent Instructions and provider "instruction" words are not retired. It runs inside `bun run check`. When it fails, prefer fixing the source to use the derive/render/destination vocabulary; only extend the explicit allowlists in `scripts/terminology-guard.ts` for deliberate historical (ADR) or deferred-concept context.

`bun run cli-surface:guard` rejects retired CLI commands and flags in tracked docs, guidance, config, and source (tests excluded), and checks that the CLI contract, help text, runtime parser, and structured output agree. Update `scripts/cli-contract.ts` rather than reintroducing a retired spelling.

`bun run path-containment:guard` checks `apps/`, `packages/` and `scripts/` for inline filesystem containment tests. Use `isPathInside`, `resolveInside` or `assertRealPathInside` in `packages/core/src/path.ts`. The guard tracks `relative()` through local assignments, aliases and normalizers, including calls with options. It flags absolute paths, parent prefixes, parent segments and separator-prefix comparisons on resolved or canonical paths. Only the shared helper and the standalone `packages/env/src/config/paths.ts` implementation are exempt outside tests.

`bun run public-closure:guard` scans only generated public artifacts under `plugins/skillset/**` and rejects routes or references into contributor-only `skillset-dev*` material, development docs, fixtures, package internals, and repository scripts. Contributor and self-hosted `.agents/`, `.claude/`, `.cursor/`, and `.skillset/` trees are deliberately outside this public-closure scan.

`bun run git-env:guard` checks direct production and test spawn calls whose executable is a `"git"` literal or a locally initialized argv alias, and fails when they omit the shared sanitized environment (`gitSafeEnv`, `gitReadOnlyEnv`, or `testGitEnv`; inside `@skillset/env`, its own `isolatedGitEnv`). Command wrappers must sanitize at their spawn site because the syntax guard does not follow values across function parameters. Hook-exported `GIT_DIR` overrides `git -C` and cwd discovery; the helper lives in `@skillset/core` and is the only definition the compiler uses. `@skillset/env` cannot import core, so it keeps `isolatedGitEnv`, which a test in `scripts/__tests__/git-env-guard.test.ts` holds to a superset of the keys `gitSafeEnv` strips.

`bun run change-stream:guard` keeps the append-only `.skillset/changes/*.jsonl` trunk streams and the write-once pending event files under `.skillset/changes/events/` safe to merge (ADR-0045). Change commands (`change add`, `reason`, `refresh`, `ignore`, `migrate`, and the applying source lifecycle writes) never append to a tracked stream: each writes one new `events/<YYYYMMDDTHHMMSSmmmZ>-<event-id>.jsonl` file, so branches add different files and never conflict. Readers fold `ledger.jsonl`, then pending files by name, then records by line; `skillset release apply` folds pending files into `ledger.jsonl` and deletes them, and appends release/history records. `change amend` appends to `amendments.jsonl`; `release amend` appends to `release-amendments.jsonl`. These amendment commands also write trunk streams directly.

`.gitattributes` declares the built-in `merge=union` strategy for the trunk streams so restacking a release branch onto trunk keeps both sides' appended records (trunk's, then the branch's) instead of conflicting; the guard checks what union cannot — trailing newline, valid JSONL objects, record ids unique within non-amendment streams and event ids unique across `ledger.jsonl` and every pending file, the declared `merge=union` attribute, pending file names and that a pending file present at the merge-base is unedited (a release may delete it), and that trunk's stream is an in-order prefix of the working copy.

Amendment `id` values name the amended record and may repeat; the last amendment in file order wins. Record order is load-bearing because release/pending state folds events in file order (ADR-0038). The guard reads each stream at `git merge-base HEAD $(scripts/git-trunk.sh)` and fails at the first line where the working copy stops matching it, so trunk's records may never be reordered, edited, or removed; new records only go after them. Event `createdAt`/`appliedAt`/`amendedAt` is event time, not sequence, so an appended block older than trunk's tail passes and there is no allowlist. Never edit, rename, or delete a pending event file by hand. Restack (rebase onto trunk) is the supported way to update a branch: on a branch that ran `release apply`, `change amend`, or `release amend`, merging trunk into it (`git merge main`, GitHub's "Update branch") puts trunk's new records after the branch's and fails the guard by design. Never sort a stream to fix a failure; restore trunk's records exactly and move the branch's records after them.

Source control: use plain git for a single branch and `gh stack` (the `github/gh-stack` extension) for stacked work. Restack onto trunk locally with `git rebase` for a single branch, or `gh stack rebase` for a stack. `gh stack rebase` cascade-rebases every branch in the stack and `gh stack sync` also force-pushes them all and updates their PRs, so run either only on a stack you own entirely, and `sync` only when you mean to push. Never rebase or force-push a branch someone else owns.

`bun run process-gone:guard` rejects one-shot `process.kill(pid, 0)` "process is gone" assertions in `apps/`, `packages/`, and `scripts/`. After a process group is killed, Linux can briefly report a descendant as still running; tests must `await expectProcessGone(pid)` from `scripts/test-helpers/process.ts`, which polls until ESRCH or a deadline and still fails a genuine survivor.

`bun run test-fixture-temp:guard` fails any test that calls the OS `tmpdir()`, because scanning the shared temp directory races with concurrent runs. Allocate fixtures with `createTestFixtureRoot` and observe cleanup with `tempEntriesLeftBy` (both in `scripts/test-helpers/fixture-root.ts`). The few tests that must observe the real temp directory are listed in the guard with an exact owner, count, and usage.

`bun run generated-merge-policy:guard` sorts every tracked file into generated snapshot (from the committed `skillset.lock` files), append-only ledger, or authored, and checks that `.gitattributes` gives each the `merge` attribute its category needs: `union` for the change trunk streams, and the default for generated output and authored files. Generated output merges as ordinary text (ADR-0045): per-entry lock provenance means branches that change different units merge cleanly, and a true conflict (both sides changed the same unit) is regenerated with `skillset resolve`. Never add a `-merge` pattern back; GitHub's server-side merge ignores it.

`bun run target-topology:guard` uses the TypeScript AST and the canonical schema target registry to reject hand-enumerated target collections, same-subject target equality subsets, and implicit multi-target dispatch fallbacks. Deliberate schema declarations, historical migrations, and provider-native format boundaries require exact per-match allowlist evidence.

Every provider added to `docs/reference/legend/v1/providers.json` (agent runtimes and workspace hosts alike) must ship with a legend-sourcing adapter under `packages/provider-evidence/src/legend-sourcing/<id>.ts` and a matching `recorded-versions.json` entry so legend facts stay versioned and mechanically diffable instead of becoming a drift magnet. `scripts/docs/__tests__/legend-providers.test.ts` enforces this rule against an explicit, shrinking backlog allowlist; never add a new provider without either landing its sourcing adapter or recording an explicit follow-up issue and backlog entry.

`bun run skillset:check:ci` runs `skillset check --ci`, the gate behind the `skillset-ci` job in `.github/workflows/ci.yml`: lint, change-entry coverage, and generated drift. Pass `--fix` to rebuild stale generated output mechanically; CI does that on boundary pull requests and stays read-only on PRs that have stacked children. The same workflow runs `bun run check` and Changesets coverage (`changeset:check`) as separate jobs, so a green `skillset:check:ci` alone is not a green CI. Draft pull requests run `bun run check:fast` in place of `bun run check`; the full check runs once a pull request is ready for review and again on the merge queue's candidate commit. A ready pull request that changes only `packages/legend/` (Changeset entries may ride along) runs the short `bun run check:legend` inside the same required `check` job: the standalone-package and terminology guards, typecheck, the legend tests, the packed-tarball check, `docs:check` and the whitespace check. `scripts/ci-lane.ts` picks the lane and only pull requests call it, so the merge queue still runs the full check on every candidate commit, legend-only or not. Content repos scaffold the equivalent workflow with `skillset init --include ci`.

`bun run conformance:fast` reruns the fast deterministic projection and adapter conformance suites without running the whole test corpus. `bun run check` already includes those suites through `bun run test`, and `bun run check:fast` runs them without the rest of the test corpus. `bun run conformance:external` is the opt-in slow lane for pinned external adoption fixtures; it may fetch/reset clones and writes reports under `.skillset/cache/fixtures/`, so keep it out of default gates.

Record every change before pushing. Skillset keeps two independent release records and CI checks both. A **change entry** under `.skillset/changes/` is required when you change a source unit under `.skillset/` (a skill, a plugin, or this `RULES.md`): `bun ./apps/skillset/src/cli.ts check --ci --root .` names each uncovered scope and prints the exact `skillset change add <unit> --bump <bump> --reason "<reason>"` command, or `skillset change refresh @<id> --yes` when a pending entry for that scope already exists but its evidence is stale. A **Changeset** (`.changeset/*.md`) is required when you change published-package behavior or payload; `bun run changeset:check` says whether a branch needs one. A change that touches both needs both; one never stands in for the other. See `docs/reference/features/changes.md`.

Package releases are GitHub Actions-owned. Use Changesets for package-facing changes, and use `bun run publish:check` as a local dry-run preflight. Do not run `bun run publish:packages` locally unless the maintainer explicitly chooses a release recovery path.

`bun run measure:gate` records one gate invocation as attributable evidence rather than a bare number: the revision and tree SHA with any dirty entries, the pinned and ambient Bun sampled on both sides of the timed region, the lockfile hash, host capacity and load average, and resource usage where the host can report it. A sample whose ambient interpreter moved mid-run, or whose tree cannot back the revision it names, is written with `attributable: false` and its reasons. Resource usage carries its own confidence: nested `bun run` wrappers lose descendant accounting, so totals that cannot be true of the elapsed wall time are marked `suspect` and must not be quoted. The harness does not establish a cold or warm cache condition. `--repo` measures a different checkout, which is how a baseline is taken without the harness contaminating the tree it measures. `--output` (repeatable, relative to the measured checkout) records the sha256 of a file the command produced in the report's `outputs`; the sharded test runner accepts a baseline JUnit only when its report lists that file with a matching digest. Reports and raw logs land under `.skillset/cache/measure/`, which is ignored.

`lefthook.yml` is the single source of truth for the local gates. `bun run hooks:install` installs them as git hooks; `bun run hooks:pre-push` runs the pre-push gate anywhere. Pre-push does not run the full gate. It runs a repo-sanity check that `core.bare` is still false, Changesets coverage (`bun run changeset:check`), and workflow lint when `actionlint` is available, then `scripts/pre-push.ts` checks each pushed ref: whitespace against the trunk, then a `bun run verify` receipt for its tree and merge base. A ref with a receipt passes. A ref without one that is the clean checked-out tree gets the fast tier, `bun run check:fast` (the guards, typecheck, fast conformance, `ultracite:doctor`, `skillset check`, the trunk-scoped `skillset check --ci` report, and `docs:check`, about a minute). Any other ref without a receipt passes with a hint to verify it, because hosted CI runs the full gate before merge; set `SKILLSET_PUSH_STRICT=1` to fail such pushes instead. Run outside a push, it checks `HEAD`. The trunk resolves like `scripts/git-trunk.sh` (`origin/HEAD`, typically `origin/main`).

`bun run verify` runs the full gate (`bun run check`, then the `skillset check --ci` report) against exact commits, outside the push path. Each ref resolves to a commit that is checked out into a disposable `--shared` clone with a frozen install under the Bun that commit's own `.bun-version` pins, so uncommitted edits and other worktrees cannot leak in. On success it writes a receipt keyed by the commit's tree and its merge base with trunk to `<git-common-dir>/skillset/receipts/<tree>-<merge-base>.json`, which every worktree of the clone can read. The merge base is part of the key because the trunk-scoped report diffs against it: a reworded commit keeps its receipt, a restack onto a newer trunk needs a new one, and changing the gate list in `scripts/verify.ts` retires every older receipt. A rerun removes the old receipt before its gates start, so a failed or interrupted `--force` leaves the commit unverified. Several refs verify in parallel (`--jobs`, default half the cores), and none of it holds the gh-stack lock. A failed install or gate writes no receipt and keeps its logs under `<git-common-dir>/skillset/verify/<tree>-<merge-base>/` and its checkout for debugging. `--status` reports receipts without running anything and exits non-zero when a ref has none.

Ultracite is wired in setup-first mode. `bun run ultracite:doctor` must stay clean and is part of `bun run check`; `bun run ultracite:check` / `bun run ultracite:fix` expose the strict Oxlint/Oxfmt cleanup backlog but are not yet required gates.

The repo pins Bun in `.bun-version` and `packageManager`; update both together
when intentionally moving Skillset to a newer Bun runtime.

Read-only authoring aids (never write outputs or mutate config):

```bash
bun ./apps/skillset/src/cli.ts diff --root .
bun ./apps/skillset/src/cli.ts explain <path> --root .
bun ./apps/skillset/src/cli.ts status --root .
```

`bun run check` includes self-hosted source checks and generated-output verification. If `skillset:check:outputs` reports stale or hand-edited output, run `bun ./apps/skillset/src/cli.ts build --repair --root .` first (it previews; add `--yes` to write): it classifies each managed path against the lock and a fresh render, restores missing or stale output, and refuses to overwrite hand edits unless you pass `--discard-edits`. Then run `bun run skillset:build`, inspect the generated diff, and rerun `bun run check`.

## Agent work

- One writer per worktree: the agent that owns a worktree is the only one that edits it.
- Reviewers are read-only and review an exact commit SHA. A fix goes in a separate worktree or through an explicit handoff to the owner.
- Any new commit, rebase, or worktree change invalidates a review result. Reports cite the reviewed SHA, never just the branch.
- Keep mechanical formatting in its own commits, apart from behavior changes.

See "Review agent work against an exact commit" in the repository-root `CONTRIBUTING.md` for detail.

## Constraints

- Do not publish this package or add a remote unless the maintainer explicitly asks.
- Do not mutate user-level Claude or Codex config.
- Do not install, trust, or symlink generated plugins or skills into global runtime locations.
- Do not hand-edit `.claude/skills`, `.claude/rules`, `.agents/skills`, `.cursor/skills`, `.cursor/rules`, `plugins/`, the root `AGENTS.md`, or `.claude/CLAUDE.md` as source truth; this file is generated from `.skillset/RULES.md`; in this repo, edit `.skillset/` for source or `skillset.yaml` for workspace config, then rebuild.
- Keep this package focused on compilation, validation, import, and checks.
