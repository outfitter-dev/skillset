---
description: Diagnoses source errors, generated-output drift, adoption refusals, recovery conflicts, and runtime activation confusion.
---

# Troubleshooting

Start with the symptom you can observe. Preserve the failing output, preview any repair, and keep [canonical source](glossary.md#canonical-source) separate from [generated output](glossary.md#generated-output).

## The `skillset` command is unavailable

Install the global native package and confirm the command is on `PATH`:

```bash
npm install --global skillset
skillset --help
```

If you chose Homebrew, a direct GitHub asset, the Bun distribution, or a repository dependency, use the matching recovery steps in [Install Skillset](start/installation.md). If the repository builds Skillset from source, use its documented repository-local command instead. Do not solve a missing binary by copying generated output from another checkout.

## Initialization found provider files but imported nothing

This is expected when `init` only surveyed the repository. Before confirming a plain scaffold, review the candidate ids and rerun the survey as `init --adopt <id|all> --yes`; setup and adoption then happen together. A plain `init --yes` writes the scaffold without adopting reported candidates, and a later survey deliberately stops offering root instruction files once the repository is initialized. If the scaffold already exists, preserve the original guidance while you author its canonical equivalent under `.skillset/rules/` using the [Rules reference](reference/features/rules.md), then build and review the generated result before removing the original.

See [Import Existing Work](guides/importing.md) for the difference between whole-repository adoption and direct import.

## The First Build Finds Existing Root Guidance

An unmanaged root `AGENTS.md` becomes authored guidance automatically. A successful live build records `workspace.nativeAgents: true` in `skillset.yaml` and preserves the file byte for byte. If `.skillset/RULES.md` or unscoped `.skillset/rules/*.md` also exists, consolidate the root prose in `AGENTS.md` before building; scoped rules remain separate. A root `AGENTS.md` already claimed by a lock stays generated, so hand edits there still require recovery review.

If a generated marker remains but the matching lock ownership is missing, restore the original lock and rule source, or review and move the orphaned file aside before retrying. The marker alone does not authorize overwriting it. Adoption does not import root `CLAUDE.md` or `.claude/CLAUDE.md` as rules. `init` lists them as guided root guidance skips and the adoption receipt names them; review them with an agent and either reconcile their prose into `AGENTS.md` or synthesize `.skillset/RULES.md` through the [guided root guidance workflow](guides/importing.md) before replacing the originals.

Other unmanaged output collisions still block the build. Inspect each named path and preserve its content before choosing recovery; preview warnings do not promise that ordinary build will back up or overwrite it. `status` identifies blocked output instead of recommending `build --yes` as a cure. See [native root guidance](reference/source/rules.md#native-root-guidance) and [Output Safety](reference/features/output-safety.md).

## Import refused a source path

The path may be ambiguous, unsupported, unsafe, or already owned by existing source. Inspect the reported kind and [destination](glossary.md#destination); add an explicit `--kind` only when you know the directory shape. There is no overwrite mode for existing canonical source.

Use the generated [`import` reference](reference/cli/import.md) for accepted syntax and the [support matrix](reference/support-matrix.md) for current feature support.

## Check reports invalid source or configuration

Fix the first source-positioned diagnostic before trying to [build](glossary.md#build). Common causes include malformed frontmatter, unknown fields, invalid references, unsafe paths, and a [target](glossary.md#target) that cannot represent the source intent.

Use `skillset explain <source-path>` for local provenance. Consult the generated [schemas](reference/schemas/README.md) and the relevant [feature page](reference/features/README.md) instead of weakening validation blindly.

## Check reports generated-output drift

The authored source and expected [projection](glossary.md#projection) have [drift](glossary.md#drift) from the managed files. Preview before writing:

```bash
skillset diff
skillset build
```

If the plan is correct, run `skillset build --yes`, then `skillset check --only outputs`. See [Output Safety](reference/features/output-safety.md) when the plan includes a collision, removal, or backup.

If the check prints `next: skillset check --write`, generated output is the only blocking condition and can be rebuilt from current source. `skillset check --write` performs that ordinary rebuild; prefer the preview above when you have not reviewed the drift yet.

## A generated file is missing or was edited by hand

Use repair when generated output on disk no longer matches what the lock recorded, for example after a deleted file or a stray edit:

```bash
skillset build --repair
skillset build --repair --yes
```

Repair compares each managed output with its recorded hash and a fresh render. If the preview reports a hand edit it would preserve, a `diverged` verdict, or a `lock-untrusted` verdict, `--yes` writes nothing in the selection. Even missing files are left unrestored.

Name a path to narrow the repair selection (`skillset build --repair <path>`). When the build still renders a lock, a named path selects every file in its lock item, not just the named file. Narrowing won't exclude a blocker in that item. Locks the build no longer renders don't expand the selection. Review the repair verdicts for that selection before applying it with `--yes`.

Add `--discard-edits` only when the hand edits should be thrown away; use `skillset reconcile` instead when an edit should become source. If both the generated file and its source changed since the last build, repair refuses even with `--discard-edits`; settle the source change first, then repair again. See the [`build` reference](reference/cli/build.md) and [Output Safety](reference/features/output-safety.md).

Repair writes all selected paths or none. A preserved hand edit, a diverged file, or an untrusted lock blocks every write in that selection, including restoration of a missing file. A named path selects every file in the same lock item, so narrowing only helps when the safe files belong to independent lock items. Review the narrower preview before applying it, or resolve the blocking condition first.

## A formatter rewrote generated output

Repository formatters such as oxfmt, Prettier, and Biome rewrap Markdown and re-indent JSON. Run over generated output, they make every touched file differ from its [lock](glossary.md#lock), and `skillset check` reports drift. Run over `.skillset/`, they change canonical source, so the next build ships the reformatted bytes as the skill's real content.

`skillset init` detects root-level oxfmt, Prettier and Biome configuration files and shows copyable ignore suggestions in its plan, including adoption and interactive previews. JSON output exposes them as `report.formatterSuggestions`. It never edits formatter configuration, including with `--yes`. Merge the suggested entries with your existing configuration; do not replace positive Biome includes with the sample wildcard.

Suggestions use effective targets, configured project roots, source-native islands and current validated lock entries. Directory patterns cover potential output roots and can include authored neighbors. The plan calls out incomplete coverage after adoption and paths that require manual glob escaping. Nested formatter configs are not inspected.

Keep formatters off both trees. List the generated roots your workspace actually writes: each `skillset.lock` sits in one, and `git ls-files --cached --others --exclude-standard '*skillset.lock'` lists them, including locks from a build you have not committed yet. The root lock also covers single files such as `AGENTS.md`; `skillset explain <path>` confirms whether one path is managed. A workspace that builds every provider target usually needs at least these patterns; add marketplace catalogs (`.claude-plugin/`, `.cursor-plugin/`, `.agents/plugins/`) if your workspace generates them. Files mirrored from provider source under `.skillset/_claude/`, `.skillset/_codex/`, or `.skillset/_cursor/` land at the same relative path under the target's configured `projectRoot`, defaulting to `.claude/`, `.codex/`, or `.cursor/`. Derive formatter exclusions from those configured roots and the lock-owned output paths, including custom roots, rather than copying the defaults unchanged. Exclude the mirrored paths too.

Prettier (`.prettierignore`):

```gitignore
.skillset/
**/skillset.lock
.agents/skills/
.claude/skills/
.claude/agents/
.claude/rules/
.claude/CLAUDE.md
CLAUDE.md
.codex/agents/
.cursor/skills/
.cursor/rules/
.cursor/agents/
plugins/
AGENTS.md
**/AGENTS.md
```

oxfmt (`.oxfmtrc.json`), with the same list as globs:

```json
{
  "ignorePatterns": [
    ".skillset/**",
    "**/skillset.lock",
    ".agents/skills/**",
    ".claude/skills/**",
    ".claude/agents/**",
    ".claude/rules/**",
    ".claude/CLAUDE.md",
    "CLAUDE.md",
    ".codex/agents/**",
    ".cursor/skills/**",
    ".cursor/rules/**",
    ".cursor/agents/**",
    "plugins/**",
    "**/AGENTS.md"
  ]
}
```

Biome 2 (`biome.json`), as negated `files.includes` entries:

```json
{
  "files": {
    "includes": [
      "**",
      "!.skillset/**",
      "!**/skillset.lock",
      "!.agents/skills/**",
      "!.claude/skills/**",
      "!.claude/agents/**",
      "!.claude/rules/**",
      "!.claude/CLAUDE.md",
      "!CLAUDE.md",
      "!.codex/agents/**",
      "!.cursor/skills/**",
      "!.cursor/rules/**",
      "!.cursor/agents/**",
      "!plugins/**",
      "!**/AGENTS.md"
    ]
  }
}
```

If a formatter already ran over generated output, `skillset check` lists files it can identify as layout-only separately from semantic edits and provider-format updates. Changes to Markdown list or indented blocks keep the ordinary edit warning because whitespace can change what those blocks mean. The check still fails until the drift is repaired. Rebuild the generated output from source:

```bash
skillset build
skillset build --yes
```

The confirmed build restores the expected bytes and backs up each formatted copy under `.skillset/snapshots/`, so `skillset restore --list` can still recover one. Then run `skillset check`. If the formatter also touched `.skillset/`, review and revert that source change first, or the rebuild will reproduce it.

## A rebase or merge conflicts in generated output

Branches that change different source units merge without conflicts, because each line of a `skillset.lock` belongs to one unit. A generated-output conflict means both sides changed the same unit, the same configuration, or two units that sort into the same place in one lock. It carries no information of its own, so the usual answer is to regenerate from the merged source. Resolve authored source conflicts first, then preview and confirm:

```bash
skillset resolve
skillset resolve --yes
```

`resolve` regenerates the whole projection from the merged source and stages every generated path that repair writes or removes: the conflicted generated paths, and any other output the merged source creates, changes, or deletes. While Git still reports authored files as unmerged, it names them for you to fix by hand and does not render. It does not scan file contents for conflict markers, so never stage an authored file that still contains them. It works inside a linked Git worktree. A conflicted `skillset.lock` from a nested workspace is listed with the authored files: run `skillset resolve --root <that workspace> --yes` for it.

If either side of a conflicted generated file no longer matches its own lock, someone edited it after it was generated. `resolve` then blocks without regenerating or staging anything, because regenerating would silently discard that edit. `resolve` names those paths. Carry any edit worth keeping into canonical source, settle those files by hand, and then run `resolve` again for the rest. See the [`resolve` reference](reference/cli/resolve.md).

## A lock is reported as rebuild-only

Locks older than schema v4 cannot prove ownership or authorize cleanup, so Skillset stops instead of rewriting them. Preserve canonical source and user edits, back up only owner-reviewed generated paths, and rebuild with the current release. Follow [Rebuild Generated State](guides/generated-state-rebuild.md) step by step. If the document hash of a schema v4 lock verifies, `skillset check` reports drift. Preview `skillset build` and review the plan. The confirmed build writes v5 by default or v6 for a plugin lock that needs shared provider ownership.

## An older CLI rejects a shared plugin lock

Compare `skillset --version` locally and in CI. Skillset 0.33.0 reports `shared consumers require a standards baseline` when it tries to render a skill shared by several providers without an Agent Plugins baseline. Even after you remove sharing from source, it reports `unsupported schemaVersion 6` if `plugins/skillset.lock` still records that ownership. Pin the same v6-capable release (0.34.0 or later) in developer tools, CI and automation before enabling [shared provider ownership](reference/features/plugins.md#provenance).

To roll back, use the newer CLI first. Restore an Agent Plugins baseline or select a single provider for each affected skill in source. Preview `skillset build`, review the changes, then run `skillset build --yes` and `skillset check`. Confirm that the resulting plugin lock says `"schemaVersion": 5` before switching back. Never edit the version or hashes by hand.

Run `skillset check` again with the older CLI. Even on v5, different versions can report stale output because the recorded Cursor evidence changed. Inspect `skillset diff` and the lock changes before accepting a rebuild with the version you intend to keep.

## Build shows output I did not expect

Do not confirm it yet. Run `skillset diff`, `skillset status`, and `skillset explain <path>`. Check the enabled targets, source defaults, and current support before changing configuration.

[How Rendering Works](start/how-rendering-works.md) explains why one source intent can produce different [provider-native](glossary.md#provider-native) destinations.

## A generated file was edited

Ordinary build treats source as authority and may back up the target-side edit. If the edit was intentional, preview `skillset reconcile <path> --use output`; it prints the source patch for a skill or rule body edit, so confirm only when that patch is correct. Use `--use source` when the generated edit should be discarded.

Reconciliation is deliberately bounded and may refuse unsafe reverse mappings. When it refuses an edited frontmatter field, edit the authored field it names, such as `paths:` for a Cursor `globs` edit. See [Reconcile Generated Edits](reference/features/reconcile.md).

## Skillset reports a provider-format update

Provider format drift is not an ordinary source edit. Use `skillset update` to preview the adopted format migration, inspect its evidence, and confirm with `--yes` only when the plan is safe. Do not use reconciliation to hide a provider-owned contract change.

## One target cannot represent this source

Inspect the feature and target in the [support matrix](reference/support-matrix.md). Narrow the source to compatible targets, use an explicit [target-native island](glossary.md#target-native-island), or record the [workspace's](glossary.md#workspace) visible unsupported-destination policy when degradation is truly acceptable. Do not pretend unlike provider behavior is portable.

## Build replaced or removed a file I need

List integrity-checked backups:

```bash
skillset restore --list
```

Preview `skillset restore <backup-id>` before confirming it with `--yes`. Restore refuses unsafe recovery when the destination changed again. See [Output Safety](reference/features/output-safety.md) for ownership and recovery rules.

## `skillset dev` keeps running or does not write

`dev` is a foreground watch process and is preview-only by default. Stop it with the normal terminal interrupt. Use `dev --write` only when continuous managed writes are intended.

The watcher observes workspace configuration and source—not generated output, caches, locks, or backups. Edit `.skillset/` to trigger the normal loop. See [Dev Watch](reference/features/dev-watch.md).

## Generated files exist but the provider cannot see them

A successful build proves repository output, not runtime [activation](glossary.md#activation). Build commands render files without installing, trusting, activating, symlinking, or mutating user-level provider configuration. See [Build Versus Activation](start/build-versus-activation.md), then use the provider's own review and enablement workflow.

## CI and local checks disagree

Run the same aggregate locally with `skillset check --ci` and inspect its Git baseline, report, runtime version, and generated diff. Regenerate only after reviewing the plan; do not start with `--fix` when the cause is unknown.

The [CI feature reference](reference/features/ci.md) owns the current check and workflow contract.

## Marketplace check or update refuses an entry

Start with `skillset marketplace check <name> --json`. Resolve the first reported repository, revision, target, generated-output, or lock-provenance failure before previewing an update. A check may contact an external Git remote and refresh Skillset's owned XDG cache, but it does not repair repository output.

Use the [marketplace guide](guides/marketplaces.md) for the workflow and the [marketplace feature reference](reference/features/marketplaces.md) for readiness and refusal states.

## A test, eval, or runtime probe fails

Separate deterministic projection failures from provider infrastructure or ungraded trial results. Preserve the retained run ID and report, then inspect `skillset test status`, `skillset test tail`, `skillset eval status`, or `skillset eval tail` for the surface that failed. Missing binaries, authentication, timeout, cancellation, and malformed provider output cannot establish runtime proof.

See [Tests and Evals](reference/features/tests-and-evals.md) for the execution contracts and [Runtime Activation Readiness](reference/features/runtime-activation-readiness.md) for observational evidence and claim ceilings.

## Version audit reports a mismatch

Identify whether the reported locus is missing, malformed, or stale before changing a version. Source and release history remain authoritative; do not edit a generated manifest merely to satisfy the audit. Re-run the release audit and normal check after repairing the owning source or confirmed release projection.

See [Version Audit](reference/features/version-audit.md), [Releases and Changelogs](reference/features/releases.md), and [Publishing](guides/publishing.md).
