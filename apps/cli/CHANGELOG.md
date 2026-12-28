# @skillset/cli

## 0.36.0

## 0.35.0

## 0.34.0

## 0.33.0

### Minor Changes

- 5aa3a72: Reserve `--scope` for configuration destinations. Use repeatable `--only skills|plugins|instructions` with build, diff, list, explain and output checks. Change entries take positional source units and new source placement uses `--in`. Claude hook setup uses `--scope local`, while Codex project setup keeps `--scope project`. Retired spellings fail as usage errors.

  Filtered standalone skill output retains unsupported hook diagnostics for its selected destination.

## 0.32.1

### Patch Changes

- 3853789: Build Skillset with patched Bun 1.4.5. The JavaScript CLI still supports Bun 1.4.0 and newer.
- eb38417: Update the interactive CLI prompt library to Clack 1.9.0.

## 0.32.0

### Minor Changes

- c28cc63: Retain unmanaged root AGENTS.md as literal authored guidance during setup and first build, persist workspace.nativeAgents, and derive other guidance without claiming or writing the authored root. Reject competing root sources, preserve managed ownership and unrelated collisions, and bind native discovery inputs to transactional writes.
- 2c72ee5: Add `skillset lookup capability` to compare provider realizations by semantic ID or native alias. Results include the Skillset source shape, destination, scoped fidelity, and pinned evidence. Unreviewed or stale claims stay unknown. Lookup runs locally without activating providers.

### Patch Changes

- 462eb70: Preserve additional Claude plugin hook files, inline declarations, and mixed arrays during native import. Keep emitted paths and source provenance, record per-location review findings, and reject unsafe ownership or path collisions before claiming the destination.
- 462eb70: Record ambiguous imported skill-body constructs as durable migration findings, add safe ledger-owned source locators transactionally, and expose review codes and recording failures in adoption reports without changing generated body text.
- 3693968: Report every live unmanaged collision during adoption and retain cutover steps in stored reports. Count actual isolated build writes and preserve root and project Claude guidance for agent-guided synthesis instead of importing it as an ordinary rule.
- 462eb70: Reject native Claude plugin imports whose additional hook declarations would be dropped while synthesizing source configuration, preserving original files and leaving the destination unclaimed.
- 462eb70: Preserve raw imported argument tokens instead of silently wrapping them as Skillset placeholders. Record recognized tokens as durable review findings and retain explicit authored placeholder syntax without inferring provider runtime equivalence.
- 415a8e3: Describe report-only adoption preview matches as preserved for review, retaining each construct's explanation without implying every match is an unsupported Codex feature.
- 0737058: Keep adoption receipts saved by earlier releases readable in `report show`, recommend live writes only after every adoption phase succeeds, and retain collision filenames that contain spaces instead of failing the receipt.
- 462eb70: Prevent adoption previews from granting whole-document dialect opt-in, and reject native tool policies that would silently add allowed-tools to the shared Agent Skills baseline.
- 462eb70: Record Agent Plugins skill-field and package-file normalization evidence in import/adoption reports and immutable receipts without storing source values or claiming provider runtime fidelity.
- 462eb70: Correct public guidance for native root AGENTS ownership, preprocessing in Markdown code, uncovered plugin components, Claude MCP policy limits, and effective manifest identity.
- 462eb70: Record actual author contributions during plugin import, including native shorthand conversion, complementary provider fields, Codex developer-name fallback, and Agent Plugins author copying. Retain value-free observations in adoption and immutable receipts without inventing assignments for malformed or unselected inputs.
- e463a39: Give the Bun distribution its own install and runtime guidance, and add native package project links and consistent npm platform labels.
- 4a635c0: Preflight selected skill destinations before repository adoption writes source, preserve compatible normalized imports, and retain coalescing decisions in adoption receipts.
- 462eb70: Validate managed Claude agent skill references against effective invocation policy and reject preloads that Claude cannot load. Derive plugin skill reference namespaces from the effective emitted Claude manifest name, preserving explicit native references and other-provider behavior.
- 462eb70: Reject unbound portable per-server MCP policy when rendering Claude instead of emitting rules whose native server identity or matching scope may differ. Preserve global MCP denial, explicitly authored native rules and other providers' metadata. Empty MCP maps now produce no realization entry.
- 462eb70: Reject canonical named prompt-argument markers when rendering Claude output instead of emitting an unqualified `$ARGUMENTS.name` spelling. Keep whole and indexed Claude substitutions, portable markers, literal escapes and preprocessing opt-out behavior unchanged.
- 462eb70: Keep eligible Claude-native plugin hooks inside their provider source island while preserving emitted hook and script paths. Prevent Cursor fallback discovery from loading another provider's native hook file, and report scoping evidence without claiming arbitrary command portability.

  Honor the existing plugin preprocessing opt-out for structured native files, including baseline inventory and provenance hashes, so imported runtime literals remain unchanged. Provider ownership checks inspect all copied native manifests independently of diagnostic selection.

- 6b0a69a: Report Claude's `notification_type` payload field in `skillset lookup hooks` instead of the incorrect `type` field.
- abfe213: Report formatter-only generated differences separately in check summaries and CI reports, without counting them as target-side edits or provider-format updates. Preserve semantic edit diagnostics and existing repair safeguards.
- 4a635c0: Support Codex apply_patch PreToolUse inputs in the generated-edit guard, using the same verified ownership and block-default/warn policy as Claude. Check all local patch paths and both rename endpoints without executing the patch.
- 462eb70: Preserve differing Cursor discovery keywords in a native manifest boundary when explicit Claude and Codex keyword lists agree. Keep the shared list unchanged, retain ordered native values and report the scoped assignment without claiming equivalent discovery semantics.
- 3693968: Explain native root guidance and reviewed Claude-to-RULES adoption in onboarding and the generated public skill. Correct provider coverage guidance and distinguish isolated review from live collision cutover.
- 462eb70: Record scoped capability-crosswalk candidate assessments in import/adoption reports, immutable receipts and durable native-field/hook findings. Distinguish unknown source, absent capabilities/judgments, stale authority and out-of-scope judgments without promoting native input to canonical or runtime equivalence.
- 462eb70: Preserve imported skill frontmatter within its declared provider boundary and record per-field review evidence without claiming unknown semantics are portable. Reject incompatible provider fields in shared plugin output.

  Imports without field ownership retain their values with a source-only `skillset.unresolved_frontmatter` marker and durable sidecar findings. Projection remains blocked until ownership and review are resolved, even under permissive destination policies. Report preserved partial imports when finding persistence fails.

- 462eb70: Record MCP import normalizations with precise locations, operation codes, and pinned evidence references. Carry the complete value-free observations through adoption and immutable receipts, including committed partial imports, without claiming runtime equivalence. Existing report receipts remain valid without the optional observations field.
- 462eb70: Report imported non-string metadata as an Agent Skills compatibility finding while preserving canonical metadata and original files. Repository adoption records field-specific sidecar evidence before building, including on partial imports, without inferring provider ownership or output success.
- 462eb70: Restrict imported origin metadata to primary skills discovered by the compiler. Preserve opaque hook templates and nested resource companions named SKILL.md without parsing or rewriting their bytes, while retaining provenance for real skills and native hook findings.
- 462eb70: Recognize valid draft, internal-use, settings ownership and legacy source-inventory fields when checking lock provenance. Source-driven rebuilds no longer misclassify untouched locks as edits or create unnecessary backups; unknown fields and invalid provenance retain recovery protection.
- 462eb70: Retain manifest name, identity remapping, and description assignments as value-free import and adoption observations. Include provider and Agent Plugins source pointers in immutable receipts without claiming runtime fidelity; existing canonical configurations do not produce synthesized-manifest observations.
- 462eb70: Qualify direct Claude manifest name and description normalization only after a successful same-provider isolated build proves exact source, canonical and output equality under current scoped evidence. Retain field-level output and authority evidence in adoption receipts while leaving unrelated conversions and runtime fidelity unknown.
- 462eb70: Record selected portable manifest metadata and provider listing assignments in import/adoption evidence and immutable receipts. Preserve current precedence, conflicts, fallbacks, and Agent Plugins behavior while excluding raw values and recording distinct output pointers for repeated use of one input.
- 462eb70: Record marketplace adoption assignments in structured reports and immutable receipts, including selected description and ownership fields, catalog identity, derived target selection and plugin-entry membership. Preserve existing selection behavior and source values while avoiding claims that absent or ignored fields were copied.
- 462eb70: Report omitted remote marketplace interface assets as lossy render results instead of claiming an unqualified native projection. Default builds block before writes; explicit soft policies retain warnings and lock provenance. Inherited plugin interface values and catalog overrides retain source attribution, while local assets and unselected output remain unaffected.
- 462eb70: Record review findings when an imported native Cursor MCP declaration references a verified original local Node script candidate that is absent from the selected generated package. Preserve runtime uncertainty, original files, and truthful phase reporting if post-render finding persistence fails.
- 462eb70: Validate migration anchors against the workspace ledger and exclude owned annotations from adaptive Markdown rendering and source hashes. Plan inline placement only at safe block boundaries, retain authored diagnostic positions, and refuse reverse reconciliation that would discard anchors. Provider-native material and copied resources remain sidecar-only; the migration lifecycle and readiness commands remain separate work.
- 462eb70: Persist native hook review findings alongside Markdown findings in one preimage-bound adoption transaction, preserve native JSON bytes, and show review requirements in reports and receipts.
- 462eb70: Stop claiming lossless native-hook adaptation from structural compatibility alone, and honor explicitly selected providers in hook import diagnostics. Preserve native hook bytes while reporting unverified command semantics.
- 462eb70: Keep explicitly imported Claude skill tool and user-invocation fields inside Claude frontmatter for standalone and plugin skills. Reject conflicting top-level and provider-scoped policies rather than silently replacing authored values. Unknown-origin imports retain their existing warning and preservation behavior.
- 462eb70: Fence authored root AGENTS.md throughout source rename and move transactions. Concurrent guidance edits now refuse or roll back generated and source writes while preserving the author's edit.
- 462eb70: Resolve native configuration transaction preconditions relative to the workspace so directory aliases remain valid during builds and source mutation previews.
- 462eb70: Inspect nested primary plugin skills during import, preserve effective skill identities and field summaries, and avoid invented provider attribution. Reject shared invocation policies that would change another provider's default behavior.
- 462eb70: Render source-backed plugin hook scripts with documented provider root variables and shell-safe paths, including shared Claude/Codex hook output and Cursor plugin roots.
- 462eb70: Preserve custom Claude hook resource directories and opaque Markdown companions during import. Reject automatic relocation of plugin roots and managed component trees.

  Plugin provider blocks now accept an explicit `opaque` directory list for byte-for-byte native resource copies. Existing authored Markdown behavior is unchanged unless opted in; missing or invalid copy directories fail validation.

- 462eb70: Preserve an existing workspace marketplace catalog when an adopted Claude catalog has the same name, and report the conflict without recording assignments that were not made.
- 462eb70: Preserve a native marketplace owner whose attribution differs from the workspace author, report explicit owner conflicts and malformed ignored entries, and retain a value-free marketplace-warning code in adoption receipts.
- 462eb70: Preserve resource-link examples inside code, HTML comments and escaped brackets, and keep undeclared-resource and plugin-script diagnostics aligned with those literal contexts.
- 462eb70: Reject source moves and renames before writing when they would rebind an adaptive hook attachment to a different definition, including carried or unmoved drafts and provider-filtered attachments.
- dcfb926: Rename the public skill to `skillset`, clarify reusable-artifact and cross-provider trigger boundaries, and update generated-output repair guidance to the new identity.
- 4a635c0: Prepare imports in private storage before claiming source destinations, preserving normalized content and provenance while avoiding source scaffolding on preparation failure.
- b379686: Prevent Claude and Cursor prompt runs from reporting a broken pipe when the provider closes stdin early. Send their prompts only as command-line arguments and keep sending Codex prompts on stdin.
- 462eb70: Apply existing credential and sentinel redaction to decoded JSON Pointer segments in normalization receipts, and reject saved bundles whose encoded pointers conceal recognized sensitive content. Preserve ordinary locator precision. Report MCP JSON formatting changes separately from transport or placeholder conversions.
- 4a635c0: Reject unresolved ordinary Markdown links and images in emitted skill primaries and deterministic plugin README/subagent files before writing outputs. Validate against each distribution's planned files rather than the source filesystem.
- 462eb70: Reject unsupported prerelease support constraints and malformed build metadata instead of silently truncating version suffixes. Report unsupported or malformed observed package versions through the configured mismatch policy.
- c28cc63: Warn when a Codex override shadows authored native root guidance.

## 0.31.1

### Patch Changes

- af5ae2e: Build Skillset with Bun 1.4.4 and verify the pinned Alpine toolchain on both Linux architectures. The Bun JavaScript distribution continues to support Bun 1.4.0 and newer.
- a91dd6c: Allow provider-only plugin components to build under the default policy. Record unavailable component destinations as uncovered in render results and locks while preserving supported provider output and failures for invalid carried content.
- 2e42b55: Update the YAML parser to 2.9.1 to pick up upstream fixes for recursive merge aliases and quoted strings.

## 0.31.0

### Minor Changes

- 9d25992: Generated `skillset.lock` files move to schema v5. The single whole-file `provenanceHash` is replaced by a top-level `headerHash` and one `provenanceHash` per item, so branches that change different skills, rules, or plugins edit different lock lines and merge as plain text (ADR-0045). A v4 lock whose document hash verifies is rewritten to v5 by the next `skillset build --yes`; nothing else is needed.
- b36cdca: Change commands no longer append to `.skillset/changes/ledger.jsonl`. `change add`, `reason`, `refresh`, `ignore`, `migrate`, and the applying `draft`, `promote`, `move`, and `new` writes each record their ledger events in one new pending file, `.skillset/changes/events/<YYYYMMDDTHHMMSSmmmZ>-<event-id>.jsonl`, so branches that record changes add different files and merge without conflicts (ADR-0045). Readers fold `ledger.jsonl`, then pending files by name. `skillset release apply` folds pending files into `ledger.jsonl` and removes them. Existing ledgers need no migration.

## 0.30.0

### Minor Changes

- 28dc751: `skillset import` and `skillset adopt` now warn instead of failing when a provider's native plugin `author` cannot become canonical source (a scalar like `42`, `{}`, an email-only object, or an empty or non-string `name`). The raw value is kept on that provider's `<provider>.manifest.author` override so it doesn't disappear, and `skillset.author` still comes only from a readable author. The `unreadable-plugin-author` adopt diagnostic is now a warning, so adoption plans and writes go through. A later build can still fail the provider's manifest conformance if the kept value is invalid there.

### Patch Changes

- 2bcac1a: Change-ledger and release fixes:

  - `draft`, `promote`, and `move --yes` now mint a fresh ledger event id per run, so two branches running the same command from the same trunk ledger no longer produce a duplicate id that breaks every ledger read after a merge.
  - `bun run change-stream:guard` accept a second amendment of the same change or release, and compare trunk's prefix correctly in CRLF checkouts.
  - A failed `release apply` restores pending change files with their original permissions, and rolling back ledger appends keeps unrelated blank lines.
  - Release baseline seeding (`skillset setup`, `skillset import`) writes `state.json` under the change-ledger lock.
  - Note for `--json` consumers: since the lifecycle ledger moved to an owned append, the ledger entry in `draft`, `promote`, and `move` JSON plans reports `plan.operations[].kind: "append"` where it previously reported `"update"`.

- f28936c: `skillset list` now labels the bare `.skillset/rules` source as "workspace rules" instead of the retired "workspace instructions".
- 9509bf3: Package placement errors no longer cite internal tracker IDs; they say the requested `plugins.output` placement is not yet supported.
- c9a1fd9: `skillset resolve` now finds a tracked `skillset.lock` whose path contains a newline; it reads tracked locks NUL-delimited instead of line by line.
- d578b91: Rebased rule links now percent-encode spaces, `#`, `?`, `%`, and unbalanced parentheses in rule folder names, so a rule under a folder like `my app/` links correctly from `.claude/rules/` and `.cursor/rules/`.
- 3525b36: Relative Markdown links in rule bodies now work in every destination. Skillset reads a rule's links as relative to the directory the rule applies to (the repository root for `RULES.md`), keeps them unchanged in that directory's `AGENTS.md`, and rebases them for `.claude/CLAUDE.md`, `.claude/rules/`, and `.cursor/rules/`.
- 72b2ad6: The SessionStart stale-output hint now tells agents to preview with `npx skillset build`, write with `npx skillset build --yes`, and read the `use-skillset` skill, instead of naming a `skillset-help` skill that does not exist.
- 5969c05: Source move and pending-change fixes:

  - Releasing a reason after `skillset move` retires the old selector from the moved skill's own version instead of the workspace version, so a skill released at 1.2.3 no longer records its retirement as `0.1.0 -> 0.1.1`.
  - Moving a skill out of a plugin no longer leaves the source plugin (`plugin:<name>`) uncovered in `change check` and `change refresh`.
  - Moving a skill onto a selector that an earlier move in the same release window vacated now associates the removal with the pending reason instead of blocking check, refresh, and release.
  - Recovery guidance offers `skillset change migrate` when a legacy entry's only error is stale evidence, since migration succeeds in that case.
  - Rewriting authored YAML on move or rename keeps flow lists such as `scopes: [x]` and their comments instead of turning them into block lists.

## 0.29.0

## 0.28.0

## 0.27.0

## 0.26.1

### Patch Changes

- b284bf5: Normalize equivalent custom plugin output roots before rendering the repository README path so build, diff, and verify agree on the canonical generated file.

## 0.26.0

### Minor Changes

- 716578f: Render complete Claude plugin bundles at their explicit destinations, with independent locks and marketplace-relative source provenance. Validate bundle ownership and preserve nested destinations beneath custom marketplace roots.
- b5b7201: Validate and parse plugin-local `claude.bundle.path` destinations, rejecting unsupported targets, workspace-level overrides, and non-portable directory paths.

## 0.25.0

### Minor Changes

- b53c0f7: Require Bun 1.4 for the Bun-distributed CLI, align repository tooling and native artifacts with that floor, and install transaction directories with host-native atomic no-replace rename semantics.

  Directory installs now fail closed instead of falling back to a non-atomic check-then-rename sequence. On hosts that cannot provide the atomic no-replace primitive — filesystems without `renameat2`/`renamex_np` no-replace support (NFS without v4.2 flag support, older overlayfs, OpenZFS before 2.2, network mounts) and Linux hosts without glibc (musl/Alpine) — directory installs report an `unsupported` error rather than completing with weaker guarantees. Moving the workspace to a supported local filesystem restores installs; musl support is planned.

### Patch Changes

- 8bbb8d3: Generated-file installs fall back to exclusive create on filesystems without hard-link support (exFAT, FAT32, some SMB mounts) instead of failing the transaction. The no-replace guarantee is preserved; only content atomicity is relaxed on those volumes.
- e64f5ff: Build reports no longer claim a path was deleted when an entry was recreated at that path after preimage staging. The transaction now classifies such paths as superseded — the unmanaged entry wins and stays on disk — and the report excludes them from `deletedPaths`.

## 0.24.0

## 0.23.0

### Minor Changes

- 9175b61: Publish the complete Bun-targeted CLI as `@skillset/cli`, keep the transitional unscoped bundle byte-identical, and expose `skillset --version` as a shared distribution smoke contract.

### Patch Changes

- 74c0e09: Make the native global command the primary onboarding path and document exact npm, Homebrew, GitHub asset, Bun, CI, local dependency, and contributor runtime requirements.
- c6fd10f: Align the native distribution set with the current source version before the one-time package bootstrap.
