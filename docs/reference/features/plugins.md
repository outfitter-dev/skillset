---
description: Plugins define source containers, manifest authority, component ownership, and provider bundle boundaries.
---

# Plugins

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `plugin-assets` | `implemented` | `not_applicable` | `pass_through` | `planned` |
| `plugin-commands` | `implemented` | `pass_through` | `not_applicable` | `pass_through` |
| `plugin-lsp-servers` | `implemented` | `pass_through` | `not_applicable` | `planned` |
| `plugin-manifests` | `implemented` | `native` | `native` | `native` |
| `plugin-monitors` | `implemented` | `pass_through` | `not_applicable` | `planned` |
| `plugin-output-styles` | `implemented` | `pass_through` | `not_applicable` | `planned` |
| `plugin-readme` | `implemented` | `pass_through` | `pass_through` | `pass_through` |
| `plugin-rules` | `implemented` | `not_applicable` | `not_applicable` | `pass_through` |
| `plugin-scripts` | `implemented` | `pass_through` | `pass_through` | `pass_through` |
| `plugin-skills` | `implemented` | `native` | `native` | `native` |
| `plugin-src` | `implemented` | `pass_through` | `pass_through` | `pass_through` |
| `plugin-themes` | `implemented` | `pass_through` | `not_applicable` | `planned` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](README.md#support-vocabulary)

A plugin is a source container that preserves one product identity while generating one package shared by every enabled [target](../../glossary.md#target). Source lives at `.skillset/plugins/<plugin>/` with a plugin-local `skillset.yaml`; output lives at `plugins/<plugin>/`.

Create an empty container with `skillset new plugin <name> --yes`. The command previews by default, validates the same plugin identity the resolver will load, and creates `skillset.yaml`, `README.md`, and an empty `skills/` placeholder. Add the first skill with `skillset new skill <name> --in <plugin> --yes`; plugin containers cannot nest.

When Agent Plugins 1.0 is adopted, its portable manifest, skill tree, and neutral support files form the package baseline. Enabled providers add their manifest and supported components beside that baseline instead of creating provider subpackages.

The profile requires preservation of authored `README.md`, `assets/`, `scripts/`, and `src/` companions as neutral package support data. These paths are optional source content, not required components of every plugin. Adapter conformance checks their rendered bytes and standard-profile attribution; it does not establish client discovery or execution. The pinned adoption receipt separately validates manifests and read-only package listing on its recorded fixture, which does not contain these companions.

Root `plugins.internal_use` selects and reports project-local plugin content,
defaulting to none. Selected live skills render as separately owned project-use
copies in enabled provider skill roots; plugin-level components do not
accompany those copies. Root `plugins.output` is parsed into a deterministic package
path plan; current builds accept only the default `plugins/[name]` placement.
Custom paths, root placement, `name`, and `combine` remain explicit unsupported
results until their package-placement features land rather than being silently
ignored.

## Source Contract

The directory name is the plugin identity. `skillset.name`, when present, must agree with it; `skillset.id` is invalid.

```yaml
skillset:
  name: review-tools
  description: Review automation and guidance.
  author:
    name: Example Team
  listing:
    display_name: Review Tools
    summary: Review changes with shared automation.
    category: Developer Tools
    keywords: [review, automation]
```

Core identity and provenance fields live directly under `skillset`. Discovery and presentation fields live under `skillset.listing` with snake_case keys. The generated [plugin configuration schema](../schemas/README.md) owns the accepted fields; [project configuration](../../configuration/project-configuration.md) and [target overrides](../../configuration/target-overrides.md) own root selection and provider defaults.

Legacy `skillset.presentation` remains a compatibility input with a migration warning. Its recognized aliases must have string or string-array values, including aliases shadowed by canonical listing or earlier aliases. Empty strings and arrays retain their compatibility behavior; unknown extension keys remain accepted without acquiring a rendering meaning. Prefer `skillset.listing` for new source.

`skillset.author` accepts a name string as shorthand or an object with required `name` and optional `email` and `url`. Canonical source may retain additional author fields, but provider renderers emit only fields their native destination supports. A field that cannot be represented is named in the structured rendering result instead of being copied into generic destination metadata.

Listing fields follow the same rule across the whole package. Skillset checks each authored `skillset.listing` field (and its legacy `presentation` or top-level alias) against the manifests the enabled targets render. When no enabled target carries the authored value, either because no target has a destination for it or because a provider override replaced it, each target reports a `lossy` result with the code `render/<target>-listing-field-omitted`, naming the field and its source path. Under the default `compile.unsupportedDestination: error` policy that blocks the build; enable a target that carries the field, remove it from source, or set the policy to `warn` to accept the loss. A field one enabled target carries, such as `screenshots` through the Codex interface, is not reported for the others, and the Agent Plugins root manifest counts as a carrier for the fields it renders (`description`, `keywords` and `homepage`). So does the plugin's entry in the generated Claude marketplace, after its `claude.marketplace` overrides, for `summary` or `description`, `keywords` and `category`. With no provider target enabled, the loss is reported on the Agent Plugins result as `render/agent-plugins-listing-field-omitted`. Values are compared after trimming surrounding whitespace, as the renderers read them.

Portable [skills](skills.md) and their [resources](resources.md) remain inside the plugin boundary. Other component paths have their own owners: [agents](agents.md), [rules](rules.md), [hooks](hooks.md), [MCP](mcp-servers.md), [executables](executables.md), and [provider source](target-native-islands.md). The generated matrix above is authoritative for provider availability.

## Provider Output

Each enabled [target](../../glossary.md#target) contributes to one package:

```text
plugins/review-tools/plugin.json
plugins/review-tools/.claude-plugin/plugin.json
plugins/review-tools/.cursor-plugin/plugin.json
plugins/review-tools/skills/<effective-name>/SKILL.md
plugins/review-tools/assets/**
```

Authored skill grouping directories organize source only. Generated package skills are immediate children named by their effective skill names. Skillset compares provider renderings before writing: provider-only frontmatter keys can coexist, while conflicting values or body bytes fail with a provider-specific diagnostic. A provider delta cannot introduce `allowed-tools` when the shared Agent Skills baseline has no such policy. An explicitly authored baseline policy remains shared; different provider values still conflict. Invocation policy must also agree for every enabled provider that recognizes `disable-model-invocation` ([Claude](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill), [Cursor](https://cursor.com/docs/skills#disabling-automatic-invocation)): absence and explicit `false` share the automatic-invocation default, so neither can be unioned with another provider’s `true` restriction. Two sources that flatten to the same effective name also fail and name both sources.

The Agent Plugins baseline owns the portable root manifest, shared skill tree, portable `mcp.json`, and recognized neutral support files. Claude and Cursor manifests remain in their documented metadata directories. Package presentation assets are copied once to root `assets/`; skill-local assets and declared `shared:` or `plugin:` resources remain inside their skill directory. The pinned Cursor evidence documents a relative logo but does not establish arbitrary package assets as a native component, so the generated support matrix keeps Cursor asset support planned.

When the Agent Plugins baseline is unavailable, only enabled providers with registry support can supply package companions. Claude, Codex and Cursor can copy `README.md`, `scripts/` and `src/`. Only Codex can copy the package’s `assets/` directory in this case.

The compiler derives component wiring from the final package inventory. Claude's `skills` field points to `./skills/` for the generated immediate-child skill tree; explicit path arrays remain available for genuinely nonstandard routing. Copied scripts preserve source executable intent and render with mode `0755` on Unix; other generated files render with mode `0644`. Any two package producers that require different bytes or modes at the same path fail with `plugin-package-path-conflict` before a write.

`claude.bundle.path` cannot split the shared package. Skillset currently supports only the default `plugins/[name]` placement.

## Uncovered Components

The Agent Plugins baseline does not define every provider component. Commands, plugin agents, hooks, plugin rules, executables, apps, LSP configuration, settings, monitors, output styles and themes can remain provider-native. Valid supported provider output still builds under the default policy; absent baseline coverage is recorded as an `intentionally_skipped` render result with `policy: default`, a reason and evidence. The `plugin-component-uncovered` diagnostic identifies this scoped coverage decision. Codex plugin agents and Codex/Cursor executables use the same uncovered disposition for their missing provider destinations.

An uncovered result claims no output for that destination. Because all providers share a package, a file can exist for another supported provider without becoming portable or supported by every consumer. No provider-only island or weakened `unsupported_destination` policy is required merely to tolerate an absent component contract.

This exception does not excuse invalid manifest, skill or MCP content, unsafe paths, conflicting package bytes, unsupported hook event mappings, plugin dependency limitations or unsupported project-use hydration. Those retain their own diagnostics and policy. [ADR-0046](../../adrs/0046-provider-only-plugin-components-remain-uncovered.md) records the boundary; [render results](../../development/features/render-results.md) explain how to inspect it.

## Manifest Authority

Every generated field has one writer:

| Field family | Authority |
| --- | --- |
| Name, description, author, homepage, repository, license, listing | canonical plugin source |
| Version | release state, with source version as fallback |
| Component paths and dependency wiring | compiler |
| Verified provider-only values | `claude.manifest`, `codex.manifest`, or `cursor.manifest` source override |

Provider manifest overrides remain target-local, but they cannot compete with compiler-owned component wiring or Claude dependency fields. Generated manifests are [generated output](../../glossary.md#generated-output), not authoring surfaces.

For Claude Code 2.1.143 and later, `skillset.listing.display_name`
renders to the plugin manifest's `displayName`. The provider-native
`claude.manifest.displayName` override wins over that canonical default without
changing `name` or component namespaces. A marketplace entry's `displayName`
has UI precedence over the plugin manifest, so an explicit
`claude.marketplace.displayName` is the narrowest label override and omission
from the entry preserves Claude's manifest fallback.

## Errors and Caveats

Skillset rejects identity conflicts, unsupported config keys, competing field authority, unsafe source pointers, generated-root overlap, divergent features targeting the same path, and unmanaged [destination](../../glossary.md#destination) collisions. Provider-only components are recorded as uncovered where a destination has no component contract; they do not block supported provider output. Codex plugin agents are one such omission. Codex plugin `.rules` remains an invalid source path because it has no documented Codex plugin surface.

Import compares native candidates using manifest identity plus deterministic non-manifest evidence. Conflicting portable values or divergent same-identity roots stop adoption instead of choosing a provider arbitrarily. See [importing existing content](../../guides/importing.md) for the workflow.

## Provenance

Plugin lock entries record resolved version authority, included and skipped skills, target state, source and output hashes, file modes, and feature-key components. [`skillset explain`](../cli/explain.md) traces a plugin or generated file back to those decisions; [`skillset check --only outputs`](../cli/check.md) detects stale manifests and bundle files.

If a package cannot meet the Agent Plugins contract, `compile.unsupportedDestination: warn` can still emit compatible provider output. For example, Claude and Cursor can share the same skill under `plugins/demo--x/skills/`. The warning remains visible. Both providers appear in `skillset explain`, with Claude as the writer because it comes first in the target registry. Conflicting skill bodies, incompatible frontmatter and different modes still block the build.

That shared bundle requires `plugins/skillset.lock` schema v6. Upgrade all consumers of the lock before enabling this combination. A package with an Agent Plugins baseline or a single provider still uses v5 unless another skill in the same lock needs v6. Removing the last shared provider bundle returns the lock to v5 on the next build. See [one writer per path](../../adrs/0037-one-shared-plugin-package-per-plugin.md#one-writer-per-path).

After merging branches, preview `skillset build` to see whether the lock header needs updating. A named repair keeps the ownership of skills outside its scope. If a retained skill still names a provider you disabled, preview a full build to update all affected entries together.

## Import Identity Evidence

When import synthesizes a plugin's `skillset.yaml`, its `normalizations` report records manifest name and description assignments. `manifest.name` identifies the selected unchanged manifest name input; agreeing secondary manifests and explicit matching `--name` choices do not claim that assignment. `manifest.name-remap` identifies a name changed to the selected plugin ID, including explicit `--name` mappings or normalization during name selection. `manifest.description` identifies only the selected native description field, including Codex's `interface.shortDescription` or `interface.longDescription` fallback. Agent Plugins imports retain pointers into the original `plugin.json` even though the copied manifest is removed during conversion.

Observations carry unit-relative input paths, workspace-relative destination paths, JSON pointers, and pinned format references. They exclude field values and retain `unknown` fidelity: the assignment itself does not establish provider runtime equivalence. Import/adoption receipts retain the list, including committed partial imports; existing canonical configuration produces no synthesized-manifest observations. Missing fields do not receive fabricated source pointers. Derived defaults and other metadata assignments are outside this identity evidence slice.

Author observations use `manifest.author` and identify only the fields that actually enter the synthesized canonical author. A native string contributes `/author` to `/skillset/author/name`; a native object contributes its selected fields individually. Compatible provider authors can supply complementary fields, while repeated equal fields do not claim another assignment. Malformed native authors retained under provider overrides do not receive canonical-copy observations. Codex's selected `/interface/developerName` fallback identifies the scalar `/skillset/author` assignment; an unused fallback receives no observation. Agent Plugins imports copy their validated author as a whole. These records omit author names, email addresses, and URLs and retain unknown runtime fidelity.

The remaining direct manifest assignments use `manifest.metadata`: homepage, repository, license, and keywords. `manifest.listing` identifies each selected listing assignment, including provider display names and logos, Codex interface fields, and listing keywords. A field used twice has two destination pointers, such as keywords copied to both `skillset.keywords` and `skillset.listing.keywords`. Evidence follows the existing selection and conflict rules: equal secondary inputs do not claim assignments, conflicting listing values retained as provider overrides do not claim a canonical listing copy, and unselected or absent fallbacks receive no fabricated source pointer. Agent Plugins records its direct metadata copies without inventing a listing projection. Version seeding remains release-baseline evidence; defaults and source-unit conversions have separate ownership.

Agent Plugins imports also record value-free observations for skill `allowed-tools` conversion, recognized license metadata, license-file bindings, package `LICENSE` renaming, and replacement of the staged root manifest with canonical config. Locations point to the original input and actual retained source destination; file bindings use an empty destination pointer. Absent fields and unchanged filenames do not create conversion observations. These records retain unknown fidelity and do not claim provider tool enforcement.
