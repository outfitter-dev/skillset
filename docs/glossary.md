---
description: Defines the core terms used by Skillset's source, build, provider, and activation workflows.
---

# Glossary

## Adapter

The compiler code that renders source for one [provider](#provider) and owns that provider's [destinations](#destination). An adapter is implementation. Configuration names [targets](#target), never adapters. A [runtime adapter](development/features/runtime-adapters.md) is a separate, planned record of how an agent runtime consumes output; it renders nothing.

## Adaptive source

Repository-owned Skillset source that expresses a shared authoring intent and can be transformed into one or more faithful provider-native destinations. Adaptive does not mean every provider supports every feature.

## Activation

A provider or user action that makes generated material discoverable, trusted, enabled, or connected at runtime. Activation is outside ordinary Skillset build operations.

## Agent standard

A provider-neutral format that Skillset renders inherently when the workspace has applicable source: Agent Instructions (`AGENTS.md`), Agent Skills (`.agents/skills/`), and Agent Plugins (`plugins/<plugin>/`). Standards are not [targets](#target) and have no selector in configuration; `compile.targets` chooses providers only. Each standard is adopted through a [standard profile](#standard-profile).

## Baseline

The portable output an [Agent standard](#agent-standard) produces from source, such as a `.agents/skills/<skill>/SKILL.md`. A provider that can read the same file adds a [delta](#delta) instead of writing its own copy. `skillset diff` and `skillset explain` label this as, for example, `agent-skills baseline`.

## Build

The deterministic derivation and rendering of validated Skillset source into repo-local provider-native files. Builds preview by default and write only with explicit authority.

## Canonical source

The one authored location that owns a fact or source unit. Generated projections and explanatory summaries refer back to that owner instead of becoming competing truth.

## Cascade

The scoped inheritance of workspace and plugin defaults into a source unit, with narrower explicit configuration taking precedence. Cascade does not mean arbitrary filesystem inheritance.

## Catalog

A [provider's](#provider) index of plugins, declared by a marketplace and written as that provider's marketplace index file. See [marketplaces](reference/features/marketplaces.md).

## Consumer

A logical projection that a generated file represents: a standard [baseline](#baseline) or a provider [delta](#delta). One physical file has one [owner](#owner) and can have several consumers; for example, `.agents/skills/` serves both the Agent Skills baseline and the Codex delta. The [lock](#lock) records every consumer. A consumer is provenance, not proof that a provider has discovered or [activated](#activation) the file.

## Delta

The provider-specific part a [target](#target) contributes on top of a compatible [baseline](#baseline), instead of writing a separate file. `skillset diff` shows a shared file as, for example, `[agent-skills baseline + codex delta]`.

## Destination

One concrete output location and format owned by a [target's](#target) [adapter](#adapter), such as a Claude skill directory, a Codex `AGENTS.md`, or a Cursor rule file.

## Drift

A difference between current canonical source and its expected generated output, or between a generated contract and its checked-in documentation projection.

## Generated output

Provider-native files derived from Skillset source. Generated output may be committed and reviewed, but it is disposable and is not the authored source of truth.

## Host

A role a [provider](#provider) plays: an application surrounding an agent process, such as a terminal, editor, multiplexer, or agent workspace. A host is a provider like any other, with its own identifier and capabilities. Inherited environment markers can identify a host and provide location fields like pane or workspace. Confirm the location independently when liveness matters. The machine a command runs on and a network host keep their ordinary meanings.

## Layer

A [provider](#provider) taking part in a running session. A session stacks layers: the agent layer, such as Claude Code or Codex, and the [hosts](#host) and machine around it. Skillset does not model layers in source or configuration yet. In phrases such as "configuration layer" or "the deciding layer" the word keeps its ordinary meaning.

## Legend

The `@skillset/legend` package: recorded facts about [providers](#provider), shipped as versioned JSON with a JSON Schema and no compiler code. Today it holds the v1 hook data, which records each provider's hook events, described in the [legend reference](reference/legend/README.md). The name comes from a map's legend, the key that says what each symbol means. Each part of the legend is named for its category in the plural: the hooks legend today, and a skills legend or plugins legend if those are added.

## Loadout

A reusable collection of agent-facing skills, rules, agents, hooks, plugins, and related resources prepared for one or more providers.

## Lock

A generated `skillset.lock` file beside managed output. It records source paths, generated paths, hashes, [owners](#owner), [consumers](#consumer), and projection roles, so checks can tell managed output from unrelated files. Locks are [generated output](#generated-output); never edit them by hand.

## Owner

The single standard or provider recorded as responsible for writing one physical file in a standard or provider projection. Bundle entries in a lock, such as preserved target-native islands, carry no owner or consumers. When a standard and a provider share a file, the standard owns it and the provider is a [consumer](#consumer). `skillset explain` prints this as, for example, `owner: agent-skills baseline`.

## Output baseline

The recorded hashes and provenance for the last confirmed [generated output](#generated-output). Skillset compares current source and files with this baseline to distinguish clean output, source changes, and edited generated files.

## Output state

The observed relationship among current source, expected rendered bytes, files on disk, and the [output baseline](#output-baseline). The CLI reports `no-output-baseline` before the first build, `current` when the files match, `source-ahead` when the source changes, `output-diverged` when managed output changes or disappears, and `blocked` when a diagnostic prevents the operation.

## Project agent

A repository-scoped subagent authored under `.skillset/subagents/` and rendered to each provider's agent location, such as `.claude/agents/`. Project agents are source; provider settings for them, such as a default model, live under `defaults.<provider>.agents`.

## Projection

A deterministic set of generated artifacts derived from canonical source or a typed contract. A projection is checked for freshness but is not edited as source truth.

## Provider

Anything that supplies capabilities to an agent session and is known by a stable identifier. Agent products such as Claude Code, Codex, and Cursor are providers, and so are [hosts](#host) such as a terminal or multiplexer. Display names, commands, and settings paths can change while the identifier stays. Skillset renders output only for the providers a workspace enables as [targets](#target).

## Provider-native

Data or files shaped for a provider's own supported interface rather than forced into a lowest-common-denominator format.

## Registry

An in-code lookup table inside the compiler, such as the feature registry, the schema registry, or the target registry. In Skillset's own vocabulary the word names only those tables; the npm registry keeps its usual meaning. Recorded facts about [providers](#provider) are provider facts, not a registry. Those facts ship in the [legend](#legend).

## Reconcile

The explicit workflow for resolving a managed source/output conflict by choosing source or generated output as authority. Reconciliation previews the consequence before writing and retains recovery evidence for confirmed replacement.

## Recovery snapshot

A repo-local, Git-backed snapshot of files preserved before a confirmed operation replaces managed output. Use the snapshot to inspect or restore the original files.

## Render

To transform validated source intent into one target's provider-native destination shape without installing or activating the result.

## Render result

A structured record of what one renderer emitted, skipped, degraded, or could not support, including the evidence needed for diagnostics and provenance.

## Release state

The committed record of the version and changelog projection selected for a release scope. Generated release artifacts use this version. If there is no release scope, they use the version from source metadata.

## Report

An immutable operational evidence bundle recorded by a Skillset workflow and inspected with `skillset report`. Reports preserve what a command observed or decided without becoming canonical source or generated output.

## Rule

Authored agent guidance. By default, `.skillset/RULES.md` supplies the front page for Claude and the first section of generated root `AGENTS.md`. In native mode, the authored root `AGENTS.md` is the front page and stays under the author's control. Put unscoped guidance there. Directory-scoped rules under `.skillset/rules/` can still generate nested `AGENTS.md` files, Claude rules and Cursor rules. See the [Rules reference](reference/features/rules.md).

## Source root

The directory containing authored Skillset units. In the canonical workspace layout it is `.skillset/`, configured by the root `skillset.yaml`.

## Source unit

One addressable authored item—such as a skill, rule, agent, hook, plugin, or resource—that Skillset can validate, track, and project.

## Standard profile

The pinned, validated version of an [Agent standard](#agent-standard) that Skillset has adopted, with its conformance evidence. An applicable adopted profile is what makes a standard render inherently.

## Target

A [provider](#provider) that a workspace builds for, selected in `compile.targets`. Each target's [adapter](#adapter) renders its output. Skillset's canonical targets are Claude, Codex, and Cursor; current per-feature status lives in the [support matrix](reference/support-matrix.md).

## Target-native island

Explicit provider-specific source preserved when a concept cannot or should not be represented as adaptive source.

## Workspace

A repository configured by `skillset.yaml`, including its source root, selected targets, destination configuration, and generated provenance.
