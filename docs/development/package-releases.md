---
description: The package-release contract defines Changeset ownership, automated policy, local preflight, trusted publishing, and recovery boundaries.
---

# Package Releases

This page covers the npm package release path for the public Skillset distribution packages. It is separate from Skillset [source-unit](../glossary.md#source-unit) releases under `.skillset/changes`, which describe authored plugin, skill, and [generated-output](../glossary.md#generated-output) provenance.

## Ownership

GitHub Actions is the package release operator. Local commands are diagnostics and dry-run aids; coordinated publication runs from the `Release` workflow on `main`.

Changesets owns npm package version and package changelog calculation. The Skillset change/release commands continue to own source-unit reasons, release state, generated entity changelogs, and [target](../glossary.md#target) output [drift](../glossary.md#drift). Do not collapse these two release systems unless a future explicit bridge is designed.

GitHub applies its bot-approval gate whenever the repository `GITHUB_TOKEN` creates or updates the generated `changeset-release/main` pull request. After every such update, a collaborator must approve the pull request workflow runs, then confirm that the PR-associated, exact-head `check`, `skillset check --ci` gate, and every other applicable workflow are green. Keep the release PR unmerged until that exact-head evidence is green. A manual `workflow_dispatch` run is diagnostic evidence only; it is not a substitute for required checks attached to the pull request head.

Unattended generated-PR CI requires a separately approved, least-privilege GitHub App or personal access token so the update is not attributed to the repository `GITHUB_TOKEN`. Provisioning or storing that credential is an explicit repository-administration action and is outside this workflow's contract. Do not use `pull_request_target` to execute generated release PR code: its privileged default-branch context is the wrong trust boundary for code checked out from a pull request.

The unscoped `skillset` package, the standalone `@skillset/env` environment compiler, `@skillset/cli`, and the five initial `@skillset/native-*` packages are public. `@skillset/cli` owns the complete Bun-targeted artifact. The unscoped package is a dependency-free Node launcher whose optional dependencies select exactly one matching native package by operating system, CPU, and Linux libc. Changesets keeps all eight packages in one fixed version group because `skillset` owns the product version. The remaining scoped workspace packages are private implementation packages: `@skillset/core` is the internal compiler/library boundary, `@skillset/provider-evidence` stores deterministic provider facts and registry contracts, and the other scoped packages support schema, lint, toolkit, transform, and workbench surfaces behind that boundary. Do not include those private packages in npm publish automation or treat their exports as semver-stable.

## Flow

The data-only `@skillset/legend` tarball is not a member of the release set. See [the legend boundary](../adrs/0047-public-registry-ships-data-only.md) and the [isolated legend release workflow](#release-the-legend). A legend release does not change the default Skillset install.

Feature branches that change package-facing behavior should include a `.changeset/*.md` file on the branch that owns the behavior. In stacked PRs (`gh stack`), keep release intent branch-local: do not hide lower-branch package changes by adding one cleanup Changeset at the stack tip. If the lower branch owns the package-facing code, the lower branch owns the Changeset, and any missing release intent should be fixed on that branch before restacking upward.

The aggregate `skillset check --ci` command applies this package guard only when the checked workspace contains `.changeset/config.json`, the explicit marker that Changesets owns npm release intent there. A downstream authoring repository is not opted in merely because it has a root `package.json` or renders a plugin package; without that configuration, Skillset continues to enforce source-unit ledger coverage and generated-output readiness but does not impose this compiler repository's package-path policy.

This gate detects participation in Changesets policy; it does not discover every publishable package or make the current Skillset compiler path table generic. A non-Skillset repository that uses Changesets should keep its own package-aware release validation in CI for paths outside this compiler-oriented classifier.

Package-facing means a change that can affect a public CLI package payload or its runtime behavior. The guardrail intentionally does not treat docs, workflow files, release scripts, generated Skillset source-unit state, fixtures, or repo-only maintenance as package-facing by default. Current package-facing paths are:

| Path | Why it requires a package Changeset |
| --- | --- |
| `README.md` | Canonical README source copied into the published package. |
| `apps/skillset/src/**` except tests | CLI runtime source bundled into the package. |
| `apps/cli/package.json` | Public Bun package metadata, bin, dependency, runtime-floor, and version-bearing state. |
| `apps/skillset/package.json` | Published package metadata, bin entries, dependencies, and version-bearing state. |
| `apps/native-*/package.json` | Public platform package identity, compatibility selectors, payload, and version-bearing state. |
| `scripts/build-package.ts`, `scripts/native-packages.ts` | Public launcher, Bun CLI, and native package assembly behavior. |
| `packages/core/src/**` except tests | Internal compiler/library implementation bundled through the CLI. |
| `packages/lint/src/**` except tests | Lint implementation consumed by the CLI. |
| `packages/provider-evidence/src/**` except tests | Adopted provider [destination](../glossary.md#destination)-format snapshots, schema evidence, and migration registry consumed by the CLI and core conformance checks. |
| `packages/schema/src/**` except tests | Source contract schemas, validators, examples, and artifact generation consumed by the CLI, Workbench, and generated editor-schema references. |
| `packages/toolkit/src/**` except tests | Runtime helper surfaces intended for hook scripts and compiler-owned wrappers. |
| `packages/transforms/src/**` except tests | Transform implementation consumed by the CLI. |
| `packages/*/package.json` for `core`, `lint`, `registry`, `schema`, `toolkit`, and `transforms` | Runtime dependency and package metadata for the private workspace packages that feed the CLI. |
| `bun.lock` / `bun.lockb` | Dependency resolution that can alter the packaged CLI runtime. |

`bun run changeset:check` enforces this boundary. It fails when package-facing paths change without an active `.changeset/*.md`, when an active Changeset appears on a branch that only changes repo machinery, or when a pending Changeset mixes either public package with ignored private `@skillset/*` packages. Deleted Changesets are ignored so cleanup branches can remove mistaken package-release entries. Private-only Changesets remain valid internal evidence; a public Changeset should list only packages that Changesets can version.

Provider and schema changes usually have two evidence surfaces. The package Changeset explains the npm-facing behavior change, while the Skillset pending change entry explains any source-unit or generated-output provenance change in the local workspace. Generated schema artifacts under `docs/reference/schemas/` and `docs/reference/examples/` are reviewed with the contract change but do not replace the `.changeset/*.md` entry because they are derived from `packages/schema/src/**`.

Use these package changelog shapes for common provider/schema updates:

| Drift class | Changelog wording shape |
| --- | --- |
| Compatible provider refresh | `Refresh provider schema snapshot evidence for <surface>; generated output stays byte-compatible.` |
| Safe migration | `Add a safe <provider> <destination> destination-format update so skillset update --yes can rewrite generated outputs without source changes.` |
| Manual review | `Record <provider> <destination> destination-format drift as manual review so Skillset reports the affected outputs without rewriting source or generated files automatically.` |
| Schema contract change | `Update the <field/surface> schema contract and regenerate editor schema artifacts so CLI, Workbench, and docs share the same validation shape.` |

When a branch with unreleased Changesets merges to `main`, `.github/workflows/release.yml` runs `changesets/action` to create or update a `chore(release): version packages` pull request. Skillset then applies missing release intent labels to that generated version PR. It preserves any existing human-provided label family and only fills gaps. The labeler uses source PR evidence from the package release range: if every consumed Changeset source PR carries explicit `stack:boundary` evidence and the generated version is stable, it may add `publish:auto`; otherwise it adds `publish:manual` so the release stays behind the protected environment.

After each Changesets update, the workflow keeps package-specific release notes expanded and groups empty package sections under a collapsed **Version-aligned packages** heading. Inside are the explanation “No package-specific release notes” and a list of package names and versions. This describes missing separate notes, not unchanged binaries: the native packages still contain the updated compiler. The formatter changes only the PR body, not package versions, changelogs, or publication. If Changesets omits notes because the body exceeds GitHub's size limit, the formatter leaves that warning and the remaining sections unchanged.

When the version PR merges to `main`, the same workflow checks the exact eight-package npm set and resolves the release intent labels from the merged version PR. A fresh low-risk generated release may publish through `npm-auto`; anything ambiguous routes to the protected manual `npm` environment. A recoverable partial release always routes through `npm`, even when its source policy was automatic. `publish:none` skips npm and GitHub release creation, while `publish:block` stops the workflow.

Before npm publication, the workflow resolves the protected macOS signing policy, builds one release artifact from the version commit, runs direct and global-install smoke on all five target hosts, and attests the exact five archives plus manifest and checksum file. The current implementation accepts only an explicit `SKILLSET_MACOS_SIGNING_POLICY=unsigned`; here `unsigned` means no Developer ID identity or notarization, while the native builder still applies the identity-free ad hoc signature required to execute Bun's Darwin output. A missing, unknown, or `required` value fails closed because protected signing and notarization are not yet implemented. Protected signing must replace the ad hoc signature before final archive assembly when that policy changes because signatures alter the executable and archive hashes.

The publisher uses npm 11.12.1 to stage all eight tarballs before the first registry mutation. It records each tarball's SHA-512 integrity and publishes the five native packages, `@skillset/env`, and `@skillset/cli` in order. Each prerequisite's version must appear before the next publish so an interrupted run leaves a prefix the protected workflow can resume. The publisher then verifies all seven prerequisites concurrently for the exact version, dist-tag, integrity, and SLSA provenance. It rechecks all seven before publishing `skillset` and waits for the launcher to pass the same verification.

Propagation polling backs off from 3 seconds to a maximum 30-second interval, with up to thirty minutes per package for each wait (`PROPAGATION_WINDOW_MS` in `scripts/publish-propagation.ts`). The 0.28.0 release showed npm can take longer than five minutes to expose provenance, and the Windows version in 0.32.1 took about seventeen minutes to appear. A release retry makes the formula draft ineligible for automatic Homebrew landing. After tap CI passes, a maintainer must dispatch the tap's `brew pr-pull` workflow for the draft's tested head.

Release planning and preflight wait for complete metadata on occupied versions before applying strict release-set checks. An absent suffix remains missing without a propagation wait. An absent package before a later published package may be a stale registry read, so planning polls that gap with the same bounded verification before applying the strict prefix check. A gap that stays absent times out without publishing. Before each publish attempt the publisher checks the registry again and skips occupied versions, failing at once if an occupied version's integrity differs from the staged tarball. If npm reports that the exact target version is occupied, the publisher still verifies matching staged integrity, provenance, and dist-tag before the launcher can publish. Other npm errors fail immediately. A propagation timeout names the affected packages and explains that publication may already have succeeded. Inspect registry state before retrying through the protected release workflow.

A partial prefix may resume through the manual environment while the launcher is absent. A non-prefix state, missing provenance, immutable tarball mismatch, dist-tag drift, or a launcher published before a prerequisite blocks and requires a new version instead of silent repair.

After the registry set is complete, the workflow verifies every GitHub attestation, resolves the commit where all eight manifests acquired the product version, and creates or verifies the matching `v<version>` tag. GitHub release recovery is byte-safe: matching assets are retained, missing assets are uploaded, and mismatched or unexpected assets block without clobbering. The final release must contain exactly the five native archives, `skillset-v<version>-manifest.json`, and `skillset-v<version>-SHA256SUMS`.

The publish wrapper derives the npm dist-tag from the version: stable versions publish to `latest`, and prerelease versions publish to their prerelease label such as `beta`.

## Next Prerelease Channel

The `next` channel lets merged work be installed and tested before a stable release. Merging to `main` is the approval: nobody approves a `next` publish by hand. Stable releases keep the version PR and the protected route above.

Every push to `main` runs the small **Release Next Dispatch** workflow, which starts a separate `Release` run with `channel=next`. It lives outside `release.yml` because a stable run waiting on `npm` approval holds that workflow's concurrency group, and a dispatcher inside it would queue behind the gate. That run uses its own concurrency group (`…-next`), so a long `next` build never holds the stable group and cannot cause a queued stable publish to be cancelled as a superseded pending run. The `next` run skips the version PR and every stable job.

`bun scripts/next-release.ts plan` decides whether to publish and which version to use:

1. It reads the pending stable version for `skillset` from `changeset status`. With no pending public release, it stops.
2. It finds the nearest `v*-next.*` tag reachable from `HEAD` and publishes only if a [package-facing path](#flow) changed since that tag. The diff disables rename detection, so moving a package-facing file elsewhere still counts. Docs, workflow, and other repo-only merges do not produce a new prerelease. A manual dispatch with `channel=next` and `force=true` skips this filter.
3. It waits for the same exact-SHA CI checks the stable policy reads, and fails closed when CI is red or still pending at the deadline.
4. It picks `<pending version>-next.<n>`, where `n` is one more than the highest `next` number for that base on any of the eight packages. Counting every package means an abandoned partial prerelease is skipped instead of recovered with different bytes.

The version is applied to the eight release manifests inside each job by `bun scripts/next-release.ts apply --version <version>` and is never committed. The native build, five-host smoke, asset attestation, `publish:release-check` preflight, and staged publisher are the same ones the stable route uses. The `Native` workflow takes the version through its `next-version` input. A guard step refuses to publish unless the version resolves to the `next` dist-tag, so this lane cannot move `latest`.

Publication runs in the `npm-next` GitHub environment. After the registry set is complete, the run tags the source commit `v<version>` so each prerelease maps to an exact commit. It does not create a GitHub release or touch the Homebrew tap. Install a prerelease with `npm install --global skillset@next`.

When the version PR later publishes the stable version to `latest`, the `next` dist-tag stays on the last prerelease until the next `next` publish.

### Repository settings for `next`

- Create the `npm-next` environment with **no required reviewers**, deployment branches limited to `main`, and no secrets. GitHub creates a referenced environment on first use without any rules, so create it before the first `next` run.
- npm needs no change. The trusted publisher for each package names `release.yml` and leaves the environment blank, which already covers `npm-next`.
- Keep `npm` protected with required reviewers. The `next` lane never uses it.

## Approval and Concurrency Waits

Release retains its workflow-level concurrency group and protected `npm` / `npm-auto` environments; only the `next` lane runs in its separate `-next` group. An unapproved gate can therefore keep a later run queued without jobs. The independent **Release Wait Diagnostic** workflow makes this visible without approving, cancelling, or blocking publication. Its job name is separate from the exact-SHA CI gates used by release policy; do not make the diagnostic a required release check.

The diagnostic runs every 15 minutes at offset minutes 7, 22, 37, and 52, on Release requested/in-progress/completed events, and on manual dispatch. Automatic triggers become active after the workflow reaches the default branch. GitHub can delay or drop scheduled runs; event triggers improve responsiveness but do not replace periodic observation, and the requested event does not cover reruns. See [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).

A main-branch Release run at least **60 minutes old** that currently has a pending environment gate, a zero-job queue, or an unexplained `waiting` state produces a failed diagnostic with an Actions job summary and error annotation. The threshold allows normal setup and operator response while surfacing the recorded multi-hour waits. The age comes from run creation: GitHub does not expose a reliable required-reviewer wait-start timestamp, so a long build followed by a new approval gate can also trigger attention. The summary explicitly distinguishes run age from approval-wait duration, lists gate and eligible-reviewer links, and reports ordinary active work separately. Notification delivery follows the maintainer's GitHub Actions settings; the result is always available in the diagnostic's Actions run.

The script paginates each active main-branch status and asks GitHub for runs already at least 60 minutes old when the diagnostic starts. Younger runs are visible in the Release workflow and excluded before pagination so their status changes cannot invalidate the stale-wait evidence. The script excludes pull-request syntax-validation runs. API failures, changed or truncated pagination, and unstable observations in the queried runs fail as **evidence unavailable**. A zero-job queue plus an older same-branch gated run is consistent with a held concurrency group. The API does not expose lock ownership. See the [workflow runs API](https://docs.github.com/en/rest/actions/workflow-runs) and [workflow jobs API](https://docs.github.com/en/rest/actions/workflow-jobs).

To inspect current Release state directly:

```bash
for status in requested queued pending in_progress waiting; do
  gh api --paginate "repos/outfitter-dev/skillset/actions/workflows/release.yml/runs?branch=main&status=$status&per_page=100"
done
gh api --paginate 'repos/outfitter-dev/skillset/actions/runs/RUN_ID/jobs?filter=latest&per_page=100'
gh api repos/outfitter-dev/skillset/actions/runs/RUN_ID/pending_deployments
```

Replace `RUN_ID` with the observed run ID. Inspect its linked environment protection rules and eligible reviewers before deciding whether to approve, cancel, or recover a release. Those actions retain their separate maintainer authority; the diagnostic never performs them.

## Homebrew Handoff

Homebrew is the native macOS path for Apple Silicon and Intel systems. After a stable `latest` release is reconciled, the Release workflow calls the reusable `Publish Homebrew` workflow with the published tag. Prereleases and older stable tags are rejected so they cannot replace the current formula.

The handoff downloads the exact seven GitHub release assets, verifies their GitHub attestations, checks the `SHA256SUMS` inventory and bytes, and validates the native manifest's exact five-target metadata. It then renders a macOS-only formula from the verified Darwin checksums and keeps the tap README Skillset section aligned with the tap's `brew pr-pull` landing contract. The workflow opens or updates a draft `release/skillset` pull request in `outfitter-dev/homebrew-tap`; it never marks that pull request ready, never GitHub-merges it, and never publishes bottles. Tap-owned CI must pass strict audit plus install and test on Apple Silicon and Intel macOS. After those checks pass, a maintainer dispatches the tap `brew pr-pull` workflow from `main` with the draft pull request number and its exact tested head SHA. `brew pr-pull` owns both landing the formula and publishing its bottles.

Cross-repository mutation runs only in the protected GitHub `homebrew` environment. Configure `HOMEBREW_TAP_TOKEN` there as a fine-grained token limited to `outfitter-dev/homebrew-tap` with Contents and Pull requests read/write access. The environment's required reviewers own approval of token use; repository-wide or organization-wide token access is not required.

For recovery after a successful npm and GitHub release, manually dispatch `Publish Homebrew` with the current published stable tag. The workflow serializes every Skillset handoff through one concurrency group and reuses one tap branch, so a newer stable release updates the existing draft proposal instead of creating mergeable stale-version branches. A missing token, non-latest tag, asset mismatch, invalid manifest, failed attestation, unmanaged tap README section, or tap PR conflict stops without landing. Resolve the evidence or branch conflict, then rerun the protected workflow; do not hand-edit generated checksums, GitHub-merge the formula pull request, or bypass tap CI.

## Native Artifact Build

The repository owns a focused native build path separate from the ordinary `bun run check` gate. The accepted release set is five targets: Apple arm64 and baseline x64, Linux glibc arm64 and baseline x64, and Windows baseline x64. Linux musl arm64 and baseline x64 remain buildable reserved targets; they are not part of the required manifest or public package set.

Directory installation is separately verified on Alpine 3.24 under Bun 1.4.5 for arm64 and x64 by `.github/workflows/musl-directory-install.yml`. That workflow pins the Bun Alpine image, checks the repository's Bun version and host architecture, runs the atomic primitive suite and competing workspace transaction test, and compiles/runs the primitive smoke on the same musl host. It does not promote a musl distribution or prove full CLI channel conformance. Update the pinned image when updating `.bun-version`.

The 0.25.0 changelog's blanket musl/Alpine limitation was too broad: musl resolves the existing `libc.so.6` load to its already loaded libc, and target-host checks confirm directory installs succeed. The implementation still reports `unsupported` when its library cannot load, the Linux architecture has no known syscall number, or the kernel/filesystem returns `ENOSYS`, `EINVAL`, or `EOPNOTSUPP`. It never substitutes a check-then-rename sequence. See [musl's dynamic loader](https://git.musl-libc.org/cgit/musl/tree/ldso/dynlink.c?h=v1.2.5) for libc-name resolution.

```bash
bun run build:native -- --target darwin-arm64
bun run native:check -- --allow-partial
bun run native:smoke -- --target darwin-arm64

bun run build:native -- --required --reproducible
bun run native:check
bun run build:native-packages -- --required --pack-dir <path>
bun run native:global-smoke -- --target darwin-arm64
```

The required build compiles the singular `apps/skillset/src/cli.ts` entrypoint with the pinned Bun runtime. `--reproducible` compiles every selected target twice using the same canonical executable filename and rejects byte drift. The build emits one raw executable per target, deterministic one-file archives, `skillset-v<version>-manifest.json`, and `skillset-v<version>-SHA256SUMS` under `.skillset/cache/native/` by default.

Verification enforces the exact five-target set, archive names and payloads, executable modes, package mappings, product/Bun versions, CLI-contract digest, sizes, archive and manifest checksums, sort order, and complete checksum coverage. The target-host smoke checks version, root help, a structured read-only lookup, invalid-command exit behavior, and a sentinel proving those normal paths did not invoke a system `bun`.

`scripts/native-size-baseline.json` records raw executable and compressed release archive measurements for every required target and may retain measurements for buildable reserved targets. Skillset allows each measurement to grow by 10% or 2 MiB, whichever is larger, before verification fails. This is a regression check, not a distribution service limit. For a reviewed rebaseline, record reproducible measurements for every required target and compare the packed npm tarballs and GitHub Release assets separately against their distribution constraints. Homebrew uses the same GitHub Release archives on macOS.

Verification accepts the baseline while both its recorded Bun version and the building Bun fall inside `package.json#engines.bun`; a canary such as `1.4.1-canary.20` passes `>=1.4.0` because the release it previews does. Moving `.bun-version` within that range does not itself require remeasurement; the growth budget flags a runtime that changes embedded size. Changing `engines.bun` so the recorded version falls outside it fails verification and requires explicit remeasurement and review. `engines.bun` must have the form `>=X.Y.Z [<X.Y.Z]`: one plain release floor above `0.0.0`, optionally followed by one exclusive ceiling above it. `bun run check` rejects anything else, naming the first token outside that form, because Bun's semver matcher has no parse error and skips or widens tokens it cannot fully read. Recorded and running Bun versions must be whole `MAJOR.MINOR.PATCH[-prerelease][+build]` versions; a prerelease counts only when the release it previews is in range and it does not precede the floor, so `1.5.0-canary.1` falls outside `<1.5.0`.

The `Native` workflow builds the five required targets reproducibly on macOS, applying a deterministic ad hoc signature to Darwin executables so Bun's compiled output is runnable, then runs each executable on its matching standard GitHub-hosted macOS, Linux, or Windows architecture. The ad hoc signature carries no developer identity and does not replace the protected signing and notarization policy. The expensive matrix does not run on every pull-request push: maintainers dispatch it manually for exact-head review evidence, GitHub runs it monthly on `main` to detect hosted-runner drift, and the protected Release workflow calls the same reusable job before publication. Release resolves the signing policy before the reusable workflow starts and consumes that exact smoke-tested artifact for attestation, npm packaging, and the GitHub release. The native workflow does not apply a protected identity, attest, publish, create a release, or change the Homebrew tap.

`bun run build:native-packages -- --required` projects the verified raw executables into the five public platform package directories. Each package contains exactly one executable plus its package manifest, generated package README, and MIT license. The platform packages declare `os`, `cpu`, and Linux `libc` compatibility; the unscoped launcher's optional dependencies use exact product versions and never download during `postinstall`. Global npm installation remains compatible with npm's lifecycle-script disabling mode because the launcher and platform packages contain their complete payloads and declare no lifecycle scripts.

The global native smoke command packs all five local platform packages, rewrites only the disposable launcher fixture to use those tarballs, and runs a real offline global npm installation with lifecycle scripts disabled. It asserts npm installed only the host-compatible optional package, runs `skillset --version` and root help with Bun replaced by a sentinel, then uninstalls and reinstalls the command. The hosted Native matrix runs this proof on every initial target after the direct executable smoke.

### Check plugin lock compatibility

When qualifying v6 ownership, run the following from the release checkout. The install fetches the published 0.33.0 reader into a temporary directory. The test runs offline against that reader and the freshly built Bun CLI.

```bash
baseline=$(mktemp -d)
npm install --prefix "$baseline" --ignore-scripts --no-audit --no-fund --save-exact @skillset/cli@0.33.0
bun run build:npm
SKILLSET_V6_BASELINE_CLI="$baseline/node_modules/@skillset/cli/dist/cli.js" bun run test:focused -- scripts/__tests__/v6-lock-compatibility.test.ts
```

Require one passing test. It skips when the baseline path is unset. The candidate reads a Claude-only v5 lock, adds Cursor as a consumer of the same skill and writes v6. The old CLI must reject `check` and confirmed `build` without changing any generated bytes, both while the source requests sharing and after the source returns to Claude alone. Only after the candidate regenerates the lock should the old reader accept v5 again. See [rollback guidance](../troubleshooting.md#an-older-cli-rejects-a-shared-plugin-lock).

### Verify the published distribution matrix

After a stable npm/GitHub release and its Homebrew formula are published, run the manual **Distribution Conformance** workflow with the exact `v<version>` tag. This is deliberately a post-publication gate: pull requests and local builds cannot prove registry provenance, GitHub attestations, or a formula installed from the public tap.

The workflow checks out the release tag with read-only permissions, reconstructs the native package inputs from the verified archives, and rebuilds all eight npm tarballs with pinned npm. Registry verification requires the exact eight-package set, common dist-tag, matching tarball integrity, and provenance. It also verifies the exact seven GitHub assets and every attestation, then records native raw/archive sizes plus the `@skillset/cli` tarball size. Finally, it runs the same version, help, structured lookup, invalid-command, exit-code, and forbidden-runtime assertions across three channels on all five required hosts:

- the direct native archive with neither Bun nor Node available to the child command;
- `npm install --global skillset` with Node available and Bun replaced by a sentinel;
- `bunx @skillset/cli`, the Bun-global command, and a repository-local development dependency, plus an explicit no-Bun failure proof.

A separate Homebrew lane installs `outfitter-dev/tap/skillset`, runs the same native assertions, and executes strict audit and formula tests on Apple Silicon and Intel macOS. Musl remains a reserved negative-diagnostic target rather than Tier 1; it does not enter this required matrix until the native target contract promotes it.

`bun run test:distribution` is the local and immutable-tag diagnostic gate. It pins the five-target inventory, unsupported platform and libc diagnostics, and recoverable versus blocked partial-release states. The hosted workflow runs that gate before exercising the published bytes, then mutates only its disposable global installation to prove missing-package, version-mismatch, and corrupt-executable diagnostics from the published launcher. It also exhaustively checks every public route's help, structured-output declaration, and invalid-input exit behavior on each installed channel.

The workflow does not publish, tag, attest, sign, open or merge a pull request, or modify the tap. A failed partial-registry, missing-asset, checksum, provenance, attestation, version-parity, runtime, or formula check leaves the release incomplete and requires the owning recovery path. Preserve the uploaded `skillset-distribution-evidence-<version>` artifact and link its run in the release handoff.

## Release Intent Labels

Release labels express human intent, not trust. The policy script still verifies the branch, commit, generated Changesets PR shape, changed files, exact-SHA CI, changelog heading, version delta, and registry state before an automatic publish can run.

The release PR supports these mutually exclusive label families:

| Family | Labels | Behavior |
| --- | --- | --- |
| Publish | `publish:auto`, `publish:manual`, `publish:none`, `publish:block` | Chooses automatic publish, protected manual publish, intentional no-publish state, or hard block. Missing `publish:*` defaults to manual. |
| Channel | `channel:stable`, `channel:preview`, `channel:canary` | Declares the intended release channel. Automatic publishing currently requires `channel:stable`, which maps to npm `latest`. The [`next` channel](#next-prerelease-channel) does not use the version PR, so it takes no label. |
| Release | `release:patch`, `release:minor`, `release:major` | Declares release-size intent. When present, the policy compares it against the actual package version delta. |

Conflicting labels within a family, unknown labels under these prefixes, registry drift, or `publish:block` block the workflow with diagnostics. `publish:none` requires an audit reason in the release PR body or comments because it intentionally leaves package-version state unpublished. Any generated release PR that touches workflow files, release scripts, package publish metadata, lockfiles, source files, or other unexpected paths falls back to the manual environment rather than the automatic environment.

Source PRs may also use `stack:boundary`. That label is not a release-size intent and it does not replace a Changeset. It marks a source PR as complete enough to be considered for automatic package publication. The publish policy reads the source PRs between the previous package-version commit and the generated version commit; `publish:auto` requires every consumed Changeset source PR to carry `stack:boundary`. Missing boundary evidence falls back to manual approval. Unknown `stack:*` labels block the workflow because label drift should be corrected explicitly.

## Commands

```bash
bun run changeset
bun run changeset:check
bun run changeset:status
bun run build:native -- --target <suffix>
bun run build:native-packages -- --required --pack-dir <path>
bun run native:check -- --allow-partial
bun run native:global-smoke -- --target <suffix>
bun run native:smoke -- --target <suffix>
bun run publish:plan
bun run publish:label-release-pr
bun run publish:policy
bun run publish:check
bun run publish:registry-check
bun run publish:registry-check:published
bun run publish:release-check -- --native-out-dir <path> --stage-dir <path>
bun run release:assets -- stage --native-out-dir <path> --release-dir <path>
bun run release:signing-check
```

`bun run publish:label-release-pr` is a workflow helper that runs after `changesets/action` creates or updates the generated version PR. It labels missing intent families without overriding existing human intent.

`bun run changeset:check` is the branch-local package-release guard. Locally it diffs against the remote trunk; in PR CI it uses the pull request file list so stacked branches are checked against their own review diff.

`bun run publish:policy` is the release-workflow policy gate. It reads the current commit, the associated Changesets release PR, exact-SHA GitHub checks, source PR stack evidence, package/changelog state, and npm registry state, then emits GitHub Actions outputs for `auto`, `manual`, `none`, or `block`. It waits up to 30 minutes for the exact-SHA GitHub checks. If they are still pending at the deadline, a `publish:auto` release falls back to `manual`.

`bun run publish:check` is the local source preflight: it runs the full repo check, validates the exact eight-package manifest and Changesets fixed group, rebuilds the npm outputs, and verifies the ordinary package payloads without registry authentication. The release-only `publish:release-check` additionally consumes a verified native output, stages all eight tarballs with the pinned npm CLI, and compares any existing package versions against their immutable registry integrity and provenance.

Before marking a release PR ready, review provider and schema evidence when the range touches `packages/provider-evidence/src/**`, `packages/schema/src/**`, `docs/reference/schemas/**`, or `docs/reference/examples/**`:

1. Run `bun run schema:check` for schema contract or generated schema/example changes.
2. Run `bun run providers:check` and, when upstream drift is expected, `bun run providers:diff` for provider snapshot or migration changes. Apply an intentional refresh with `bun run providers:update`.
3. Inspect `packages/provider-evidence/src/{index.ts,schema-snapshots.ts,migrations.ts}` alongside the [provider evidence refresh procedure](features/feature-registry.md#provider-evidence-refresh), authored [provider reference](../reference/providers/README.md), and generated [support matrix](../reference/support-matrix.md) so the adopted snapshot, migration class, and user-facing diagnostics tell the same story.
4. Confirm each package-facing provider/schema change has a `.changeset/*.md` entry using the wording class above, and each local source-unit behavior change has a Skillset pending change entry where appropriate.
5. Keep generated `docs/reference/schemas/**` and `docs/reference/examples/**` diffs in the same branch as their `packages/schema/src/**` source change, then rerun `bun run changeset:check` and `bun run skillset:check:outputs`.

These commands mutate package state or contact the registry for publication, so they are workflow/recovery commands rather than normal local diagnostics:

```bash
bun run version:packages
bun run publish:packages
```

`bun run version:packages` consumes Changesets and rewrites package versions and changelogs. `bun run publish:packages -- --native-out-dir <path> --stage-dir <path>` publishes only the preflighted tarballs in canonical order. It is intended for GitHub Actions and refuses to publish from a local shell unless `SKILLSET_ALLOW_LOCAL_PUBLISH=1` is set for an explicit incident or recovery path.

## Trusted Publishing Setup

The workflow uses npm Trusted Publishing with `permissions.id-token: write`, SHA-pinned workflow actions, Node 24, pinned npm 11.12.1, explicit `npm publish --provenance`, and GitHub environments for publish paths. Bun remains the package build, test, and preflight runtime; npm owns the OIDC exchange. Configure the same publisher connection separately for each of these packages:

- `@skillset/native-darwin-arm64`
- `@skillset/native-darwin-x64`
- `@skillset/native-linux-arm64-glibc`
- `@skillset/native-linux-x64-glibc`
- `@skillset/native-win32-x64`
- `@skillset/env`
- `@skillset/cli`
- `skillset`

| Field                | Value                                         |
| -------------------- | --------------------------------------------- |
| Package              | One package from the eight-package list above |
| Publisher            | GitHub Actions                                |
| Organization or user | `outfitter-dev`                               |
| Repository           | `skillset`                                    |
| Workflow filename    | `release.yml`                                 |
| Environment          | Leave blank                                   |
| Allowed action       | `npm publish`                                 |

npm allows one trusted publisher connection per package, so do not create separate entries for `npm` and `npm-auto`. Leaving the npm Environment field blank binds each package to this repository and workflow without pinning one GitHub environment. The workflow still uses GitHub environments for routing: `npm` remains the protected manual and recovery path, while `npm-auto` and `npm-next` should not require manual reviewers because the release policy, the `next` plan, and exact-set preflight are the gates that make those paths reachable.

The repository intentionally does not commit an npm auth token in `.npmrc` and the release workflow does not pass `NPM_TOKEN`.

### One-time package identity bootstrap

npm requires a package to exist before its trusted publisher can be configured. Before the first native release, the five `@skillset/native-*` packages and `@skillset/cli` therefore need one tightly bounded interactive bootstrap at the current `0.22.2` source version. These are real, installable baseline artifacts; the bootstrap does not republish or replace the existing `skillset@0.22.1` registry package and never includes the unscoped launcher. The provenance-bearing global-native release remains the coordinated `0.23.0` set.

After the complete source stack is merged, use a clean `main` checkout synchronized exactly with `origin/main`. Install the pinned npm CLI, build and verify the five native targets, then stage the six bootstrap tarballs into a new empty directory:

```bash
npm install --location=global npm@11.12.1
bun install --frozen-lockfile
bun run build:native -- --required --reproducible
bun run native:check
bun run publish:bootstrap -- stage \
  --native-out-dir .skillset/cache/native \
  --stage-dir <new-empty-directory>
```

Inspect `npm-bootstrap-packages.json` and all six tarballs before authorizing the mutation. The stage excludes `skillset`, pins version `0.22.2`, records the exact clean source commit and SHA-512 integrity, and verifies every tarball's internal package identity and exact four-file payload. It refuses an occupied package identity unless it is an exact canonical-prefix recovery from the same staged bytes. Publication requires that recorded commit to remain the live `main` commit, so restage after any source change.

The mutating command is deliberately local and interactive. It discards ambient npm token/configuration variables, uses an isolated temporary npm configuration, forces a fresh npm web login against `registry.npmjs.org`, requires the authenticated account to report `auth-and-writes` 2FA, and removes the temporary login state afterward. npm owns the 2FA prompt for every publish. The command refuses a non-TTY session, a dirty worktree, any branch other than `main`, a head different from live `origin/main` or the staged commit, a changed tarball, a mismatched confirmation, a non-prefix registry state, or an already-registered identity with different bytes or tags:

```bash
bun run publish:bootstrap -- publish \
  --stage-dir <reviewed-directory> \
  --confirm-version 0.22.2
```

After all six exact packages are visible, configure `release.yml` as the trusted publisher for all seven packages using the table above. Do not merge the generated `0.23.0` version PR until every connection is saved, the protected GitHub release environments exist, and `SKILLSET_MACOS_SIGNING_POLICY=unsigned` is set explicitly. The ordinary coordinated publisher remains token-free; the bootstrap command is not a recovery path for later releases and stops working once the product manifests leave `0.22.2`.

## Release the legend

The **Legend Qualification** workflow publishes one archive, `@skillset/legend@0.1.0`, independently of the coordinated release. It moves `latest` from the `0.0.0-bootstrap.0` placeholder to `0.1.0` and leaves `bootstrap` where it is. The version and tag are constants in `scripts/legend-qualification.ts`, so a later legend release is a reviewed change to that file. The checked-in package manifest stays private and outside the Changesets release set. The workflow keeps its filename because the npm trusted publisher names it. Reviewing the workflow does not authorize configuring npm trust or publishing.

1. Confirm no coordinated release is eligible to publish on `main`. If one is eligible, wait for a quiet window rather than changing the coordinated workflow.
2. On protected `main`, dispatch with its full commit SHA and leave **publish** off. The read-only job compares the packed JSON and schema against public Git at that SHA and tests fresh Node 18 and Bun consumers. Review the archive and `review.json` together. Confirm the version is vacant and `latest` still names the placeholder.
3. With maintainer authorization, inspect existing npm trust for this package only. The trusted publisher is `outfitter-dev/skillset`, `legend-qualification.yml`, GitHub environment `npm`, direct publish only. Do not change the coordinated connections or use an npm token. Use a new connection within [npm’s validation window](https://docs.npmjs.com/trusted-publishers/).
4. After the maintainer approves the exact SHA, version, tag and archive integrity, use a fresh dispatch on the same SHA with **publish** on and paste the reviewed SHA-512 SRI into **approved_integrity**. If the SHA or rebuilt archive differs, stop for a new review. Use different people to dispatch and approve the protected `npm` job; the environment itself permits self-review.
5. Keep the review archive and receipt, protected run, signed public publication receipt, and exact-version Node/Bun consumer receipt distinct. The job checks public archive bytes and signed provenance, including the repository, workflow, and source SHA. The consumers install the exact public version and compare both JSON files with public Git at that SHA.

If the identity is missing, the version is occupied, a digest or tag drifts, or verification fails, stop. After an ambiguous npm error, the workflow checks public evidence for up to thirty minutes without another publish. If it cannot verify the exact result, inspect the public registry and ask the maintainer how to proceed. Do not rerun publication, choose a new version, retag, or unpublish. A legend release does not add the package to the coordinated release set or change the default Skillset install.

## No Package Release

Package-facing changes should include a `.changeset/*.md` file. Internal-only changes should omit a Changeset when they do not affect the published package contract; call that out in the PR body when the distinction is subtle so the release workflow's version-PR behavior is easy to audit. Skillset source-unit changes under the workspace change directory are separate from npm package changes and do not satisfy package release intent by themselves.
