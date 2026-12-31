---
description: Skills define portable source, identity, provider output, validation, and generated provenance.
---

# Skills

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `plugin-skills` | `implemented` | `native` | `native` | `native` |
| `skill-invocation-policy` | `implemented` | `transformed` | `transformed` | `transformed` |
| `standalone-skills` | `implemented` | `native` | `native` | `native` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](README.md#support-vocabulary)

A skill is a portable [source unit](../../glossary.md#source-unit) stored in one of two locations under the `.skillset/` [source root](../../glossary.md#source-root):

| Kind | Source path | Default generated roots |
| --- | --- | --- |
| Standalone | `.skillset/skills/<skill>/SKILL.md` | `.claude/skills/`, `.agents/skills/`, `.cursor/skills/` |
| Plugin-owned | `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md` | `plugins/<plugin>/skills/<skill>/` shared by the standard baseline and enabled targets |

The roots in this table have different owners. Provider targets select their native skill projections. When Agent Skills is adopted, applicable standalone skills inherently render into `.agents/skills/`. When Agent Plugins 1.0 is adopted, plugin-owned skills inherently render once inside `plugins/<plugin>/skills/`. A repository-local copy of a plugin skill is a separate project-use projection, not a second standard placement. Neither standard projection has an `agents` provider target or an opt-out field.

The directory name is the stable skill identity. Top-level `name`, when present, must agree with it. Skill-local `skillset.name`, `skillset.id`, and `skillset.version` are invalid; version authority uses top-level `version` until [workspace](../../glossary.md#workspace) release state supersedes it.

## Source Contract

Skill source is Markdown with YAML frontmatter and a body:

```markdown
---
name: docs-review
description: Review documentation for contract accuracy and usable navigation.
tools: readonly
---

# Docs Review

Check claims against their [canonical source](../../glossary.md#canonical-source) before proposing edits.
```

The generated [skill-frontmatter schema and example](../schemas/README.md) own the complete field set and value constraints. The [frontmatter reference](../../configuration/frontmatter.md) explains field ownership; [target overrides](../../configuration/target-overrides.md), [tools policy](../../configuration/tools-policy.md), and [resources](resources.md) own their specialized configuration.

Skills may be organized beneath plain or parenthesized group directories. For example, `skills/engineering/tdd/SKILL.md` and `skills/(engineering)/tdd/SKILL.md` both retain the identity `tdd`, and `skillset list` and `skillset explain` report the crossed group. Generated skills flatten to the leaf: standalone output uses `<skill-root>/tdd/SKILL.md`, and plugin-owned output uses the immediate-child `plugins/<id>/skills/<effective-id>/SKILL.md` package path. Duplicate leaves across groups fail because their generated paths would collide.

Place an unpublished counterpart under `_drafts/<skill>/`, or add `status: draft` to its frontmatter. Discovery reports the draft status and its origin. Project rendering normally writes drafts beside live skills as `draft-<leaf>`. Workspace draft collisions add numeric suffixes; plugin draft collisions add plugin prefixes before numeric suffixes. Paired `override` drafts use the live sibling’s effective project-use name; [project configuration](../../configuration/project-configuration.md) owns the allocation and selection rules. Plugin packages, Agent Plugins packages, standards projections of plugin content, and marketplace output continue to exclude drafts. An `_drafts/<skill>/` counterpart may share the live skill's leaf within the same group; other duplicate leaves fail with both source paths.

Skill bodies support the expressions documented in [source preprocessing](../source/preprocessing.md). `compile.features.promptArguments` defaults to enabled, and `compile.skillset.metadata` defaults to enabled; [project configuration](../../configuration/project-configuration.md) owns those workspace settings.

## Provider Output

Every enabled [target](../../glossary.md#target) receives its native `SKILL.md` shape. Agent Skills and Agent Plugins baselines are derived independently from adopted profile lifecycle and source applicability. Codex may share a compatible Agent Skills `SKILL.md` while retaining compiler-owned sidecars such as `agents/openai.yaml` and `.skillset.tools.yaml` as provider deltas.

Release state supplies generated version metadata after `skillset release apply`; inline versions remain the fallback before release state exists. Disabling generated Skillset metadata does not remove lock provenance.

Whole `{{$ARGUMENTS}}` and indexed `{{$ARGUMENTS[N]}}` expressions become native Claude placeholders. Named forms such as `{{$ARGUMENTS.topic}}` have no supported Claude conversion and fail before output is written; use an explicit positional binding or author provider-native arguments. The Agent Skills baseline preserves the marker and adds a one-line replacement notice, and Codex reuses that same `.agents/skills/<skill>/SKILL.md`. Codex output rendered outside the shared baseline carries the same notice. Plugin skills in a shared Agent Plugins package keep the marker without the notice, so every provider reading that package sees the same bytes. Enabled provider bodies must match that shared body: a differing Claude substitution is rejected, and named markers fail Claude preprocessing before the comparison. Cursor preserves the marker without the notice.

## Standalone Agent Skills Publication

An adopted Agent Skills projection makes eligible standalone skills discoverable at `.agents/skills/<skill>/`. The generated tree preserves the rendered body, preprocessing result, declared resources, resolved license, and nearby lock provenance. Commit that generated tree when downstream consumers install standalone skills directly from the repository; see [Prepare Skillset Work for Publication](../../guides/publishing.md#publish-individual-agent-skills).

Plugin-owned skills are published through their Agent Plugins package. They do not receive a standard-owned `.agents/skills/<skill>/` duplicate. Any project-use copy keeps the same source identity but has separate destination ownership and provenance.

Root `plugins.internal_use` selection creates project-use copies in the fixed
Claude, Codex, and Cursor skill roots. Names resolve once across workspace
skills and all selected plugin skills: the workspace keeps the bare leaf, while
every colliding plugin copy uses `<plugin-id>-<leaf>`. With the default
`internal_marker: true`, only these copies receive boolean
`metadata.internal: true`; provider bundles and Agent Plugins packages remain
byte-independent. Referenced skill resources travel with the copy. Plugin-level
hooks, shared trees, MCP servers, and executables do not accompany it; whole-
plugin selection and skill-owned hook attachments report unhydrated components
without treating unrelated shared files as dependencies.

Workspace drafts always render side by side. A plugin draft is inherited when
its same-container live sibling is selected and
`plugins.internal_use.drafts.<plugin>` is omitted. `true` or a list selects
drafts explicitly; `false` excludes them. `only` emits only drafts in the
selected plugin content. `override` substitutes a same-container paired draft
at the regular project-use leaf, preserves selected live skills without a
draft, and keeps in-scope unpaired drafts at `draft-<leaf>`. Selection and
exclusions resolve first, and no mode restores excluded content. Each draft
copy uses a
`[SKILLSET DRAFT] ` description prefix, and boolean `metadata.internal: true`
regardless of `internal_marker`. Descriptions that exceed 1024 characters only
because of the prefix are truncated with an ellipsis and reported as
`draft-description-truncated`. Locks, `explain`, and `status` record the draft
origin and same-container shipped sibling as well as normal project-use
provenance.

Target-eligible adaptive hook attachments on a selected project draft are a build error until
project draft copies can hydrate them; Skillset does not emit a silently
nonfunctional draft.

## MCP serving checks

When you request a [portable MCP release catalog](../../adrs/0051-serve-portable-skill-catalogs-separately-from-compilation.md#release-files-and-checks), `skillset check` measures the rendered bytes. A skill includes its own `SKILL.md` and every supporting file. Generated manifests and locks stay outside the count. Each plugin and the standalone workspace have separate catalogs. See [Serve a Skill Catalog Locally](../../guides/serving-skills.md) for client setup and verification.

The [catalog configuration](../../configuration/project-configuration.md) preserves group paths. The manifest lists each skill by its `skill://skills/…/SKILL.md` URI, with the rendered frontmatter and each resource's URI, byte length and SHA-256 digest. A descendant `SKILL.md` with a complete portable Agent Skills declaration, including a matching directory name and description, gets its own entry. Its files also stay in the enclosing inventory. A supporting file with the same filename alone stays ordinary Markdown. Check the whole inventory, including examples, scripts and tests, before serving it.

Choose portable file and directory names, including for mapped resources. The compiler and server reject control characters, separators inside a name, trailing periods or spaces, and [names and characters reserved on Windows](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file#naming-conventions) such as `AUX.txt` and `diagram?.svg`. Rename the source or its mapping before rebuilding.

- `skill/mcp-standard` blocks output if the rendered name differs from the directory, the file count exceeds 512 or the total exceeds 16 MiB. These bounds come from the [pinned Skills extension](https://github.com/modelcontextprotocol/ext-skills/blob/0daf88cf65b3ce45b75a8c76e05564561d758a62/specification/beta/skills.mdx#limits).
- `skill/mcp-consumer` warns about [Claude Code](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers) compatibility. The December 31, 2026 profile allows up to 100 skills per server and flags ZIP and system files. A separately dated November 24 profile warns about text files above 100 KiB, totals above 400 KiB, binaries, archives and `dist/` directories. Those historical warnings help authors supporting older clients. A warning never removes content.

## Errors and Caveats

Skillset rejects identity conflicts, duplicate skill leaves across groups, unsupported source schema versions, malformed versions, invalid draft status values, invalid preprocessing expressions, unsafe resource paths, and output collisions. Agent Plugins diagnostics also reject package skill layouts the portable package would not discover. A top-level `model` is not portable: it warns unless each enabled target receives an explicit provider model through a file override or defaults.

Generated skills are [generated output](../../glossary.md#generated-output), not authoring surfaces. [`skillset check --only outputs`](../cli/check.md) reports missing, stale, or edited managed files; [`skillset explain`](../cli/explain.md) shows the deciding source, target, resources, preprocessing dependencies, and policy realization.

Use [`skillset new skill`](../cli/new.md) to scaffold a skill. The command previews without `--yes` in non-interactive use, writes only when confirmation is explicit, and rejects ids outside Agent Skills naming: 1 to 64 lowercase letters or digits separated by single hyphens. Add `--draft` to create `<source-root>/skills/_drafts/<id>/SKILL.md`, or combine it with `--in <plugin>` for a plugin-local draft; authored frontmatter keeps the ordinary leaf name.

Use [`skillset draft <shipped-path>`](../cli/draft.md) to fork a shipped
standalone or plugin skill into the same container's `_drafts/<leaf>` sibling.
The preview shows the copy, generated effects, plan hash, and recorded source
hash without writing. Add `--yes` to copy the complete skill while leaving its
ordinary sibling in place, then edit the draft normally. The fork event stores
the shipped source hash in append-only history; the private baseline never
enters skill frontmatter.

Deleting a fork and then confirming `skillset new skill <id> --draft` creates
a fresh draft without the abandoned fork baseline. Skillset atomically appends
a `source.draft-discarded` event that references the latest fork while creating
the draft files; preview only reports these effects. Editing an existing draft
keeps its baseline, and a move carries that baseline to the new container.
If fork resources remain after deleting `SKILL.md`, fresh scaffolding refuses
to discard the baseline. Restore `SKILL.md` to continue that fork, or remove
the entire draft directory before creating a fresh draft.
The old fork records remain unchanged. Repositories with this new ledger event
require a Skillset version that recognizes it; older readers reject the event
rather than silently reuse stale provenance.

Use [`skillset promote <draft-path>`](../cli/promote.md) to preview the authored
diff and move the draft to its ordinary sibling. A paired promotion replaces
the same-container shipped skill in one transaction. An unpaired promotion
moves the draft out of `_drafts/` without consulting a same-leaf skill in
another workspace or plugin container. If the paired shipped source changed
after the fork, the preview warns and shows the diff; explicit `--yes` may
still apply that exact plan. A manually created paired draft without a recorded
fork compares against the current shipped sibling and warns that Skillset
cannot tell whether it changed since drafting; review the diff before `--yes`.
The JSON plan reports `changedSinceDraft: null` without a fork baseline.
Promotion keeps the shipped selector and its pre-fork release history, appends
promotion provenance, and removes the draft path and its generated draft
outputs. A refusal, stale plan, blocked generated
effect, or interrupted write restores the pre-operation source, generated
output, and lock state, and removes only the promotion's own ledger record, so
records another command appended in the meantime stay.

Use [`skillset move`](../cli/move.md) to move a shipped skill between the
workspace collection and one plugin collection in the same workspace. The
destination must keep the same leaf name. A same-container `_drafts/<leaf>`
sibling moves in the same atomic plan, current agent/configuration references
and pending change entry scopes and evidence selectors follow the new
`skill:<leaf>` or `plugin.<plugin>.skill:<leaf>` identity, and generated files
and locks move to their newly owned destinations. A move that would write a
selector its field does not accept is refused without writes; for example, a
distribution `from.selector` accepts only `plugins`, `plugin:<id>`, or
`skill:<id>`, so a workspace skill that is a distribution source cannot move
into a plugin until that distribution changes. A move is also refused when a
pending entry's evidence map already has a key for the new selector. Source
hashes bind a unit's identity, so recorded evidence, in entry files or in the
change ledger, stays as written and turns stale under the new selector. When a
pending entry named the moved skill, the move prints a notice asking you to run
`skillset change refresh --yes` afterward (or `--ref <id>` for one entry),
after `skillset change migrate --yes` for frontmatter entries. Moving a
plugin skill into the workspace removes direct
`plugins.internal_use.skills` and `plugins.internal_use.drafts` selections for
that plugin leaf and reports the removal; it does not turn them into implicit
workspace selection. Preview the complete plan first and add `--yes` to apply
its hash. Use `skillset rename` for a same-collection leaf rename; `rename`
does not cross the workspace/plugin boundary.

Renaming a shipped skill preserves its identity. A new `source.moved` event carries release history to the new selector. Skillset updates pending scopes, evidence selectors, distribution sources and `plugins.internal_use.skills` selections. The destination cannot retain release history for another identity. A name previously vacated by the renamed identity remains available. Draft skills cannot be renamed directly. Promote or discard a paired draft before renaming its shipped skill to preserve the fork history and inherited internal-use selection. A skill in `group/old` can pair with either `_drafts/group/old` or `group/_drafts/old` within the same collection. These checks run during preview, before any mutation. The original ledger and history streams remain unchanged. Review the migration and evidence refresh notices in the preview.

## Provenance

Nearby `skillset.lock` entries record source and output paths, hashes, target state, version authority, copied resources, preprocessing dependencies, generated metadata policy, projection role, and any compiler-owned sidecars. Standard placements use `role: standard`; provider bundles use `role: bundle`. Project-use copies use `role: project-use` and record their target owner, canonical source unit, effective name, and selection rule. Draft entries also record `draftOrigin` and `shippedSibling` when a same-container live counterpart exists.
