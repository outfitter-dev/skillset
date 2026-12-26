---
description: Defines the canonical Skillset workspace tree, authored source families, generated-output boundary, and operational storage paths.
---

# Workspace Layout

A Skillset [workspace](../../glossary.md#workspace) keeps its root `skillset.yaml` manifest beside a flat `.skillset/` [source root](../../glossary.md#source-root). Native mode adds the authored root `AGENTS.md` as a source input. The [build](../../glossary.md#build) produces lock-owned [destinations](../../glossary.md#destination) and records their provenance as [generated output](../../glossary.md#generated-output). Configuration that setup creates, including the root manifest and optional CI workflow, belongs to the author.

## Authored workspace

```text
skillset.yaml
.skillset/
  RULES.md
  subagents/
    <agent-name>.md
  changes/
  hooks/
  plugins/
    <plugin-name>/
      skillset.yaml
      README.md
      subagents/
      commands/
      hooks/
      shared/
        partials/
      skills/
      _claude/
      _codex/
      _cursor/
  rules/
    <topic>.md
  shared/
    assets/
    references/
    scripts/
    templates/
    partials/
  skills/
    <skill-name>/
      SKILL.md
  tests.yaml
  tests/
  _claude/
  _codex/
  _cursor/
```

Only the families a repository uses need content. Setup may retain empty families with placeholders so their intended ownership remains visible.

The root `skillset.yaml` owns workspace configuration and root source metadata. Plugin directories derive their identity from `<plugin-name>` and carry their own `skillset.yaml`. Skill directories derive their identity from `<skill-name>` and use `SKILL.md` as their entry point. Do not reintroduce the retired `.skillset/config.yaml`, `.skillset/skillset.yaml`, `.skillset/src/`, or root `skillset/` layouts; current source loading rejects them.

Use the [project configuration guide](../../configuration/project-configuration.md) for the root manifest, the [frontmatter guide](../../configuration/frontmatter.md) for document metadata, and the generated [schemas and examples](../schemas/README.md) for exhaustive field shapes.

## Source families

| Source path | Purpose |
| --- | --- |
| `.skillset/skills/<skill>/` | Standalone skills and their skill-local support files. |
| `.skillset/RULES.md` | Default unscoped rule front page for generated root `AGENTS.md` and Claude's `.claude/CLAUDE.md`. |
| Root `AGENTS.md` in native mode | Authored front page when `workspace.nativeAgents` is true. Use it instead of `.skillset/RULES.md` and unscoped root rules. [Scoped rules](../features/rules.md) can still generate nested instructions. |
| `.skillset/rules/**/*.md` | Durable portable project rules; a rule's directory is the repository directory it governs. |
| `.skillset/subagents/*.md` | Portable project-agent definitions. |
| `.skillset/hooks/` | Adaptive project hook definitions. |
| `.skillset/plugins/<plugin>/` | Plugin-scoped source, including skills and native companion material. |
| `.skillset/shared/` | Workspace resources that a skill may declare and copy into its generated directory. |
| `.skillset/shared/partials/` | Workspace named partials used during Markdown preprocessing. |
| `.skillset/tests.yaml` and `.skillset/tests/*.yaml` | Workspace-owned behavioral test declarations. |
| `.skillset/changes/` | Committed change and [release state](../features/releases.md). |

Support files beside a `SKILL.md`, such as `references/`, `scripts/`, `assets/`, and `templates/`, already belong to that skill. A support file may be named `skillset.lock`; Skillset copies it as content and never reads it as one of its own locks. A file or directory name with a backslash is refused, because Windows reads it as a separator. Root `shared/` and plugin-local `shared/` are for material reused by multiple skills. Shared material is not copied merely because it exists: a skill declares the resources it needs. The [resources reference](../features/resources.md) owns declaration, copy, link-rewrite, and executable-mode behavior.

## Provider-native islands

Directories named `_claude`, `_codex`, and `_cursor` are explicit [target-native islands](../../glossary.md#target-native-island). At the workspace root, their contents mirror to that provider's project root. Inside a plugin, supported companion files mirror only into that plugin's generated bundle. Codex plugin `.rules` files are unsupported and fail instead of being copied; Codex command-policy files belong only to the workspace-level `_codex/rules/` island.

These directories preserve provider-shaped files when there is no adaptive representation. They do not make a provider active and they do not turn provider capabilities into portable support. Consult the [support matrix](../support-matrix.md) and owning feature page before choosing an island.

Codex command-policy files are one important distinction: `.skillset/_codex/rules/**/*.rules` can mirror to `.codex/rules/**/*.rules`, while portable rule prose under `.skillset/rules/` renders through discovered `AGENTS.md` files. See [Rules](rules.md).

## Generated destinations and provenance

An enabled [target](../../glossary.md#target) receives files in its native repository layout. Standalone skills normally render below `.claude/skills/`, `.agents/skills/`, or `.cursor/skills/`. Plugin-owned skills render once inside `plugins/<plugin>/skills/`. Project rules render to Claude and Cursor rule roots or Codex `AGENTS.md` files. Provider manifests and supported components share the same `plugins/<plugin>/` package. Custom package placement is not implemented. A plugin-owned skill appears in a repository skill root only through a separately owned project-use projection.

Nearby `skillset.lock` files record source paths, destination ownership, projection role, hashes, and render evidence. Current locks distinguish `standard`, `project-use`, and provider `bundle` roles. Each lock entry carries its own provenance hash and a header hash covers the configuration-derived fields, so branches that change different units edit different lock lines and merge as plain text ([ADR-0045](../../adrs/0045-generated-state-merges-as-plain-text.md)). Generated paths are reviewable and may be committed, but edit `.skillset/` when the intent is portable. Use `skillset explain <path>` to trace one source or destination and its role, and `skillset check --only outputs` to detect [drift](../../glossary.md#drift). Exact flags belong to the generated [CLI reference](../cli/README.md).

Build commands render files without installing, trusting, activating, symlinking, or mutating user-level provider configuration. [Build and activation are separate workflows](../../start/build-versus-activation.md).

`skillset move <from> <to>` moves one shipped skill between
`.skillset/skills/<leaf>` and
`.skillset/plugins/<plugin>/skills/<leaf>` inside this workspace. It preserves
the leaf identity, carries only a same-container `_drafts/<leaf>` sibling,
rewrites current source selectors, and appends identity history without
rewriting old change records. External checkouts, another workspace, arbitrary
directories, and leaf changes are refused before any write. The command is
plan-first; rerun the displayed operation with `--yes` to apply it atomically.

## Operational storage and lifetimes

Skillset keeps authored source, reproducible output, temporary operational
evidence, recovery material, and durable operation receipts in separate stores.
The logical `.skillset/cache/...` paths printed by workspace commands resolve to
the repository's XDG cache bucket; they are not physical repo directories.

| Surface | Physical owner and location | Lifetime and identity | Source-of-truth boundary |
| --- | --- | --- | --- |
| Authored source and configuration | Repository: `skillset.yaml` and `.skillset/` source families | Durable, repository-versioned paths | Canonical authored intent |
| Generated provider output and locks | Configured repository destinations and nearby `skillset.lock` files | Deterministic and disposable; rebuilt from current source | Reviewable projection, never competing source |
| Operational cache | `$XDG_CACHE_HOME/skillset/<repo-key>/...`, displayed as logical `.skillset/cache/...` | Repository-bucketed, rebuildable or rerunnable evidence | Cache only; commands may retain run-specific readers or `latest` views |
| Recovery snapshots | Repository-local ignored `.skillset/snapshots/<backup-id>/` | Retained for explicit restore under the snapshot contract | Recovery evidence, not cache or canonical source |
| Immutable operational reports | `$XDG_STATE_HOME/skillset/reports/<report-id>/` | User-global, create-only UUIDv4 identity; retained until a future explicit pruning contract | Durable operation receipt, not generated output or workspace cache |

Use [`skillset report show <id-or-path>`](../features/operational-reports.md)
to inspect a completed immutable report. Current applying adoption, direct import,
and external-fixture producers write typed global receipts, including supported
failure outcomes. Detailed fixture evidence and existing test/eval run data retain
their repository-bucketed cache lifecycle; CI Markdown stays at the caller's chosen
path. Legacy adoption/import/fixture files are not converted on read. A cache report
does not become a global receipt merely because both contain structured results;
the [producer table](../features/operational-reports.md#current-producer-boundary)
names the current readers.

| Kind | Environment variable | Default base | Skillset directory |
| --- | --- | --- | --- |
| Configuration | `XDG_CONFIG_HOME` | `~/.config` | `$XDG_CONFIG_HOME/skillset` |
| Cache | `XDG_CACHE_HOME` | `~/.cache` | `$XDG_CACHE_HOME/skillset` |
| State | `XDG_STATE_HOME` | `~/.local/state` | `$XDG_STATE_HOME/skillset` |
| Data | `XDG_DATA_HOME` | `~/.local/share` | `$XDG_DATA_HOME/skillset` |

Unset, empty, or relative XDG values fall back to the listed home-relative bases. Per-repository cache buckets use `workspace.cacheKey` when explicitly configured; otherwise Skillset derives a machine-local key from the checkout. Most repositories should keep the automatic key.

Logical `.skillset/cache/<suffix>` paths map to `$XDG_CACHE_HOME/skillset/<repo-key>/<suffix>`. An explicit `workspace.cacheKey` supplies a lowercase `<repo-key>` of at most 160 characters; otherwise Skillset derives `<basename>--local-<sha12>` from the checkout. The managed known-workspaces index is machine-local configuration used to resolve local repository identities. It is disposable convenience state, not committed source or portable verification evidence.

Current public commands remain repository-local unless an existing command receives an explicit root; the prospective workspace in the [global/XDG draft ADR](../../adrs/drafts/20260604-global-xdg-managed-installs-and-sync.md) is not an implemented fallback.
