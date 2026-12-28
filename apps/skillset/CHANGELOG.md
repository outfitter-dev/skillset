# skillset

## 0.36.0

### Minor Changes

- 6d7b652: `skillset trial compare --at <before> [--at <after>]` tells a better workspace from a weaker lint policy. It judges the content of both revisions by the policy of both, and says whether the content or the policy made each finding differ. It also shows findings that the later policy hides, what each policy change does, and examples that no rule reports anymore. The result is evidence and never fails a build by itself. The rule authoring server has the same step as `trial_compare`.
- f81dfb6: `skillset trial replay <draft> --at <revision> --fixture <path>` judges earlier revisions and fixtures with a draft's rules. It shows what each limit would report there, the measured value of every unit, and what changed between revisions. It fetches, checks out, and runs nothing. The rule authoring server has the same step as `trial_replay`.

## 0.35.0

### Minor Changes

- a5bd906: Breaking: reject a test declaration whose `runtime.expect.contains`, `runtime.expect.notContains`, or `checks.files[].contains` is not a non-empty string. Such a value, for example the unquoted number in `notContains: 500`, was ignored, so the test passed without checking it. Quote the value to keep the assertion.
- 4aba76a: Add `skillset change split <@ref> <source-unit>...`, which moves some source units of a pending change, with their recorded evidence, into a new entry with the same reason, bump, and group. It previews by default and writes with `--yes`. When a pending change spans a scoped release, `skillset release plan` now prints the exact split command.
- cf590b7: Add `skillset check --only lint`, a read-only lint report for a workspace. It exits `0` when nothing blocks, `1` for a blocking finding, and `2` when lint could not finish. `--since <ref>` reports only the units that changed files affect, including every reader of a changed shared file. Plain `check`, `check --only outputs`, and `check --ci` are unchanged.

  `skillset explain <path>` now also shows lint findings and measured sizes, in a new `lint` field under `--json`. Two paths that it used to call unknown are now explained:

  - A shared file that a unit reads was `kind: "unknown"` with exit `1`. It is now `kind: "source-shared"` with exit `0`, and lists its readers.
  - A skill's evals file was `kind: "unknown"` with exit `1`. It is now `kind: "source-skill"` with exit `0`.

  When the render fails, `explain` still exits `1`, but it now shows the lint findings for a source file beside the error.

- 0a74d61: Breaking: a write is now refused while a `.skillset-workspace-transaction-*` directory that Skillset cannot roll back itself still holds workspace files, and `skillset check` exits 1 in that state. This covers directories left by earlier releases, which kept no record. To continue, move the held files under `preimages/` back to their paths if they are missing there, delete the directory, and run the command again; the message lists the files.

  Recover a workspace write that did not finish. A confirmed write now records where every file it holds belongs before it moves the first one, so a process that ends early no longer leaves files in a `.skillset-workspace-transaction-*` directory with nothing saying where they go: `status`, `diff` and `check` report the directory, and the next confirmed write puts the files back before it continues. A file you already restored yourself counts as put back, and a leftover directory that holds no workspace files is removed. Ctrl-C, `SIGTERM` and `SIGHUP` now stop a write between steps and restore the workspace before the process exits. Files created or edited after the interruption are left in place. A marketplace update stopped midway leaves each file whole.

- 4668173: Change two lint defaults after measuring them on 133 skills. `skillset check --only lint` now warns about a skill body over 20,000 characters instead of 10,000, and `eval/skill-coverage` is off until a policy turns it on. To keep the earlier behavior, set `skill/body-characters: { max: 10000 }` and `eval/skill-coverage: warning` under `rules` in `skillset.lint.yaml`.

  Add two presets. `lean` tightens the limits on body and description size, skills per plugin, and what a plugin adds to discovery. `portable` reports where a target gets less than the source asks for, with unsupported, degraded, and unproven output as separate rules.

  Add `workspace/grant-widened`, which is off by default. With `--since <ref>`, it reports a skill or project agent that may do more than it could at that baseline, such as a skill that no longer waits for a person to start it.

- 518b1a3: Add `skillset trial <draft-path>`, which previews what a draft lint policy would change before any of it is adopted. The preview judges one render of the workspace with the policy as it is and with the draft's rules, and shows each example's expected and actual outcome, the findings the draft adds, removes, and changes, the sources they belong to, the includes behind a finding, and the lint status on each side. A rule that judged nothing says why instead of showing zero. The preview writes nothing. `--adopt <rule> --reviewed <digest> --yes` writes only the named rules and the packages they come from into the workspace's policy file, keeps every other byte of it, and refuses when anything reviewed has changed, an example is wrong, or the preview is incomplete.

  Declaring a package turns on every rule it defines at its own default, so adopting one rule of a new package also turns on the others. The preview lists each of them with its severity, whether or not it has findings.

  Every command that reads a lint policy or package now refuses a file that isn't valid UTF-8.

- fd39ed8: Publish JSON Schemas for lint policies and lint packages, so an editor can complete rule names, options, and presets.
- 2da5ea7: Add a lint policy. `skillset check --only lint` and `skillset explain` read `skillset.lint.yaml` or `skillset.lint.json` at the workspace root. It can set the severity and limit of each lint rule, extend the `strict` preset and other policy files in the workspace, and override settings for some paths. Without a policy, every default is unchanged, and other commands don't read the file.

  `skillset explain <path>` shows which file set each option for that path. `skillset check --only lint --since <ref>` lists the rules whose severity, limit, or scope changed since that ref, including through an extended file.

- 1271e9c: A lint example can promise to satisfy a whole policy with `promise: policy`. `skillset trial check` judges it under each preset of a package or under the workspace's policy, and names both rules, the preset chain and the value when they conflict. A trial refuses to adopt a draft that breaks a promise.
- 882dd75: Add the steps of writing a lint rule as commands, and the same steps as local tools for an agent.

  - `skillset trial facts` lists every fact a rule can read, with what it means and how many values the workspace has for it. It exits `2` when it could not read every value.
  - `skillset trial check <path>` checks a draft or a rule package and its examples, and gives each problem with its file, line, and key. It exits `1` when there is one.
  - `skillset trial brief <subject>/<name> --kind <count|text> --reason <text>` prints a proposed fixture and what to say when asking for a fact that doesn't exist. When a fact has that name but can't answer that kind of question, it says so. It writes nothing.
  - `skillset trial serve` offers those steps and the preview as tools over the Model Context Protocol on standard input and output, for one workspace. It is read-only. With `--write` it also offers adoption, which still needs the digest of a reviewed preview. It makes no network calls and runs no code from the workspace. It speaks protocol versions `2025-11-25`, `2025-06-18`, and `2024-11-05`.

  Each tool returns the JSON its command prints with `--json`.

  A preview that can be adopted now has the command that adopts it in `adoptCommand` of the `skillset.lint.draft@1` report. The command always has `--root` with the full path of the workspace, in the text output too.

  An adoption with `skillset trial --yes` now ends with how to undo it: the entries to remove or set back, and the draft and package each came from. The report has the same steps in `adoption.undo`.

  `skillset trial` with no draft path now names these routes in its error.

- 3e27793: A rule in a lint package can now have a condition, written under `when`, in place of a count.

  A condition is data. It compares counts with `gt`, `gte`, `lt`, `lte`, `eq`, and `ne`, tests a text property for an exact value or for being set, and matches one Markdown heading by text and level. `all`, `any`, and `not` join these. It can't run code, match a pattern, or read a file. A condition can have at most 16 parts, counting each `all`, `any`, and `not`, and 4 levels. A line inside a fenced code block is never a heading.

  - A rule has `max` only when its condition compares a count with `max`. A policy can then set the limit. For any other rule, a policy can set only the severity.
  - An example must give every value the condition reads, including the Markdown body for a heading. Skillset judges every example with the code that judges real units, each time it reads the package, so a rule with a wrong example can't be adopted.
  - A value that doesn't exist or couldn't be read is never zero and never a pass. The rule leaves that unit out. It reports the rule as incomplete when a value couldn't be read.
  - Three facts are new: a skill's headings, the license it declares and the one each rendered copy carries, and `sharedReaderCount`, the number of live units that read each shared file. A rule can now limit a skill's size after its includes expand, and how many units one shared file reaches.
  - `skillset explain` on a shared file shows the findings that point at it.
  - `--since` shows a changed condition in words. In the JSON report, `policyChanges` entries have `judges` where they had `counts`.

  The lint policy guide shows both new rules in YAML and TypeScript, and says how to ask for a fact that is missing. A build of Skillset from before this change rejects a rule with `when` as an unknown key. The manifest stays at `version: 1`.

- 70d4b4f: Add lint packages. A lint policy can declare packages of rules and presets under `packages`, as a directory in the workspace or as a package in `node_modules` pinned to one exact version. A package keeps its rules, their examples, and its presets in one `skillset.lint-package.json` or `.yaml` manifest, which Skillset reads as data. It never runs a package's code, installs one, or looks outside the workspace.

  A packaged rule sets a limit on one count of a skill, plugin, or workspace, with its own message, default severity, and default limit. A policy sets it, scopes it, and turns it off like a built-in rule, and extends a package's presets as `<namespace>/<name>`. The built-in `strict` preset sets only built-in rules, so a package that wants one ships its own. `skillset explain`, the lint report, and `--since` show which package, version, and preset each setting came from.

  Existing policies are unchanged. In the JSON report, a policy change can now lack `before` or `after`, for a package rule that judges a unit on only one side.

  A description limit now reports a target's own description when it is longer than the authored one. It reported the shorter one before.

- 54b49aa: `skillset trial fix <patch>...` tries suggested fixes for lint findings in a disposable copy and compares lint before and after. It shows which fix breaks another rule and which one works, and writes nothing. The rule authoring server has the same step as `trial_fix`.
- a5bd906: Breaking: refuse a change reason with a line that starts with `Bump:`, `Group:`, `Ignored:`, `Scope:`, or `Scopes:`. `change add`, `change reason`, and `change migrate` used to accept it, and the line then silently changed the entry's release impact, scopes, or ignored state. Reword the line, for example by starting it with another word. `change add --group` now also refuses a value with a line break.
- 17b3162: `skillset reconcile --use output` now carries body edits made in generated rule files back to the authored rule: `.claude/rules/`, `.cursor/rules/`, an `AGENTS.md` built from one rule, the front page of the root `AGENTS.md`, and the Claude project instructions. Previews print the source patch, for skills too, and `skillset check --ci` includes it for edited files. An edit to a derived field such as Cursor `globs` is refused and names the authored field to change.

  Reconciling is also safer for skills: authored `{{...}}` tokens stay in place, CRLF line endings are kept, and an edit is refused when the source has changed since the last build or when the edited body would be read as frontmatter.

- bca1db6: `skillset reconcile AGENTS.md --use output` now maps an edit inside a rule section back to the rule named in its `source` attribute, and an edit to several sections becomes one patch. An edit to a section's tag is refused and names `paths:`, and text outside the sections is refused and names the rules around it. The new `skillset check --reverse` prints the source patch for every edited generated file without writing anything, and the workflow from `skillset init --include ci` adds it to its pull request comment. It can't be combined with `--fix`.
- ca623e3: Add `skillset refactor fold <skill-dir> <skill>/references/<name>.md` and `skillset refactor extract <playbook> <new-skill-dir> --description <text>`. A fold turns a skill into a reference playbook of another skill, and an extract turns a playbook back into a skill.

  Both preview by default and write nothing. The plan shows the file mapping, the generated files added, changed and removed, the evaluations affected, the direct entries a fold removes, menu text against loaded text in characters, permissions, other placements with their costs, and the tasks left to a person. It is compiled in a disposable copy of the workspace, with no model and no network.

  A plan is written only with `--reviewed <digest> --yes` and the digest the preview printed. A workspace that changed since the preview is refused as stale. A plan that would drop hooks, eval cases, resources, listed references, a tool denial or a person-only invocation limit is refused instead of guessed at, as is one whose entry uses placeholders or shell commands only a `SKILL.md` fills in or runs, one whose text would be preprocessed differently, and one whose text renders as the place its file is in. Each moved file is also compared as rendered before and after, so the same holds apply to text a partial brings in. Markdown links between the moved files are rewritten and shown in the plan; a link the planner cannot rewrite is refused. Plain prose is never rewritten; it is listed as a task.

- 1326c08: Show in a `skillset refactor` preview which lint findings the change adds, changes and removes under the workspace's policy, in text and under `lint` in the JSON plan. The reviewed digest covers them. Refactor previews and `skillset build` also take less time in workspaces with hundreds of skills.
- d816028: `skillset release plan` and `release apply` accept source units, such as `skillset release apply plugin:tools --yes`, and release only their pending changes. The others stay pending with the versions a full release would give them. A change with scopes on both sides stops the release, and problems outside the selection are warnings.
- a5bd906: Breaking: resolve `--since` to a commit before reading its files, and report a value that names no commit as an unknown Git ref. A tree such as `HEAD^{tree}` is no longer accepted; pass a commit, branch, or tag instead. A commit-message search such as `:/fix the build` still works.
- a5bd906: Breaking: `skillset restore` reads only the local snapshot store. A store that holds Git settings or files Skillset does not write, such as a remote, is reported as corrupt or unavailable and is not opened. New snapshots no longer copy the user's Git template. If an older snapshot is reported because your template added a setting, remove that setting from `.skillset/snapshots/<backup-id>/git/config`.

### Patch Changes

- e265410: The adoption report now has a Behavior section after its summary that counts what adoption normalized, preserved, lost, could not support, and left for a decision, drawn from the import normalizations, review findings, render results and preserved body tokens it already lists. Adoption receipts keep the five totals in an optional `behavior` payload field, and `skillset report show` prints them; older receipts render unchanged.
- 51277ee: Repository adoption now records `adopt.manifest-scope-changed`, an error-severity finding, when a native Claude plugin holds skills that neither the default `skills/` scan nor its manifest `skills` entries reach and the generated package would ship them, or would leave out a skill Claude loads.
- f6e897c: Adoption reports two more kinds of plugin file reference instead of saying nothing:

  - A package path built at run time, such as `${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js`, becomes an `adopt.runtime-reference-dynamic` warning. No dependency is inferred from the path; accept the finding once every file it can name ships.
  - A reference to a file that import renamed, such as a hook that reads `${CLAUDE_PLUGIN_ROOT}/LICENSE` after import renamed the notice to `LICENSE.txt`, becomes an `adopt.runtime-reference-omitted` error whose message names the new file.

- 16f7562: Repository adoption now records `adopt.runtime-reference-omitted`, an error-severity finding, when a shipped plugin file such as a hook script names another imported file that the generated package leaves out.
- ca2cc97: `skillset lookup locations codex-cli` now lists the marketplace catalogs Codex 0.154.0 reads: the first of `.agents/plugins/marketplace.json`, `.agents/plugins/api_marketplace.json`, `.claude-plugin/marketplace.json` and `.cursor-plugin/marketplace.json` found under the home directory, the working directory, and (when the working directory has none) its Git root.
- 287a4c3: Run background `skillset test` workers from the compiled binary. The worker restart passed the embedded entry path as a command argument, so background runs stayed queued.
- 45fae88: `skillset lookup locations cursor-ide` now says why the Cursor marketplace catalog location stays unknown: Cursor documents `.cursor-plugin/marketplace.json` only as the catalog a repository publishes for a GitHub-imported team marketplace, not as a file it reads locally.
- 47e7d4c: Record Cursor's user and project `hooks.json` files as verified runtime-hook locations. `skillset hooks print --agent-runtime --target cursor` still refuses, now because Cursor's hook file shape differs from the suggested snippet rather than because the destination is unknown.
- b529837: Skills and plugins can ship a file named `skillset.lock`, for example as a sample. Skillset copies it byte for byte instead of reading it as one of its own locks, in `build`, `check`, `update`, `resolve`, `reconcile` and `dev`. `skillset resolve` also leaves a conflicted `skillset.lock` in a nested workspace or a test fixture for you to merge. Before, it kept one side and staged it.

  Two source layouts that never worked properly now stop the build with an error that names the file:

  - A name with a backslash, such as `rules/a\b.md`. It was recorded under a path that did not match the file on disk. Rename it, and delete the generated copies with the old name, because the old lock can't find them. Files in `node_modules` don't count.
  - A project island file that lands where Skillset keeps a lock, such as `_claude/skills/skillset.lock`, or inside a directory with that name. The next build failed on it. Move or rename it.

- e8640b2: Import now refuses, before claiming any destination, a skill whose `evals/evals.json` does not match Skillset's portable eval declaration. Before, such a plugin or skill was imported and then failed the first build.
- ca623e3: Keep the automatic SessionStart hooks when `skillset move` or `skillset rename` writes in a repository that ignores its skill roots. The disposable copy they compile in has no Git repository, so the hooks were taken out and the output was stale after the write.
- a349ee9: `skillset lookup hooks --events` now shows the documented input and output fields of Cursor's agent hooks, and says which Cursor input fields are required.
- d0a026f: A scope may now set `skillset.license` to a license id and keep its own `LICENSE.txt`. The file ships as the notice and the id fills the manifest `license` field. Import and adoption no longer refuse a plugin or Agent Skill whose manifest names a license id and also bundles license text; only `license: none` beside a bundled notice still fails.
- e24ce00: List the subcommands in `--help` for commands that also run on their own: `skillset trial`, `skillset lookup`, and `skillset test`. Fix the wording of a refactor plan that moves one companion file.
- 3a40d13: Marketplace catalog lock entries no longer hash the time a change event ran, so adopting or refreshing the same source gives the same lock. Existing locks with a marketplace entry show its source hash as stale once; rebuild to refresh it.
- fb11dc1: Importing a native plugin with an `agents/` directory now moves it to the plugin's `subagents/` source instead of copying it to the retired location, where the build refused it. Agent files still ship in the bundle's `agents/` directory; CRLF line endings in agent Markdown become LF, and an agent containing `{{` template syntax is refused before the plugin is claimed. The move is recorded as a `native.agents-path` normalization.
- 5116800: Keep nested plugin source paths and generated file hashes stable across Windows and POSIX checkouts while preserving executable changes and literal POSIX filenames.
- 0a74d61: Make `release apply` safe to run again after a run that ended before it finished. A change entry the recorded release already names is no longer released a second time; the rerun writes any history, state or release record the first run did not reach, removes its pending file and rebuilds generated output. Ctrl-C during `release apply` now restores the pending entries and their records.
- f231e19: `skillset release apply` updates the changelogs inside generated plugin packages in the same run. Before, `skillset check` reported them as missing or stale until the next build.
- ca623e3: Remove every directory a source write empties. A skill with two or more companion directories used to leave its own empty directory behind, in source and in generated output, when `skillset promote` moved its files out. A directory that still holds anything is left alone.
- 23e3346: Adoption no longer reports a file that a nested hook or script mentions with a bare or `./` path as a missing plugin dependency, unless that file also uses a plugin-root variable such as `$CLAUDE_PLUGIN_ROOT`. Hooks and scripts run in the user's project, so a prompt that mentions `AGENTS.md` names the user's file.
- a5bd906: Make the published JSON Schemas reject what a build already rejects, so editors flag it earlier. The skill schema rejects unknown or wrongly typed `tools` keys. The skill, agent, and plugin schemas reject empty hook attachment lists and attachment objects without `hook`. Text that is only spaces is rejected in `tools` policies, hook attachments, and the assertions of a test declaration.

## 0.34.0

### Patch Changes

- 1d251da: Stage nested adoption destinations correctly on POSIX when a directory name starts with two dots and a literal backslash.

  Keep nested plugins separate during adoption on Windows, including when the repository root is itself a plugin.

  Use the shared filesystem boundary check for transaction cleanup while preserving case-sensitive move identities.

- c0d02f6: Reject non-portable backslash names when discovering, comparing and staging plugin sources on macOS and Linux. This keeps literal filenames distinct from nested paths, matching the existing direct import check.
- 0ac6511: Refuse new adoptions before any write when either skill or plugin coalescing would retain more than 200 decisions. Existing receipts remain readable, and accepted reports continue to retain every decision in JSON and Markdown without truncation. Explain that `--adopt` can reduce selected skill candidates but cannot exclude managed plugins, which require isolated smaller survey workspaces.
- 67d2e87: Keep change status comparisons inside the temporary Git snapshot. Legacy layout migration now refuses symbolic links in paths it would rewrite, move or remove.
- fc0b197: Check the pinned Cursor plugin format before preserving a distinct keyword list during adoption. If that format cannot carry the list, report the metadata conflict before writing.
- d22df4a: Record Claude Code's `DirectoryAdded`, `Interrupt`, `PreModelSwitch`, `PostModelSwitch` and `PreSkillShellCommand` events in the hooks legend. Use each event's documented matchers and handler types when checking plugin hooks. Report skill- and agent-local pre-command hooks that cannot guard every injected command, and shared interrupt filters that Codex ignores.
- ea25c4d: Distinguish shared, local and user Claude Code hook locations in lookup. Read project SessionStart paths and local hook suggestions from the same provider evidence while preserving their separate destinations.
- 0252f2f: Support native Codex plugin hooks that call an MCP tool. Validate the handler fields for each event and keep `SessionEnd` command-only. Emit adaptive status text on the Claude and Codex handlers that display it. The shared schema and compiler now reject misplaced group-level `statusMessage`. Move it into each affected handler in native files.
- 1f34aaf: Keep `reconcile --use output` source writes and failure rollback inside the workspace, and preserve source edits made concurrently with reconciliation.
- 2fa341b: Present `skillset diff` as a path-level output plan with authority labels for new output, source-ahead changes, output-side changes, and unmanaged collisions.
- 9b6950d: Show the first build before checking generated output in the installation instructions. Use a fictional Linear group in the change-entry example.
- 92ce6ea: Refuse an adoption destination that follows a symbolic link before copying source files or initializing a new Git repository.
- f89cd48: Keep document variables, partials and foreign templates distinct during preprocessing. A sibling file cannot hide a reserved variable, and missing fields report the original token and source path. Paired Mustache and Handlebars section tags in Markdown stay literal during import and build while Skillset still validates the references inside them.

  Treat Cursor `.mdc` rules as Markdown. Track project-agent dependencies using the enabled outputs and effective prompts so an unused partial no longer causes a false change or a missing-file error.

- 51a5285: Show the provider default and the file Skillset generates in a shared plugin package for manifest, MCP and native plugin hook lookups. Include both paths in JSON, human output and the bundled comparison.
- cbf5e65: Preserve user settings when a project hook root changes only in capitalization. Update the hook once on case-insensitive filesystems and remove only the owned hook from the previous settings file on case-sensitive filesystems.

  On Windows, match rendered files to their lock paths so a rebuild keeps unrelated skills and preserves the recorded mode when returning settings to an authored file.

- a3ca6da: Keep an existing report artifact directory intact even when it appears just as the export finishes. Report an error if the filesystem cannot publish the directory without replacing another entry.
- c34bc73: Refresh the Cursor and Agent Skills validators used to check generated plugins and skills. Cursor now checks that the manifest versions in a shared plugin agree. Generated files and lock formats stay unchanged.
- 12cad0b: Anchor registry test evidence to exact static declarations and correct the render-result evidence descriptions.
- c96a67c: Preserve a shipped skill's identity across `skillset rename`, including release history, pending change evidence, distribution and internal-use selectors, and the append-only `source.moved` lifecycle event. Refuse retired-name history collisions and live renames that would detach a paired draft.
- 21170ca: Route omitted results to their resolved skill roots and check declared provider roles before interpreting paths, including relocated project-native agents and Cursor rules. An unrelated folder named `skills` or `agents` can no longer claim output just because its name matches.
- 3ea0edf: Share the defaults surface vocabulary and retired-key diagnostics across Schema, Workbench, and Core. Generated workspace and plugin schemas now reject unknown defaults surfaces and malformed defaults maps while retaining feature-specific nested option handling.
- a2dbf94: Keep one skill file and all compatible provider consumers when a plugin has no supported Agent Plugins baseline. Only a plugin lock that needs this shared ownership uses schema v6. Upgrade all readers before enabling the second provider. Other locks continue to use v5, and earlier lock formats keep their existing read and recovery rules.
- a17cfd1: Preserve a Windows command processor path containing spaces and keep commas, semicolons and equals signs inside individual arguments passed to batch hook runners.

## 0.33.0

### Patch Changes

- 4c72bcb: Record the Codex hook events `SessionEnd`, `Interrupt`, `PreModelRequest` and `PostModelRequest`, the `fork` session start source, and the hook schemas at a newer Codex revision. The hooks legend in `@skillset/legend` gains the same events.
- 12b0c4c: The hook data that `@skillset/legend` ships is now called the hooks legend. The exported type is `HooksLegend` (was `HookCatalog`), and the schema title and package description use the new name. Two activation messages now say "recorded evidence" and "provider inspector" where they said "registry". The schema ID `skillset.registry.hooks@1` is unchanged.
- fae9071: Lint messages for skill description length say providers enforce the 1024-character limit, where they said harnesses.

## 0.32.1

### Patch Changes

- 3853789: Build Skillset with patched Bun 1.4.5. The JavaScript CLI still supports Bun 1.4.0 and newer.

## 0.32.0

### Minor Changes

- 4a635c0: Show formatter ignore suggestions in init and adoption plans without modifying formatter configuration.
- c28cc63: Retain unmanaged root AGENTS.md as literal authored guidance during setup and first build, persist workspace.nativeAgents, and derive other guidance without claiming or writing the authored root. Reject competing root sources, preserve managed ownership and unrelated collisions, and bind native discovery inputs to transactional writes.
- 4a635c0: Preprocess emitted nested skill Markdown and copied Markdown resources with per-file byte-preserving opt-outs, shared copy planning, relative links, cycle detection, and a four-hop limit. Lift explicit plugin subagent, hook-command, and script references into package-local shared files, reject authored/lifted collisions, and report advisory copied-resource and shared rule-import sizes.
- 462eb70: Define the shared versioned workspace migration-state contract, with typed inline and sidecar flags, stable identity reconciliation, explicit review decisions, and guarded ledger persistence. Keep review-state hashes independent of package-facing source inventory and share structural diagnostics with Workbench. This foundation does not yet add migration CLI commands or inline marker processing.
- 4a635c0: Expand wildcard rule directory scopes into concrete instruction destinations and mirrored provider globs, with explicit no-match and scope-fidelity diagnostics.

### Patch Changes

- 4a635c0: Make generated adaptive-hook schemas require a strategy for present context objects and a non-empty environment list for inline context, matching existing runtime validation. Apply the same contract to nullable provider overrides.
- 4a635c0: Require a non-blank command or script in generated adaptive-hook run schemas, including complete provider run overrides, matching existing source validation. Preserve source-level acceptance of both handlers for later render-policy diagnostics.
- 4a635c0: Align adaptive-hook JSON Schema with existing validation: a provider override must belong to an explicitly supplied providers list.
- 4a635c0: Align generated hook script and working-directory schemas with existing lexical path validation, sharing the grammar with runtime diagnostics.
- 462eb70: Preserve additional Claude plugin hook files, inline declarations, and mixed arrays during native import. Keep emitted paths and source provenance, record per-location review findings, and reject unsafe ownership or path collisions before claiming the destination.
- 462eb70: Record ambiguous imported skill-body constructs as durable migration findings, add safe ledger-owned source locators transactionally, and expose review codes and recording failures in adoption reports without changing generated body text.
- 3693968: Report every live unmanaged collision during adoption and retain cutover steps in stored reports. Count actual isolated build writes and preserve root and project Claude guidance for agent-guided synthesis instead of importing it as an ordinary rule.
- 462eb70: Reject native Claude plugin imports whose additional hook declarations would be dropped while synthesizing source configuration, preserving original files and leaving the destination unclaimed.
- 462eb70: Preserve raw imported argument tokens instead of silently wrapping them as Skillset placeholders. Record recognized tokens as durable review findings and retain explicit authored placeholder syntax without inferring provider runtime equivalence.
- 415a8e3: Describe report-only adoption preview matches as preserved for review, retaining each construct's explanation without implying every match is an unsupported Codex feature.
- 0737058: Keep adoption receipts saved by earlier releases readable in `report show`, recommend live writes only after every adoption phase succeeds, and retain collision filenames that contain spaces instead of failing the receipt.
- 462eb70: Prevent adoption previews from granting whole-document dialect opt-in, and reject native tool policies that would silently add allowed-tools to the shared Agent Skills baseline.
- 80037cb: Reject malformed and unknown Agent Plugins author members during output conformance while preserving optional author names.
- 462eb70: Record Agent Plugins skill-field and package-file normalization evidence in import/adoption reports and immutable receipts without storing source values or claiming provider runtime fidelity.
- 462eb70: Correct public guidance for native root AGENTS ownership, preprocessing in Markdown code, uncovered plugin components, Claude MCP policy limits, and effective manifest identity.
- 462eb70: Record actual author contributions during plugin import, including native shorthand conversion, complementary provider fields, Codex developer-name fallback, and Agent Plugins author copying. Retain value-free observations in adoption and immutable receipts without inventing assignments for malformed or unselected inputs.
- 4a635c0: Keep backticks inside URI and email autolinks from opening false code spans that suppress subsequent shared references, while preserving code-span delimiter precedence.
- 880bb08: Preserve operational failures during independent output-baseline inspection. Continue recovering baseline evidence from malformed configuration and corrupt locks, but report unreadable config, locks, and managed output instead of silently treating them as absent evidence.
- e463a39: Give the Bun distribution its own install and runtime guidance, and add native package project links and consistent npm platform labels.
- 4a635c0: Verify complete generated plugin package ownership during adoption while retaining unowned sibling candidates and canonical source explanations.
- 4a635c0: Use shared Markdown code boundaries for Workbench template-placeholder diagnostics, avoiding false warnings inside nested fences and multiline code spans while preserving source positions.

  Reject backticks in backtick-fence info strings so active content is not incorrectly hidden as code.

- 462eb70: Validate managed Claude agent skill references against effective invocation policy and reject preloads that Claude cannot load. Derive plugin skill reference namespaces from the effective emitted Claude manifest name, preserving explicit native references and other-provider behavior.
- 4a635c0: Validate inline Claude hook event maps and all five native handler schemas in standalone manifests and marketplace entries. Preserve standalone misplaced-guard observations while keeping compiler render-capability rules separate from native input validation.
- 4a635c0: Pin Claude project instruction locations in the provider registry and consume them in conservative filename recognition and init guidance surveys.
- 4a635c0: Recognize the pinned Claude marketplace binaries field without imposing unsupported input-type restrictions or claiming normalization fidelity.
- 462eb70: Reject unbound portable per-server MCP policy when rendering Claude instead of emitting rules whose native server identity or matching scope may differ. Preserve global MCP denial, explicitly authored native rules and other providers' metadata. Empty MCP maps now produce no realization entry.
- 4a635c0: Report misplaced guarding hooks in standalone Claude manifests using the pinned preflight scan boundaries, while preserving marketplace and inline-hook validation behavior.
- 462eb70: Reject canonical named prompt-argument markers when rendering Claude output instead of emitting an unqualified `$ARGUMENTS.name` spelling. Keep whole and indexed Claude substitutions, portable markers, literal escapes and preprocessing opt-out behavior unchanged.
- 462eb70: Keep eligible Claude-native plugin hooks inside their provider source island while preserving emitted hook and script paths. Prevent Cursor fallback discovery from loading another provider's native hook file, and report scoping evidence without claiming arbitrary command portability.

  Honor the existing plugin preprocessing opt-out for structured native files, including baseline inventory and provenance hashes, so imported runtime literals remain unchanged. Provider ownership checks inspect all copied native manifests independently of diagnostic selection.

- 6b0a69a: Report Claude's `notification_type` payload field in `skillset lookup hooks` instead of the incorrect `type` field.
- 4a635c0: Validate relative JSON hook references and indexed hook array elements consistently in standalone Claude plugin manifests and marketplace entries.
- af06ba9: Exclude every registered provider runtime root from deterministic projection copies, including stale Cursor state when Cursor is disabled.
- 4a635c0: Document the explicit Claude pre-edit command and its ownership, warning, and installation boundaries in the public skill command reference.
- abfe213: Report formatter-only generated differences separately in check summaries and CI reports, without counting them as target-side edits or provider-format updates. Preserve semantic edit diagnostics and existing repair safeguards.
- 4a635c0: Classify malformed restore backup IDs, explicit import names, and normalized create names as CLI usage errors before performing operations.
- 4a635c0: Include companion contents and executable modes in the source hash of their coalesced Agent Plugins and Codex package owner.
- 4a635c0: Support Codex apply_patch PreToolUse inputs in the generated-edit guard, using the same verified ownership and block-default/warn policy as Claude. Check all local patch paths and both rename endpoints without executing the patch.
- 4a635c0: Validate legacy Codex interface member types and URL alias conflicts while preserving nullable strings and tolerant default prompts.
- f762164: Suggest a valid non-empty compile.targets array for unsupported target entries while retaining boolean/object guidance for provider overrides.
- 4a635c0: Report source guidance for every managed output in Codex patch warning mode, while retaining whole-patch denial as soon as one managed edit is verified.
- 4759987: Use current generated lock ownership to keep copied skill resources out of primary-skill conformance checks, preserving shared roles and failing explicitly on inconsistent supplied ownership.
- 462eb70: Preserve differing Cursor discovery keywords in a native manifest boundary when explicit Claude and Codex keyword lists agree. Keep the shared list unchanged, retain ordered native values and report the scoped assignment without claiming equivalent discovery semantics.
- 4a635c0: Validate Cursor marketplace metadata descriptions while preserving arbitrary metadata extensions.
- 4a635c0: Require a planned descendant for directory-shaped Markdown links, so an emitted file cannot satisfy a link with a trailing slash or directory dot segment.
- 880bb08: Retain original graph and output inspection failures in an internal doctor observation result so status can distinguish command failure from workspace findings. Keep the public doctor report unchanged.
- 4a635c0: Respect configured marketplace output metadata when suggesting formatter exclusions and inspecting generated locks.
- 4759987: Report paths narrowing loss for adaptive RULES.md front pages rendered as repository-wide AGENTS.md, while preserving literal native root guidance.
- 4a635c0: Add explicit preview/apply/remove setup for Claude and local Codex generated-edit hooks in project or user configuration, preserving unrelated settings and verifying recorded ownership.
- 3693968: Explain native root guidance and reviewed Claude-to-RULES adoption in onboarding and the generated public skill. Correct provider coverage guidance and distinguish isolated review from live collision cutover.
- 4a635c0: Validate new hook event names before resolving the attachment owner, so invalid events consistently report a usage error even when the owner is missing.
- 880bb08: Preserve hook source I/O failures instead of reporting them as invalid JSON or missing scripts, and retain causes on deliberate hook diagnostics.
- 855efa9: Report hook spawn ENOENT as a missing executable, interpreter, or working-directory possibility rather than always claiming the command is absent. Preserve exit 127 and advisory-hook handling.
- 462eb70: Record scoped capability-crosswalk candidate assessments in import/adoption reports, immutable receipts and durable native-field/hook findings. Distinguish unknown source, absent capabilities/judgments, stale authority and out-of-scope judgments without promoting native input to canonical or runtime equivalence.
- 462eb70: Preserve imported skill frontmatter within its declared provider boundary and record per-field review evidence without claiming unknown semantics are portable. Reject incompatible provider fields in shared plugin output.

  Imports without field ownership retain their values with a source-only `skillset.unresolved_frontmatter` marker and durable sidecar findings. Projection remains blocked until ownership and review are resolved, even under permissive destination policies. Report preserved partial imports when finding persistence fails.

- 462eb70: Record MCP import normalizations with precise locations, operation codes, and pinned evidence references. Carry the complete value-free observations through adoption and immutable receipts, including committed partial imports, without claiming runtime equivalence. Existing report receipts remain valid without the optional observations field.
- 462eb70: Report imported non-string metadata as an Agent Skills compatibility finding while preserving canonical metadata and original files. Repository adoption records field-specific sidecar evidence before building, including on partial imports, without inferring provider ownership or output success.
- 462eb70: Restrict imported origin metadata to primary skills discovered by the compiler. Preserve opaque hook templates and nested resource companions named SKILL.md without parsing or rewriting their bytes, while retaining provenance for real skills and native hook findings.
- 4a635c0: Reuse the Core slug predicate for import native-name selection so it stays aligned with explicit import name validation.
- 880bb08: Make completed workspace status inspections informational: show a conclusion and safe next action first, return zero for observed drift and blockers, and report readiness in `data.conclusion`. Unknown inspection failures remain nonzero. Remove global registry counts from status and show repository-local pending change-entry facts without claiming release readiness. The legacy status `data.ok` field is replaced by `data.conclusion.ready`; the public Core doctor report is unchanged.

  Preserve corrupt output-lock diagnostics when source is empty and scope suggested commands to the inspected workspace with shell-safe root arguments.

- 4759987: Allow standards-only workspaces containing root or scoped Agent Instructions to build, diff, and verify without enabling a provider. Respect project scope and keep workspace ownership limited to generated files.
- 462eb70: Recognize valid draft, internal-use, settings ownership and legacy source-inventory fields when checking lock provenance. Source-driven rebuilds no longer misclassify untouched locks as edits or create unnecessary backups; unknown fields and invalid provenance retain recovery protection.
- 4a635c0: Avoid an argument-limit crash when scanning Markdown lines with many backtick runs.
- 4a635c0: Explain the configured wait and long-running release/lifecycle operations when a change-ledger lock times out, with guidance to rerun after the ongoing operation finishes.
- 4a635c0: Validate known legacy skillset.presentation field types in shared schemas and source checks, including malformed aliases shadowed by canonical listing or earlier aliases. Preserve unknown extension keys, valid alias precedence, and accepted blank strings and empty string arrays.
- 4a635c0: Recheck the owned change-ledger lease immediately before draft, move, and promote create their pending event file, rolling back the operation if ownership was lost.
- 462eb70: Remove unsupported remote acquisition from internal adoption entry points. Missing sources and non-directory inputs now fail before cloning; existing local adoption and destination-copy workflows retain local provenance.
- 462eb70: Retain manifest name, identity remapping, and description assignments as value-free import and adoption observations. Include provider and Agent Plugins source pointers in immutable receipts without claiming runtime fidelity; existing canonical configurations do not produce synthesized-manifest observations.
- 462eb70: Qualify direct Claude manifest name and description normalization only after a successful same-provider isolated build proves exact source, canonical and output equality under current scoped evidence. Retain field-level output and authority evidence in adoption receipts while leaving unrelated conversions and runtime fidelity unknown.
- 462eb70: Record selected portable manifest metadata and provider listing assignments in import/adoption evidence and immutable receipts. Preserve current precedence, conflicts, fallbacks, and Agent Plugins behavior while excluding raw values and recording distinct output pointers for repeated use of one input.
- 462eb70: Record marketplace adoption assignments in structured reports and immutable receipts, including selected description and ownership fields, catalog identity, derived target selection and plugin-entry membership. Preserve existing selection behavior and source values while avoiding claims that absent or ignored fields were copied.
- 4a635c0: Refuse marketplace update transactions through symlinked output parents or leaves before staging or changing catalog and lock files. Preserve guarded installation and rollback within the workspace.
- 462eb70: Report omitted remote marketplace interface assets as lossy render results instead of claiming an unqualified native projection. Default builds block before writes; explicit soft policies retain warnings and lock provenance. Inherited plugin interface values and catalog overrides retain source attribution, while local assets and unselected output remain unaffected.
- 462eb70: Record review findings when an imported native Cursor MCP declaration references a verified original local Node script candidate that is absent from the selected generated package. Preserve runtime uncertainty, original files, and truthful phase reporting if post-render finding persistence fails.
- 880bb08: Distinguish malformed MCP source and missing declared support paths from operational failures. Preserve filesystem and unexpected parser failures and retain typed source-validation causes through existing MCP diagnostics.
- 462eb70: Reject impossible calendar dates and times in migration review decisions while retaining canonical UTC millisecond timestamps.
- 897c25c: Create identity-minimal source scaffolds without invented trigger or workflow prose, and direct authors to complete content before building. Keep unfinished project agents from blocking unrelated skill, rule, and hook scaffolding. The guided hook picker lists only project agents with a description and body.
- 462eb70: Persist native hook review findings alongside Markdown findings in one preimage-bound adoption transaction, preserve native JSON bytes, and show review requirements in reports and receipts.
- 462eb70: Stop claiming lossless native-hook adaptation from structural compatibility alone, and honor explicitly selected providers in hook import diagnostics. Preserve native hook bytes while reporting unverified command semantics.
- f762164: Include declared native root AGENTS.md edits, additions, and deletions in runtime hook source gates, and report ownership configuration inspection failures rather than silently skipping checks.
- 462eb70: Preserve lone native plugin license notices through canonical file naming and record the conversion. Reject ambiguous filename, nonregular-file, and metadata-plus-notice inputs before claiming synthesized source rather than silently dropping or replacing authored text. Existing canonical license precedence remains unchanged.
- f762164: Warn about unmarked rename references in authored native root AGENTS.md while preserving its bytes and excluding generated root guidance from authored-source warnings.
- 462eb70: Fence authored root AGENTS.md throughout source rename and move transactions. Concurrent guidance edits now refuse or roll back generated and source writes while preserving the author's edit.
- 462eb70: Resolve native configuration transaction preconditions relative to the workspace so directory aliases remain valid during builds and source mutation previews.
- 462eb70: Inspect nested primary plugin skills during import, preserve effective skill identities and field summaries, and avoid invented provider attribution. Reject shared invocation policies that would change another provider's default behavior.
- 4a635c0: Declare Agent Plugins conformance expectations for authored neutral README, assets, scripts, and source companions without claiming client discovery or execution.
- 80037cb: Return the normal unsupported-source diagnostic for inherited Claude marketplace source discriminator names such as constructor and **proto**, instead of throwing during conformance validation.
- 880bb08: Preserve operational package-support read failures instead of reducing them to mismatch warnings. Retain typed validation causes for support constraints, plugin dependencies, and source-origin diagnostics while keeping missing or malformed package JSON under the existing mismatch policy.
- 880bb08: Retain typed validation causes for invalid plugin feature sources and repository pointers, while preserving operational path and filesystem failures. Distinguish deliberate lexical containment rejection from unexpected path-helper errors without changing containment rules.
- 462eb70: Render source-backed plugin hook scripts with documented provider root variables and shell-safe paths, including shared Claude/Codex hook output and Cursor plugin roots.
- 4a635c0: Validate consumed skillset.outputs.plugins maps and provider path strings instead of silently using default paths for malformed values. Preserve existing extension keys and fixed shared-package placement restrictions.
- 80037cb: Qualify Claude marketplace archive-digest and command-source limits with versioned static parser evidence. Detect drift from the pinned validation artifact and keep static inspection distinct from runtime acceptance.
- 880bb08: Preserve the exact failure thrown by preprocessing callbacks through nested partial expansion, rather than relabeling callback failures as authored reference errors.
- 4a635c0: Avoid rescanning earlier Markdown code ranges for every preprocessing reference by advancing one source-ordered cursor. Preserve protected references, callback ordering, and existing Markdown parsing behavior.
- 880bb08: Distinguish deliberate preprocessing source rejections from filesystem and internal failures. Preserve nested source diagnostic causes, propagate operational failures unchanged, and retain serialization failure causes without treating arbitrary serializer exceptions as invalid source.
- 462eb70: Preserve custom Claude hook resource directories and opaque Markdown companions during import. Reject automatic relocation of plugin roots and managed component trees.

  Plugin provider blocks now accept an explicit `opaque` directory list for byte-for-byte native resource copies. Existing authored Markdown behavior is unchanged unless opted in; missing or invalid copy directories fail validation.

- 462eb70: Preserve an existing workspace marketplace catalog when an adopted Claude catalog has the same name, and report the conflict without recording assignments that were not made.
- 462eb70: Preserve a native marketplace owner whose attribution differs from the workspace author, report explicit owner conflicts and malformed ignored entries, and retain a value-free marketplace-warning code in adoption receipts.
- 462eb70: Preserve resource-link examples inside code, HTML comments and escaped brackets, and keep undeclared-resource and plugin-script diagnostics aligned with those literal contexts.
- 462eb70: Reject source moves and renames before writing when they would rebind an adaptive hook attachment to a different definition, including carried or unmoved drafts and provider-filtered attachments.
- 4759987: Record each rendered skill primary path explicitly in generated lock provenance so nested SKILL.md resources cannot replace it. Preserve auxiliary-only Codex lock anchors.
- 4a635c0: Persist omitted project-copy and unhydrated hook/component results only in their owning skill-root lock, avoiding duplicate provenance in workspace and plugin locks.
- 4a635c0: Share project-copy allocation and support classification across rendering and provenance, and omit unsupported Codex copies from status inventory. Clarify collision diagnostics and draft naming and soft-policy documentation.
- dcfb926: Rename the public skill to `skillset`, clarify reusable-artifact and cross-provider trigger boundaries, and update generated-output repair guidance to the new identity.
- 80037cb: Qualify the pinned marketplace metadata-key and rename-value validator evidence while retaining unmatched entry-field authority as unresolved.
- 80037cb: Qualify marketplace entry-name evidence against the pinned static strict-validator warning path, keeping it distinct from schema predicates and runtime acceptance.
- 4a635c0: Inspect empty generated skill roots before adoption, preserving missing-claim refusal while allowing unrelated skills to import. Clarify canonical adoption guidance.
- 4a635c0: Correct the public skill reference for status exit behavior and incomplete automatic hook observations.
- 4a635c0: Keep explicit references active inside raw HTML blocks instead of misclassifying their backticks or apparent fences as Markdown code. Preserve actual code spans and fences, including raw newline offsets.
- 4a635c0: Verify current managed skill copies per unit during adoption, preserving their authored source and retaining unmanaged siblings as import candidates. Refuse incomplete or changed ownership before writes.
- 4a635c0: Add an explicit Claude pre-tool-use command that denies verified generated-file Edit/Write requests by default and supports advisory warning mode. Unknown or incomplete ownership yields no decision; hook installation remains explicit.
- 880bb08: Recover release state from the ledger only for detected cache corruption. Preserve cache-read failures and unexpected internal errors instead of silently discarding them when ledger-derived state is available.
- 4a635c0: Reject explicit blank release amend reasons as CLI usage errors before reading release state. Empty file or stdin content retains its existing operation-failure classification.
- f762164: Use the locally recorded origin/HEAD merge base before main fallbacks so implicit change status detects committed source changes on repositories with other default branch names.
- af06ba9: Resolve skill activation and eval output probes from completed build evidence instead of source directory names, preserving target and source ownership for flattened skills and project-use copies.
- 4a635c0: Requalify Claude manifest identity evidence after import naming adopted the shared Core slug predicate, and track that predicate as an explicit evidence dependency.
- af06ba9: Preserve selected test source units by resolved source path, including grouped and name-mismatched skills. Prune canonical subagents and every provider source island after managed-file staging.
- a3bfb44: Select rule-owned Agent Instructions by project ownership even beneath plugin or skill output roots, keeping scoped files and their workspace lock together across build, diff, verification, and authoring inspection.
- 880bb08: Identify explicit native guidance, rule declaration, dialect, and source-frontmatter schema rejections as input validation errors. Preserve existing diagnostics and keep filesystem and schema-engine failures distinct.
- b379686: Prevent Claude and Cursor prompt runs from reporting a broken pipe when the provider closes stdin early. Send their prompts only as command-line arguments and keep sending Codex prompts on stdin.
- 462eb70: Apply existing credential and sentinel redaction to decoded JSON Pointer segments in normalization receipts, and reject saved bundles whose encoded pointers conceal recognized sensitive content. Preserve ordinary locator precision. Report MCP JSON formatting changes separately from transport or placeholder conversions.
- 4a635c0: Validate Claude command-map entries consistently in standalone plugin manifests and marketplace entries against the pinned shared parser schema, including source/content selection and known field types.
- 4a635c0: Validate shared Claude component references consistently in standalone manifests and marketplace entries, including root skill references.
- 4a635c0: Validate Claude dependency entries consistently in standalone and marketplace manifests. Follow the pinned input grammar and accept extra object fields without inventing version restrictions.
- 4a635c0: Validate all five Claude experimental manifest fields in standalone and marketplace manifests, including syntax-highlighting language declarations.
- 4a635c0: Validate Claude LSP declarations consistently in standalone and marketplace manifests, including strict nested fields and pinned command and extension constraints.
- 4a635c0: Validate Claude MCP references and inline transport fields consistently across standalone and marketplace manifests using the pinned parser forms. Correct marketplace restrictions on supported variants, unknown fields, and OAuth URL syntax.
- 4a635c0: Validate Claude monitor records consistently in standalone and marketplace manifests, including experimental monitors, unique names and nonempty invocation suffixes.
- 4a635c0: Validate Claude user configuration and channels consistently in standalone and marketplace manifests, preserving the pinned distinction between root identifier keys and arbitrary channel configuration keys.
- 4a635c0: Share parser usage-error command binding while preserving specific report command diagnostics and existing error classification.
- 4759987: Use shared fixed output-root declarations for Claude rules and standard skill/plugin projections so graph ownership, rendering and locks stay aligned without changing generated paths.
- 4759987: Validate every applicable role of shared generated output, preserving provider diagnostics independently of render-result order and counting each checked file once.
- af06ba9: Audit current shared plugin manifests and match generated skill versions to their canonical source scope, preserving plugin child release authority for grouped skills and project-use copies.
- 4a635c0: Align skill frontmatter schemas and shared validation with the existing top-level name/version contract, preserving editor guidance and removing duplicate consumer checks.
- e0795ea: `skillset status --activation` keeps the completed status report when the activation render cannot finish, such as an authored settings island that conflicts with an unmanaged live file, and records the activation as skipped with the reason instead of failing the command. The bundled public skill again documents that completed status observations exit zero, and its Windows preflight no longer qualifies a shadowing alias or lets a batch shim resolve a runtime from the inspected repository.
- 880bb08: Keep status from launching Git outside its workspace read boundary. Automatic session-hook placement is reported as an incomplete output observation instead of guessing its ignore decision; explicit on/off behavior is unchanged.
- 6af06a0: `skillset status` no longer fails its inspection on workspaces that use automatic session-hook placement. Inside the workspace read boundary it replays the placement the last build recorded in the lock instead of asking Git, so default workspaces get a completed observation and `status --activation` runs.
- 276f37b: `skillset status` now reports destination-policy render blockers as completed blocked observations (exit 0) and says when a requested `--activation` inspection was skipped, names a shell-quoted managed path in its reconcile next action only when one path changed (otherwise it recommends `skillset check`), and still surfaces a corrupt scoped Claude rules lock when no source remains. `doctorSkillset` keeps an unreadable workspace config as a build error in its report instead of rejecting. Plugin dependency ranges accept prerelease versions again; `supports` constraints still reject them.
- c878c79: `skillset status --activation` now gives a skip reason that covers any failure to gather activation evidence, not only a render failure. The bundled Windows preflight qualifies the PowerShell script shim that bare `skillset` resolves to, so a package-manager install is no longer reported as unknown.
- 880bb08: Guard status's workspace file reads before following symbolic links, including source/config, release entries, licenses, and generated outputs. A symlink may select the workspace root; links beneath it are not followed during status inspection. Preserve ordinary reader behavior for other commands and retain a rejected read as command failure even when an intermediate optional reader catches it.
- 4a635c0: Keep expanded object and array JSON inside list and blockquote fenced code bodies, preserving continuation prefixes without copying literal code text or letting unclosed container fences mask later prose.
- 4a635c0: Fingerprint selected skill units during adoption instead of unrelated files in their collection root, while rechecking unit membership before writes.
- 4a635c0: Preserve explicit references inside fenced code nested in lists and blockquotes, without masking references after the container ends.
- 4a635c0: Discover the nearest bounded workspace from pre-edit hook event cwd when --root is omitted; preserve explicit root selection and fail open on uncertain discovery.
- 80037cb: Record Claude marketplace conformance inventories and qualified nested schema evidence in the provider registry. Detect evidence drift independently from schema refreshes while preserving existing conformance diagnostics and generated output.
- 880bb08: Distinguish deliberate config, YAML, and repository-reference validation failures from unexpected parser and dependency faults, preserving their causes.
- 880bb08: Preserve managed-lock failure kinds and causes, and propagate unexpected parser errors without labeling them corrupt lock data.
- 4759987: Report unclassified SKILL.md outputs explicitly instead of silently skipping them or inferring Claude validation. Classification issues carry no provider or standard attribution; known owned resources remain excluded.
- 80037cb: Reject duplicate Claude marketplace plugin names with diagnostics identifying the repeated entry and its first occurrence. Record the pinned static validator evidence separately from runtime acceptance.
- 4a635c0: Reject unresolved ordinary Markdown links and images in emitted skill primaries and deterministic plugin README/subagent files before writing outputs. Validate against each distribution's planned files rather than the source filesystem.
- 80037cb: Validate Claude marketplace archive headers and helper text/conditions using pinned static validator evidence, without expanding standalone plugin manifests or executing helpers. Binary-field fidelity remains unresolved.
- 462eb70: Reject unsupported prerelease support constraints and malformed build metadata instead of silently truncating version suffixes. Report unsupported or malformed observed package versions through the configured mismatch policy.
- c28cc63: Warn when a Codex override shadows authored native root guidance.
- 4a635c0: Reject malformed workspace changes.reason.minLength values instead of silently falling back to the default, and align generated schemas and editor diagnostics with the positive-integer policy.

## 0.31.1

### Patch Changes

- af5ae2e: Build Skillset with Bun 1.4.4 and verify the pinned Alpine toolchain on both Linux architectures. The Bun JavaScript distribution continues to support Bun 1.4.0 and newer.
- a91dd6c: Allow provider-only plugin components to build under the default policy. Record unavailable component destinations as uncovered in render results and locks while preserving supported provider output and failures for invalid carried content.

## 0.31.0

## 0.30.0

### Minor Changes

- 8b4fd6f: Generated `AGENTS.md` files now wrap each rule in an XML section with `source` and `applies_to` attributes when the file combines rules or one rule narrows with `paths:`, replacing the `<!-- source: … -->` boundary comments, which Claude strips. A lone rule without `paths:` and the `RULES.md` front page stay bare, and `CLAUDE.md` no longer carries a source comment. Builds warn when two rules reaching one `AGENTS.md` both carry a `## Code Review Rules` section.
- 28dc751: `skillset import` and `skillset adopt` now warn instead of failing when a provider's native plugin `author` cannot become canonical source (a scalar like `42`, `{}`, an email-only object, or an empty or non-string `name`). The raw value is kept on that provider's `<provider>.manifest.author` override so it doesn't disappear, and `skillset.author` still comes only from a readable author. The `unreadable-plugin-author` adopt diagnostic is now a warning, so adoption plans and writes go through. A later build can still fail the provider's manifest conformance if the kept value is invalid there.
- e02c52a: `skillset new hook` without `--attach` now writes a shared hook definition to `.skillset/hooks/` instead of failing. It prints how to attach the hook with `hooks.auto` in a plugin, skill, or project agent, since shared hooks render only where attached.
- f71bf5c: A rule's directory under `.skillset/rules/` is now its scope: `rules/<dir>/<topic>.md` renders `<dir>/AGENTS.md`, `rules/<topic>.md` is unscoped, and `paths:` narrows files within the scope relative to it. Claude and Cursor globs are derived from the scope, with the literal scope escaped for Claude. Destinations no longer depend on which files exist in the working tree.

  Wildcard scopes (`[.]`, `[...]`) render nothing and record an `unsupported` result until wildcard expansion lands. Codex `paths:` narrowing and unescaped Cursor punctuation are reported as `degraded` render results. Builds warn on an unmanaged `AGENTS.override.md` beside a generated `AGENTS.md`, on a `paths:` entry that repeats its scope directory, and on a scope directory that does not exist yet. Rule filenames may no longer contain `[` or `]`.

  Migration: a top-level rule that relied on `paths:` to reach a nested `AGENTS.md` now lands in the root `AGENTS.md`; move it under `rules/<dir>/` and make its `paths:` relative to that directory.

### Patch Changes

- 411d5c6: Correct CLI help: `check` lists `--isolated`, `create --root` describes the parent directory, `--include`, `--preset`, `--targets`, `--timeout-ms`, and `--lines` describe what they accept, `build --repair` shows `--yes`, `eval` has a command summary, `resolve` sits beside `reconcile`, `new` has examples, and the CI workflow header names both `create` and `init`.
- aa4fbe3: `skillset explain` no longer reports never-written outputs as `target state: sync`: it marks them `planned (not written)`, lists the render results blocking the build, prefers the writer of the exact path asked about (naming bundle files and their source), and limits feature support rows to targets enabled in `compile.targets`.
- e1abe4b: Recognize generated-output drift that `skillset build --yes` can repair on its own. When every drifted generated file differs from its source render only in whitespace or layout (equal parsed JSON, or Markdown with the same words, structure, frontmatter, and code), `skillset check` names a formatter as the likely cause and offers `skillset build` and `skillset build --yes` instead of reconcile or provider-format migration. Generated edits whose reconciliation is blocked only by each other are now one rebuildable set rather than a "cannot be rebuilt mechanically" manual-review deadlock.
- d32f038: `skillset init` now points at `skillset init --adopt all --yes` when it finds existing guidance to import, instead of suggesting a build that would collide with it.
- 05865de: `skillset init --include ci` now adds the CI workflow to an existing workspace instead of refusing because `.skillset/RULES.md` or another scaffold file was edited or came from `skillset create`.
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
- 061c0ef: `skillset init` and `skillset create` no longer scaffold empty `_claude/` and `_codex/` provider folders, and builds ignore `.gitkeep` placeholders in provider folders, so a fresh workspace no longer emits `.claude/.gitkeep` or `.codex/.gitkeep`.
- 21b36ba: Scaffolded `RULES.md` and `skillset new rule` placeholders now say "rules" instead of "repository instructions", `new rule` adds a commented `paths:` hint, and the `new agent --in` error points at `.skillset/subagents/`.
- 72b2ad6: The SessionStart stale-output hint now tells agents to preview with `npx skillset build`, write with `npx skillset build --yes`, and read the `use-skillset` skill, instead of naming a `skillset-help` skill that does not exist.
- 5969c05: Source move and pending-change fixes:

  - Releasing a reason after `skillset move` retires the old selector from the moved skill's own version instead of the workspace version, so a skill released at 1.2.3 no longer records its retirement as `0.1.0 -> 0.1.1`.
  - Moving a skill out of a plugin no longer leaves the source plugin (`plugin:<name>`) uncovered in `change check` and `change refresh`.
  - Moving a skill onto a selector that an earlier move in the same release window vacated now associates the removal with the pending reason instead of blocking check, refresh, and release.
  - Recovery guidance offers `skillset change migrate` when a legacy entry's only error is stale evidence, since migration succeeds in that case.
  - Rewriting authored YAML on move or rename keeps flow lists such as `scopes: [x]` and their comments instead of turning them into block lists.

## 0.29.0

### Minor Changes

- fb8e573: Render the `.skillset/RULES.md` front page to Claude's project instruction file. `compile.instruction_front_page` selects `.claude/CLAUDE.md` (the default) or the repository-root `CLAUDE.md`, and build and output checks warn with `claude-instructions-duplicate-root` when an unmanaged file sits at the other placement.

## 0.28.0

### Minor Changes

- acfa236: Add `skillset build --repair`, which consults filesystem reality instead of trusting the lock and classifies every managed output with a three-way verdict against the lock's recorded `outputHash` and a fresh render. It restores a deleted generated file byte-identically, reports a hand-edited one as `output-edited` and preserves it unless `--discard-edits` confirms the overwrite, and refuses a `diverged` path where the output and its source both moved. Verdicts print one per line and are available under `--json`.
- c50e3c5: Classify invocation errors found by argument validators and at execution time as usage errors. They now exit 2 in human, `--json`, and `--jsonl` modes:

  - argument validators called by the parsers: ad hoc `test` flag combinations and `--preset` values;
  - missing required arguments: the `reconcile` and `import` path, the `new` kind, the `create` name, `new` names, `new hook --attach`, `--event`, and `--command` or `--script`, and `hooks print --runner`;
  - conflicting or unsupported flags on `new`, `new hook`, and `hooks print`;
  - malformed argument values: change refs that are not hex or are too short, release refs that are too short, non-slug `new --id` and `--in` values, and unknown `new hook --event` names.

  In human mode these move from 1 to 2. In JSON mode they exit 2 rather than the 1 that dropping message-prefix inference would otherwise give. Well-formed values that do not resolve, such as unmatched or ambiguous refs and missing containers, and other data failures still exit 1.

- 1f4b4f2: Add plan-first `skillset draft` and `skillset promote` commands with fork-baseline provenance, changed-shipped warnings, atomic paired replacement, unpaired promotion, and rollback-safe generated lifecycle cleanup.
- 40dd770: Add plugin project-use draft `only` and `override` modes with selection-first pairing, deterministic effective names, lifecycle-safe cleanup, and inspectable lock, explain, and status provenance.
- 92b2370: Place plugin-owned Agent Skills baselines only inside their canonical Agent Plugins package, add explicit projection roles to current generated locks, and require a one-time rebuild for older generated state.
- 24232c6: Copy plugin skills selected by `plugins.internal_use` into fixed project skill roots with deterministic collision names, boolean internal markers, owned cleanup, and inspectable provenance.
- 47511f4: Recognize skill groups and drafts during discovery, reject duplicate skill leaves, classify reserved rule path segments, and report the new metadata through `list` and `explain` without flattening rendered paths.
- c5bfb94: Expose root plugin selection and planned package paths through build-graph inspection, reject retired provider skill-root overrides, and refuse placement behavior that later package-output features have not implemented.
- b8d3b4c: Rename the rule CLI vocabulary (ADR-0039). `skillset new rule <name>` scaffolds `.skillset/rules/` source and `skillset lookup rule` shows rule frontmatter and compatibility facts; the retired `skillset new instruction` and `skillset lookup instruction` fail with an error naming the rewrite. `init`/`adopt` report root `AGENTS.md` and `CLAUDE.md` import candidates with kind `rules` and ids `rules:<path>`, and new reports write `rules:<relative-path>` identities. The `skillset.report@1` schema still accepts the legacy `instructions:<relative-path>` form, so receipts recorded before this release stay valid.
- 489d5bb: Rename the remaining rule output and config vocabulary (ADR-0039). Render results and generated locks report `destination: "rule"` instead of `"instruction"`, and `skillset explain` reports rule source paths with the `source-rule` role instead of `source-instruction`. Target defaults accept `<target>.defaults.rules`; the retired `<target>.defaults.instructions` fails validation with an error naming the `rules` rewrite. The `project-instructions` feature ID is unchanged until SET-658.
- ecf239b: Rename the rule frontmatter schema contract from `instruction-frontmatter` to `rule-frontmatter` (ADR-0039). The published schema moves from `docs/reference/schemas/0.1.0/instruction-frontmatter.schema.json` to `docs/reference/schemas/0.1.0/rule-frontmatter.schema.json`, with no alias left at the old path, and diagnostics report `schema/rule-frontmatter/*` codes. `@skillset/schema` exports `ruleFrontmatterContract`, `validateRuleFrontmatter`, and `skillsetRuleFrontmatterJsonSchema`, and Workbench source-contract checks take `kind: "rule"`.
- 0c65419: Rename the rule source-unit kind and selector from `instruction` / `instruction:<id>` to `rule` / `rule:<id>` (ADR-0039). `skillset change status`, `change check`, `explain`, and generated locks report `rule:<id>`. Rule source hashes are unchanged, so existing baselines stay valid and no rule appears edited. Change history recorded with `instruction:<id>` is translated when read. A pending change entry or `skillset change add --scope` that still names `instruction:<id>` fails with an error naming the `rule:<id>` rewrite.
- 47511f4: Add `skillset new plugin <name>` to preview or create a validated empty plugin container that can immediately receive plugin-owned skills.
- cabd7d2: Render and verify Skillset-owned project SessionStart hooks with explicit compile-time activation policy and field-level settings ownership.
- 89b9140: Add exact partials and marked shared-resource links with implied skill-local copies.
- 76899f4: Give human and JSON CLI modes one exit-code classifier. Shared classes are 0 success, 1 failure, and 2 usage. Codes 3 and 4 stay command-specific and explicit.

  Visible exit-code changes: human-mode usage errors now exit 2 instead of 1; `--json` and `--jsonl` general failures now exit 1 instead of 3; and JSON-mode errors that were promoted to 2 only because their message looked like a usage error now exit 1.

- 0694930: Render workspace and selected plugin drafts beside live project skills with draft-specific names, descriptions, internal markers, lifecycle cleanup, and inspectable provenance, and add plan-first `skillset new skill --draft` scaffolding.
- 8b1c1c1: Generate each plugin as one shared package with one immediate-child skill tree across enabled providers.
- 26d4317: Add plan-first `skillset move` for atomic same-workspace skill moves between workspace and plugin collections, preserving paired drafts, current references, generated provenance, and append-only history.
- 548a2ff: Add `skillset resolve`, which clears generated-output conflicts during a rebase or merge. It partitions the conflicted set using the lock inventory, materializes each conflicted generated path from its conflict stage so the three-way verdict sees whole files rather than markers, regenerates what is safe, and stages only paths confirmed generated. Authored conflicts block the repair and are named for a human, because regenerating from source that still carries conflict markers would render those markers into generated output. Works inside a linked git worktree.
- 47511f4: Adopt the current authoring source layout with root `RULES.md`, `subagents/`, and `shared/partials/`, and reject retired locations.

### Patch Changes

- bf67376: Allocate project skill copy names once across workspace drafts and project-use copies:

  - A workspace draft whose derived `draft-<name>` is held by a live workspace skill renders under the next free suffix and reports the conflict, instead of failing with an output collision. Any two copies that still claim one project skill directory fail the render loudly.
  - Derived copy names (`draft-` prefixes, plugin-prefixed collision renames, and numeric suffixes) stay within the Agent Skills 64-character name limit, so long skill ids no longer fail Codex classification.

- 299e2ee: Publish retained-run pointers, mutable statuses, and final reports through the shared atomic single-file writer so pollers never observe partial JSON. `latest.json` now points its report and status paths at the immutable `runs/<id>/` directory instead of the `latest/` copy, which is rewritten on every refresh.
- 6dd3799: Add an owned JSONL append primitive whose rollback removes only the records the writer appended, so a later concurrent append survives a failed change-ledger mutation.
- fa94b44: Serialize `change add`, `reason`, `migrate`, `refresh`, `ignore`, and `amend` on one owner-fenced change-ledger mutation, and roll back only the JSONL records each command appended so a concurrent writer's append survives a failure.
- c453fc4: Load CLI command implementations only when dispatched so help and version commands start without evaluating the compiler.
- cf199ab: Share the test-sandbox descriptor parser with cleanup of stale retained test sandboxes. New sandboxes carry repository and runner-process leases so cleanup fails closed for unverified roots and only collects old sandboxes after the lease owner has exited.
- 06a1b03: Remove temporary Git snapshots when preparation fails and collect remote acquisition clones after they are copied into an explicit adoption destination. Preserve completed adoption results and original errors if temporary cleanup itself fails.
- 36c1ed4: Pin Cursor authoring evidence and add a checked-in parity fixture with owned gaps for later renderer work.
- d2e2fcc: `skillset draft --yes` no longer reports the shipped skill it copied from as a written path; the write count and JSON `writes` list only the draft, the ledger, and generated output.
- 415fceb: Fail closed when change status, reconcile, or provider-format updates read a corrupt or unreadable on-disk `skillset.lock`.
- 702a83f: Prevent a freshly scaffolded draft from borrowing an abandoned fork baseline. Confirmed `new skill --draft` atomically records `source.draft-discarded` with the new files, preserving edited and moved draft provenance and append-only fork history. Older Skillset readers must be upgraded before reading this new ledger event.
- 0b50e8a: Install imported source directories with the host atomic no-replace rename so a concurrent occupant is refused instead of replaced.
- a9c65ca: Append `draft`, `promote`, and `move` lifecycle events to the change ledger instead of replacing it: the record is built from the ledger read when the transaction applies, a failed transaction removes only its own line, and the applying commands serialize with other ledger writers on the change-ledger lock.
- 633df0d: `skillset move` now rewrites the moved skill's selector in pending change entry scopes and evidence, refuses when an entry's evidence map already has a key for the new selector, tells you to run `skillset change refresh --yes` (after `skillset change migrate --yes` for frontmatter entries) whenever a pending entry or its ledger evidence named the moved skill, because moved evidence hashes turn stale under the new identity, and refuses without writing when a rewritten selector does not match the schema pattern for its field, such as a distribution `from.selector` naming a workspace skill that moves into a plugin.
- 76b52ce: `change check`, `change refresh`, and release planning treat a removed selector as covered by a reason that names the unit it was moved to since the last release, and release retires the old selector with that reason, so a move keeps the check green after the usual evidence refresh.
- 537cd37: Keep shared references literal inside Markdown code spans that cross line breaks, so `skillset build` no longer rewrites or copies a reference written inside a multiline backtick span.
- 02424d3: Report shared plugin package companions (`README.md`, `assets/`, `scripts/`, `src/`) under the consumers that actually own them, such as the Agent Plugins standard profile, instead of attributing them to the first enabled provider target. Standard-profile companions report `rendered`; provider-owned copies keep `target_native`.
- 02424d3: Keep a plugin's root `README.md`, `scripts/`, and `src/` in its Claude and Codex output, and its `assets/` in Codex output, when the Agent Plugins baseline does not own the package, for example when the plugin id exceeds the Agent Plugins name limit and `unsupportedDestination: warn` lets the provider projection continue. Each copy follows the feature registry's proven support, so Cursor, whose support for these companions is still planned, receives none of them. Editing a copied companion now changes the plugin's `sourceHash`.
- 05a26cd: Remove the project SessionStart entry Skillset previously wrote when its target is disabled or its `projectRoot` moves, instead of leaving the command active and unmanaged.
- 951e5ff: Compose project SessionStart settings for `build --isolated` from the mirror under `.skillset/cache/latest/` and its lock, so an existing live settings file no longer blocks the isolated build and repeated isolated builds keep their own preimage.
- 421e423: Derive plugin component paths from provider registry metadata when resolving source features, rendering manifests, and checking provider conformance.
- e097159: Run `release apply` inside the change-ledger mutation so a failed release rolls back only its own history, release, and ledger records instead of restoring whole-file snapshots over a concurrent writer's append.
- a3f1293: Publish remote-repository cache checkouts with the host atomic no-replace rename so an outside occupant is refused instead of replaced, and a late symlink occupant is refused instead of followed. Marketplace checks on a cache filesystem without that primitive now report the move-the-cache remedy instead of an invalid-workspace reason, and a host rename failure such as a permission error reports a cache-publication reason.
- 5e4c2c6: Read project skill copies from the rendered-copy inventory in lint, output-root registration, and status:

  - `skillset check` and lint now examine workspace drafts and selected plugin drafts that the build renders into project skill roots.
  - Output-root registration matches project-use selections by status, so a live skill and its draft that enable different targets both register the provider skill root they write.
  - `skillset status` reports whole-plugin internal-use selections, so a selected plugin with no live skills no longer prints `plugin internal use: none`.

- 608b60c: Refuse repository create, write, restore, and delete operations that would traverse a symlinked parent directory or write through a symlinked file, while still allowing a symlink supplied as the workspace root itself.
- 76cbd21: Move the rule reference pages to `docs/reference/features/rules.md` and `docs/reference/source/rules.md` (ADR-0039). Feature lookups and lock evidence now point at the new pages, and the documentation describes authored guidance as rules.
- 6e8a30e: Discover runtime-hook CLI runners with `Bun.which` against the hook PATH instead of spawning a login shell.
- 7a5b6b6: Run discovered runtime-hook CLI runners and `SKILLSET_HOOK_COMMAND` overrides as argv, or through `/bin/sh` / `%ComSpec%`, including Windows `.cmd` and `.bat` shims in paths with spaces. Overrides that rely on shell expansion (`~`, globs, `NAME=value` prefixes) or start with a POSIX reserved word or shell built-in (`exec`, `exit`, `command`, `.`, `if`) still run through the shell, explicitly empty quoted arguments are kept, and a missing override executable exits 127 and one that cannot execute exits 126 instead of failing the hook.
- 274e57e: Sanitize hook-exported Git repository variables for every compiler, toolkit, and test-sandbox git subprocess so `GIT_DIR` cannot retarget `git -C` or cwd discovery.
- f39b47a: Reject provider skill root overrides and non-slug plugin selectors during shared schema validation, so `skillset build` and `skillset check` fail on input the JSON Schema already rejected. Root `skillset.yaml`, split `.skillset/config.yaml`, and plugin `skillset.yaml` now reject `<target>.skills.path` and malformed `<target>.skills` selections. `skillset.outputs.skills.<target>` (and a non-object `skillset.outputs.skills`) is now rejected in root and plugin config, the split-layout `.skillset/skillset.yaml` root manifest, and skill, agent, and instruction frontmatter. Root `drafts` selectors accept only slug plugin ids (`plugin.<slug>.skill:<name>`), matching the plugin ids Core loads. Validation-tightening.
- 4852fdb: Apply aggregate CI package Changeset enforcement only to workspaces that opt into Changesets with `.changeset/config.json`, so downstream authoring repositories can commit README updates without dummy npm release entries.
- 4e52e58: Scope project skill copies to their own source and route their diagnostics:

  - Workspace draft copies no longer inherit a same-id live sibling's adaptive hooks.
  - Project-use component diagnostics are gated on the scope that writes the copy, so `build --scope repo` reports (and by default blocks) omitted hooks or plugin components, and `--scope project` no longer reports copies it excludes.
  - A Codex project copy that fails Agent Skills classification is omitted and reported as an unsupported result, so `compile.unsupportedDestination` decides whether the build fails instead of a raw render error. The softened result names its skill root as `outputRoot`, so that root's `skillset.lock` records the omission even under `build --scope repo`, and that lock is written even when the omitted copy was its only output.
  - A plugin draft copy's component diagnostics resolve the draft's own hooks, so a same-id live sibling's hook no longer blocks `build --scope repo`.

- 2f3f0f9: Report stale generated output through the read-only SessionStart hook runner without blocking agent sessions.
- 05a26cd: Keep the live file mode on a settings island handed back after the project SessionStart hook is turned off. Island lock items now accept the preserved four-digit mode their output hash covers, as settings entries do, so a private (`0600`) live settings file no longer produces a lock that the next build and check reject.
- a7dd43b: Report verified project runtime-hook destinations for Claude and Codex, including the Codex `.codex/hooks.json` path.
- 5c9a8fc: Make OS path containment go through one Windows-safe helper so computed writes cannot escape their root.

## 0.27.0

### Minor Changes

- 545a73f: Adopt the validated Agent Instructions, Agent Skills, and Agent Plugins profiles so default builds emit their inherent standards projections with pinned conformance evidence.
- b0f6b1c: Remove standards selection from source configuration and add Agent Skills `compatibility` plus `allowed_tools.agents`. Standards remain distinct from provider targets, and an explicit empty `compile.targets` selection is available for applicable adopted standards output. Normal builds gain each inherent applicable standard when its profile is adopted; pre-v3 generated locks require an owner-reviewed one-time rebuild and never authorize cleanup.
- 21940a2: Generate individually installable Agent Skills from self-contained plugin source while diagnosing plugin dependencies and skill-local hooks that cannot survive standalone installation.
- ec70bf5: Generate one repository-owned ChatGPT marketplace catalog from ordered Skillset marketplace source, with closed native source, policy, listing fallback, and interface mappings.
- b863f40: Render the Codex-selected ChatGPT product bundle as an Agent Plugins root with a closed OpenAI extension, portable Agent Skills and MCP components, deterministic ownership locks, and pinned OpenAI consumer evidence.
- 774b9de: Add a public registry surface for immutable candidate Agent Instructions,
  Agent Skills, and Agent Plugins 1.0 evidence, including offline plugin and MCP
  schema snapshots and report-only drift checks.

### Patch Changes

- e792ac3: Render Agent Instructions independently from provider selection, coalesce shared Codex `AGENTS.md` output under one standard owner, and honor explicit Agent Instructions opt-outs without recreating provider fallback files.
- ccc667b: Render Agent Plugins 1.0 package manifests and neutral support files under `plugins/<plugin>/agents`, preserve standard ownership in the shared lock, report provider-only components as uncovered without leaking them into the standard package, and reject symlinked or out-of-scope license inputs before reading them.
- d25e439: Render Agent Skills baselines for standalone and plugin-owned skills, coalesce compatible Codex skill trees with standard ownership, reject resource symlink escapes, and report standard-invalid components without suppressing valid provider output.
- 16830c0: Fix implicit Claude marketplace catalogs so local plugin sources are not rebased twice by consumers.
- cb9704c: Render canonical listing display names into Claude plugin manifests while preserving provider-native and marketplace label precedence.
- 7c5143a: Coalesce standard baselines and provider deltas into one deterministic physical output plan, and safely clean inactive standard roots across live and isolated builds.
- efe5cc7: Render versioned, flat Cursor plugin hook handlers from existing grouped hook source, preserve validated Cursor-native handler fields, omit portable status text that has no Cursor destination, and reject malformed flat handlers that previously bypassed validation.
- 24bb38b: Lower canonical `implicit_invocation` to Cursor `disable-model-invocation` with inverse polarity, preserve native override precedence, and scope adopted provider-native invocation policy so it cannot leak into unrelated targets.
- 953809b: Read current generated locks and render results through validated, versioned
  readers while preserving lock identity and logical-consumer evidence. Diagnose
  pre-v3 generated state as a coordinated rebuild instead of granting it cleanup
  authority.
- 1c2c8cb: Import Agent Plugins 1.0 packages into canonical plugin source, including portable metadata, skills, MCP configuration, and recognized support files, while blocking unmappable extensions before adoption writes.
- ebadb1f: Document Agent standards as inherent adopted projections, distinguish project-agent and provider configuration from standards, enforce Agent Skills names in `skillset new skill`, and clarify the generated CI scaffold.
- 6008bf9: Add version-qualified provider location evidence for distinct Claude, Codex, Cursor, and ChatGPT surfaces and expose it through the static lookup API and CLI.
- c338af7: Refresh the exact hosted provider validator evidence and expose receipt-based freshness assessment for maintenance tooling.
- 1926f66: Keep command-only build mode overrides out of generated lock provenance so later default status, check, diff, and update commands remain current.
- 0c783cf: Expose standard-profile lifecycle, scope, evidence, ownership, and consumer
  identity across CLI and JSON inspection surfaces while keeping provider
  activation readiness separate from standards conformance.
- 72447c0: Derive inherent Agent standards projections from applicable source and adopted registry profiles, independently from provider target selection.
- f5fb227: Track SEP-2640 as an immutable candidate standard and record OpenAI's separate plugin-submission skill importer limits.
- 20bd533: Parse plugin MCP source into one portable model, validate the Agent Plugins contract, render provider bundle bytes from that model, emit standard `mcp.json`, and rewrite provider dialects during import.

## 0.26.1

### Patch Changes

- d828a10: Record the Tree-sitter Bash dependency resolution used by the repository's public-closure validation; packaged CLI runtime behavior is unchanged.

## 0.26.0

### Minor Changes

- 716578f: Render complete Claude plugin bundles at their explicit destinations, with independent locks and marketplace-relative source provenance. Validate bundle ownership and preserve nested destinations beneath custom marketplace roots.
- b5b7201: Validate and parse plugin-local `claude.bundle.path` destinations, rejecting unsupported targets, workspace-level overrides, and non-portable directory paths.

## 0.25.0

## 0.24.0

### Minor Changes

- 596cfbc: Render canonical author metadata into Claude's supported object shape, report omitted author fields explicitly, and remove unsupported marketplace provenance.

  Native plugin authors that cannot form canonical source now **block import** rather than disappearing. Previously a malformed native `author` — a scalar such as `42`, or an object that cannot satisfy the canonical author contract (`{}`, email-only, a non-string or empty `name`) — was treated as absent: another provider's valid author became canonical, and the source-owned `author` was stripped, so the original value was silently lost. Import now rejects with the offending providers named, and `skillset adopt` surfaces a matching `unreadable-plugin-author` error diagnostic so the pre-flight reports what import will refuse.

  Validation is per provider: an author that cannot be lifted is rejected even when a sibling provider declares a valid one, so no provider's author silently stands in for another's.

  Marketplace author evidence is also now scoped to the plugins actually projected into the effective marketplace, so a root `claude.marketplace.plugins` override no longer produces blocking evidence for plugins absent from the final output. Evidence follows the effective author too: an override that keeps an entry while replacing its author reports the canonical fields the emitted entry drops, instead of reporting the source author as fully rendered.

- 939c186: Expose one typed five-state generated-output evidence classifier across build, diff, check, and status results, with deterministic lock provenance that distinguishes intact source-driven refreshes from edited generated metadata.

  Three operations that previously continued on a degraded projection now refuse:

  - **Source rename** aborts during planning when the projected build is blocked, listing the blocker codes and paths, so no write and no backup occurs. Previously the planner consumed a shadow build that had returned `ok: false`, and with no ownership baseline could emit an `update` targeting an unmanaged file.
  - **Test evaluation** rejects a returned build `Result` with `ok: false` instead of letting a build-only experiment pass.
  - **Release finalization** aborts rather than proceeding from an unusable projection.

  When a soft `unsupportedDestination` policy (`warn`, `skip`, `force`) leaves no usable non-lock output, the specific diagnostic codes and source paths now reach status, readiness, and CLI evidence instead of collapsing into a generic `output-derivation-failed` blocker. The ordinary soft-policy case is unchanged: individually softened results stay non-blocking when usable output exists.

- 989cf2a: Render provider-native Codex author objects and preserve supported canonical plugin metadata in Cursor manifests, with explicit omission evidence for unsupported author fields, for the canonical listing category in every accepted spelling, and for portable `skillset.manifest.category` and `skillset.manifest.tags`, which now report a lossy render result naming the `cursor.manifest` cutover. The canonical listing category dropped by a Cursor manifest is degraded only while an enabled target still renders the authored value, and lossy — blocking under the default unsupported-destination policy — when none does, including a Cursor-only workspace and a Codex target whose `codex.interface.category` or `codex.manifest.interface.category` override replaces it. Portable manifest omissions now report on every enabled target's plugin manifest instead of Cursor alone, so a Claude-only or Codex-only build no longer drops those values silently.

  `skillset.manifest` is no longer a free-form object: `name`, `displayName`, `logo`, `category`, and `tags` are declared and validated against the shared source contracts, while additional keys stay explicitly permitted. Provider format conformance also validates `minClientVersions` members against the pinned Cursor `semver` contract and `variables` against the pinned Cursor variables contract instead of accepting any object.

- bfa996c: Make first-build checks and source-readiness guidance follow one truthful build transcript, and apply ordinary output plans transactionally.

  Output writes and moves are now installed exclusively rather than with an overwrite-capable rename, so a workspace entry that appears between planning and install is rejected instead of silently replaced. Three cases that previously succeeded now fail loudly:

  - a write or move target that becomes occupied after final approval is rejected rather than overwritten;
  - on a case-sensitive filesystem, a build where a stale managed `guide.txt` and a distinct existing `Guide.txt` both exist is rejected rather than overwriting the unmanaged file;
  - rollback no longer overwrites an entry that reappeared at a staged preimage's path; the preimage is preserved, the recovery journal is retained, and its recovery path is reported in the rollback failures.

  Rollback also drains case-staging directories before removing directories the transaction created, so `ENOTEMPTY` no longer masks the original failure.

  Exclusive install takes the destination name with an exclusive create rather than checking it first: regular files with `link()`, directories with `mkdir()`. Both refuse an existing entry — including an empty directory or a symbolic link, which is never followed — so a file install is atomically no-replace, and a directory install no longer discards an entry that is already there.

  A directory install must then move onto the name it claimed, and POSIX `rename` replaces an empty directory. The claim's identity is now recorded when it is created and verified immediately before it is consumed, so a claim that another process removed and replaced — or wrote into — reports the destination as occupied and fails the transaction without touching the entry found there. This is detection that fails closed, not atomicity: neither Bun nor Node exposes a no-replace rename (`renameat2(RENAME_NOREPLACE)`, `renamex_np(RENAME_EXCL)`), so on POSIX a substitution that lands between that final verification and the `rename` itself is still replaced. Kernel refusals (`ENOTEMPTY`, `ENOTDIR`) also fail closed now instead of surfacing as raw filesystem errors.

  Note for consumers on filesystems without hard-link support (exFAT/FAT32, some SMB mounts): file install uses `link()`, which fails there where `rename()` previously worked. This fails loudly rather than corrupting output.

### Patch Changes

- d8bbcc8: Make `change check` scope validation invariant across baseline resolution. A pending entry scoped to a removed source unit previously stayed valid only while the git merge base still contained that unit, so an identical tree passed on a feature branch and then failed on trunk with `change-scope-invalid` once the merge base advanced past the removal. Scope validity now also accepts selectors recorded by machine-owned workspace evidence — `sourceUnits[].selector` in `.skillset/changes/ledger.jsonl` and release scope keys derived from `release.applied` events plus the cached release state — all of which live in the tree under audit. Selectors that no machine-owned record has ever named still fail `change-scope-invalid`.
- c533e95: Add a global immutable operational report store, schema-backed receipts, secure sandbox export, and skillset report show retrieval. Align `workspace.cacheKey` schema validation with the existing 160-character operational identity boundary.
- da19f8f: Replace rendered skill `metadata.generated` stamps with the artifact version and `skillset.schema` rendered-contract marker, and stop injecting generic compiler metadata into rendered agents.
- bf82dc6: Add closed adoption, import, and external-fixture payloads and fixed producer primitives to immutable operational reports.

## 0.23.0

### Minor Changes

- 9175b61: Publish the complete Bun-targeted CLI as `@skillset/cli`, keep the transitional unscoped bundle byte-identical, and expose `skillset --version` as a shared distribution smoke contract.
- 131525d: Make the unscoped `skillset` package a Node launcher for lockstep native platform packages so npm global installs no longer require Bun.
- a55bf43: Remove the unused `skillset-toolkit` executable and route generated runtime-context hooks through `skillset hooks context`.

### Patch Changes

- 74c0e09: Make the native global command the primary onboarding path and document exact npm, Homebrew, GitHub asset, Bun, CI, local dependency, and contributor runtime requirements.
- c6fd10f: Align the native distribution set with the current source version before the one-time package bootstrap.

## 0.22.2

### Patch Changes

- c8c3207: Link the published README's source model to the canonical configuration and workspace-layout references.
- 1367e2c: Publish the reader-focused README and first-author documentation with the Skillset package.
- 7ed97c7: Clarify the published README's intent-based route to project and decision documentation.
- 68dd16d: Adopt provider-neutral root skill collections and preserve unrelated double-brace expressions in Markdown.
- f560653: Declare Skillset's MIT license and include the canonical README and license in the published package.
- b91d9b5: Recognize CommonMark-indented ATX headings in shared Markdown validation.

## 0.22.1

### Patch Changes

- 12576ef: Preserve normalized executable intent for generated resources, plugin files, imports, managed-output checks, lock evidence, and mode-only backup recovery.
- fed0731: Allow project agents to preserve explicit target-scoped provider-native skill references while keeping managed references strictly validated and recording both ownership classes in lock provenance.

## 0.22.0

### Minor Changes

- e7a0824: Expose bounded activation readiness through status and explain, and add static Registry-backed activation lookup.
- 3e1e308: Add bounded, registry-driven provider observation adapters for activation readiness.
- bcf6459: Bind activation readiness to explicit declared test claims whose retained proof receipts still match the current declaration, source, rendering, projection, target, and runtime adapter.
- 1c1e710: Add the registry-backed activation readiness model that separates declared and rendered facts from provider observation and current runtime proof.

## 0.21.0

### Minor Changes

- 2305623: Validate schema-known source references and add plan-first atomic source renames with deterministic reference rewrites and generated-output rollback.

## 0.20.0

### Minor Changes

- 818554d: Add canonical `skillset.listing` metadata, provider-aware lowering, compatibility diagnostics, and native plugin import normalization.

## 0.19.0

### Minor Changes

- a463e0b: Add portable skill-local eval declarations, shared validation, and read-only `skillset eval list` target-matrix inspection. Scaffold compatible eval source with `skillset new --preset evals`.
- 9100695: Add opt-in, ungraded `skillset eval run`, `eval status`, and `eval tail` commands. Runs retain isolated target workspaces and target-native provider evidence without adding automatic grading or changing default checks.

### Patch Changes

- a3647db: Isolate repository verification from host Git configuration and require positive disposable-root proof before test helpers initialize repositories or write fixture identity.
- dfab454: Make repository verification hermetic by isolating all XDG roots in one owned per-invocation sandbox and preventing test or Stop-hook checks from registering user workspaces.

## 0.18.3

### Patch Changes

- a3e08c2: Guide incomplete TTY lookup requests through registry-derived subjects, applicable views, target lenses, and searchable schema field paths while preserving explicit and machine behavior.
- e023da1: Guide TTY marketplace updates through cheap configured-catalog selection, the canonical readiness/update preview, and default-No confirmation while binding confirmed writes to the exact Core-owned provider-output and lock plan.
- c861d5d: Guide TTY reconcile through a managed path, canonical report-derived directions, and default-No confirmation while keeping explicit, machine, backup, and rollback behavior intact.

## 0.18.2

### Patch Changes

- e190c74: Add a finite-command presentation adapter and prove exact human and JSON behavior across inspection routes.
- a2cb6fc: Avoid false `change status` source and generated drift for Cursor agent prompts that are emitted literally.
- 636c446: Bound known-Skillsets maintenance to 128 path probes per registration and incrementally prune only confirmed stale workspace entries.
- 78328ae: Derive capability reports and change-state dependencies from the canonical target registry.
- 85dff8c: Add preview-first `skillset change ignore` for intentionally ignored pending change evidence.
- 7760699: Single-source root, split-workspace, source-manifest, and plugin configuration key contracts so validation keeps their intentional boundaries aligned.
- b351e90: Point Core registry evidence to the accepted Cursor provider ADR.
- 2bd969f: Cover Cursor generated-output adoption and external fixture round trips.
- 23aa33d: Preserve Cursor hook stdin while deriving toolkit session context from its conversation payload.
- 8733ade: Preprocess Cursor rule islands and declare native-only plugin surfaces in generated manifests.
- 97165bf: Recognize Cursor provider and session context in the toolkit runtime boundary.
- e468628: Derive retired CLI surface guards from the canonical command and flag contracts, and guard runtime distribution mappings with an explicit exclusion partition.
- 75a048e: Extract reusable Core source-readiness facts while preserving check reports and mechanical output repair policy.
- 292126b: Extract declared test evaluation into Core while preserving CLI retained-run reports and runtime behavior.
- 9e83142: Extract ownership-based marketplace, manifest, rule, and hook rendering modules without changing generated bytes.
- 46e59dd: Extract the app runtime-test adapter while preserving the CLI retained-runtime lifecycle and reports.
- dca9014: Guard the compiler against hand-enumerated target subsets and implicit multi-target fallbacks.
- 6adc544: Migrate lookup routes onto the finite-command presentation adapter without changing human or JSON output.
- 59d2569: Preserve authored YAML and Markdown frontmatter order, comments, and framing during explicit source mutations while keeping generated and normalized output canonicalization unchanged.
- 2a3b625: Refresh Core evidence links after promoting implementation-proven ADRs.
- 79725bd: Align init and import help with the shipped local-adoption parser contract.
- 936e183: Add preview-first `skillset change refresh [@ref]` recovery for stale or missing pending-change evidence, with explicit `--yes` application and idempotent ledger writes.
- 588e51d: Refuse output-wins reconciliation when generated frontmatter differs from the exact current rendered artifact so only body edits can flow back to source.
- c025807: Relocate repository-only provider schema maintenance into its registry owner while preserving the existing maintainer commands and output contracts.
- 6736676: Reject unsupported Codex instruction symlink mode during shared schema validation and remove the inert fixed-value test output declaration.
- 6a3cf1f: Finish the internal ad hoc runtime-test vocabulary cutover while preserving the existing `skillset test` command and retained-run contract.
- d777497: Share scaffold report formatting and default-safe authoring confirmations without changing command output or write behavior.
- ec7c5af: Single-source semantic-version matching and human-readable list formatting across schema, Core, and CLI consumers. This tightens validation to reject surrounding whitespace in semantic-version values.
- 68b4cff: Split lookup argument parsing from the shared inspection parser while preserving the existing CLI grammar and diagnostics.
- 63fe302: Stabilize change-ledger heartbeat lease verification under CI load without changing production lease semantics.
- d1da3a5: Add shared, safety-aware recovery guidance to check terminal, Markdown, and JSON output.
- 0ea4c96: Consolidate target-native project, generated session, and display conventions in Core, lint active plugin hooks for every configured target, and keep Cursor out of the Claude/Codex runtime-hook suggestion.
- 0cf0ece: Serialize known-Skillsets index updates, atomically publish flushed replacements, and preserve malformed bytes before automatic write-time recovery.
- 97b03c6: Reject invalid plugin `bin` and `mcp` feature values during shared schema validation before compiler resolution.
- 27fc562: Reject provider schema manual overlays that reference unknown destination format snapshots before maintenance can fetch or write.

## 0.18.1

### Patch Changes

- 0766978: Split existing-directory `skillset init` from named child-repository `skillset create`, add grouped detected-source selection and registry-derived provider defaults, scaffold canonical workspace or plugin instruction files, and add explicit plus guided schema-validated adaptive-hook authoring with searchable registry-derived events, compatibility, and source-unit attachments.
- 0766978: Render interactive flows with a shared lowercase Skillset intro and dimmed version, without redundant command-owned action headings.

## 0.18.0

### Minor Changes

- 4a1b37c: Add a derived CLI presentation catalog with grouped root help, route-specific help, an exhaustive command reference, and source-oriented `skillset list` output with an optional `--details` view.

### Patch Changes

- 2ead702: Switch interactive prompt rendering to Clack, refine the guided init language and plan, and add an adoption-intent step before the flat source picker while preserving prompt defaults, cancellation, injected streams, and non-interactive command behavior.
- a738c13: Reconcile CLI help and maintained argument contracts, including explicit reference flags, required lifecycle operands, and test status/tail grammar; reject previously ignored `lookup --root` and `hooks print --root` flags; constrain the hidden test worker to its internal protocol grammar; and make invalid grammar and undeclared-option diagnostics command-owned usage errors instead of leaking handler or global option-family behavior.
- 946a581: Extract the shared policy-free CLI argument reader, scalar value helpers, and injectable parse context while preserving existing command behavior.
- 9ed5256: Move inspection, lookup, test runtime, hidden worker, and hook argument handling into typed command-owned parsers.
- eb783b5: Move change, release, reconcile, and restore argument handling into typed command-owned parsers, including parser-owned required operand errors.
- 31d16e8: Restore provider and import-kind validation for recognized metadata options across command-owned CLI parsers.
- b6da845: Move build, diff, check, dev, and update argument handling into typed command-owned parsers without changing their public CLI contracts.
- 6205c82: Move source authoring, marketplace, and distribution argument handling into typed command-owned parsers while preserving validation and write timing.
- 704edc6: Replace the global CLI argument bag with a small explicit typed parser facade and enforce runtime, help, hidden-route, and machine-output parity.
- cd6e863: Complete the TTY `skillset init` onboarding flow with report-derived source selection, canonical target and integration choices, a read-only plan preview, and final default-No confirmation while preserving explicit and machine-mode behavior.
- 85efded: Add derived TTY source scaffolding for `skillset new`, backed by shared kind, preset, and valid-container metadata with plan-first default-No confirmation.
- a59607f: Add an app-local prompt adapter, deterministic scripted prompts, centralized interactive-session eligibility, and controlled prompt cancellation; migrate the existing interactive init adoption chooser onto the shared seam.
- b90cdfb: Add a unified TTY test chooser for canonical declared tests, deterministic run-all execution, and current ad hoc retained runs.

## 0.17.1

### Patch Changes

- 3330347: Modularize the CLI router behind command-owned request and execution seams without changing the public command contract.

## 0.17.0

### Minor Changes

- ecef9d2: Consolidate source diagnostics, generated-output verification, and CI readiness under `skillset check`, with explicit local write, narrow output, and CI modes. Remove the former top-level `lint`, `verify`, and `ci` commands without compatibility aliases.
- dd6dda7: Replace `doctor` with read-only workspace `status`, move feature capability inspection to `lookup features [id]`, and remove the former top-level commands without aliases.
- acb2b3e: Remove maintainer-only provider evidence maintenance from the shipped CLI and expose it only through repository-owned `providers:check`, `providers:diff`, and `providers:update` scripts.
- cd673c3: Complete the pre-1.0 CLI hard cut across runtime flags, hooks, active documentation, fixtures, and generated Skillset guidance. Bare `dev` now watches in preview mode and `dev --write` enables continuous writes; retired commands, flags, and environment vocabulary are guarded from maintained surfaces.
- 9a2b2f0: Emit versioned structured results for plan-first and mutating CLI routes, with explicit planned versus written state and actual write paths without changing confirmation authority.
- ab72e72: Replace `suggest-source` with a two-direction `reconcile` workflow that previews managed conflicts and applies an explicit source-wins or output-wins plan with one confirmation.
- 208480e: Add validated JSONL event streams for `skillset dev` and align retained runtime-test events with the same versioned event contract.
- 05f49cd: Unify setup and adoption behind `skillset init`, and remove the `create`, `adopt`, and `create-skillset` public entrypoints before 1.0.
- 685ddf8: Unify declared and ad hoc provider runs under `skillset test`, move retained ad hoc evidence beneath `.skillset/cache/tests/ad-hoc`, rename runtime overrides to `SKILLSET_TEST_*`, and remove top-level `try` without aliases.

### Patch Changes

- a279660: Add versioned finite-result and event schemas plus the CLI entrypoint kernel for structured automation failures.
- ae124e9: Return versioned structured results from finite read-only CLI routes when `--json` is selected.
- f810217: Clarify that `skillset update` owns only registered source-preserving provider-format migrations and refuses ordinary source-driven drift.

## 0.16.5

### Patch Changes

- 6b01f98: Allow explicit activation probes in `skillset test` declarations to invoke Claude, Codex, or Cursor through the shared `skillset try` harness, assert literal response facts, classify provider and assertion failures, and retain raw evidence in the XDG-backed runtime-test cache.
- 46f2862: Replace the implementation-shaped `runtime-tester` command with `skillset try`, including direct prompt execution, retained status/tail/list workflows, `SKILLSET_TRY_*` overrides, and XDG-backed `.skillset/cache/runtime-tests/` reports.

## 0.16.4

### Patch Changes

- 121c5af: Normalize equivalent Claude, Codex, and Cursor plugin candidates during whole-repo adoption, and diagnose divergent or ambiguous candidates before writing source.
- 753cf43: Resolve external marketplace repositories into a deterministic XDG Git cache with portable lock provenance, strict revision validation, and clean-CI check/update support.

## 0.16.3

### Patch Changes

- 8e6a698: Add `skillset change migrate` for converting legacy frontmatter pending entries to reason-only ledger entries, and demote the `change-entry` schema docs to compatibility-only recovery guidance.
- 8e6a698: Add schema-versioned change ledger reader support for reason-only provenance events.
- bf17d71: Extract lookup and runtime tester CLI command islands from the shared CLI core.
- 8f5fcdc: Fix `skillset test` activation probes for Cursor by treating Cursor project agents as native Markdown outputs, and add `select.agents` for project-agent test selection.
- 7e828dc: Include Cursor in the default provider target plan so omitted `compile.targets` builds Claude, Codex, and Cursor outputs by default.
- 1463ea2: Render Cursor as a first-class provider target with native plugin, marketplace, skill, rule, agent, hook, and MCP outputs backed by provider registry evidence.
- 6543594: Complete the Cursor provider cutover across runtime tester, import/adopt, provider-format conformance, setup, lookup, Workbench diagnostics, docs, and self-hosted generated output.
- cff89f4: Add Cursor to the shared target vocabulary, schema contracts, lookup surfaces, and core provider plumbing.
- ea272e0: Add explicit `skillset dev --watch --apply` write mode that reuses build ownership, backup, and restore safeguards while keeping default watch mode read-only.
- 9e2b7c6: Add inline adaptive hook runtime context delivery while reserving toolkit-backed hooks until helper provenance is ready.
- 6df1d3b: Rename the built-in provider facts package to `@skillset/registry`, then add structured hook provider evidence, classifier-backed native hook lift diagnostics during import/adopt, and plugin adaptive hook `run.env` rendering with deterministic shell assignments.
- 4b04ab5: Add the managed XDG known-Skillsets index used to remember local checkout identities for future marketplace repository resolution without committing local filesystem paths.
- 8e6a698: Append `release.applied` ledger events during `skillset release apply` and derive release state from ledger evidence when present.
- daab572: Support inherited Skillset license declarations, local source `LICENSE.txt` files, `license: none` opt-outs, and managed generated `LICENSE.txt` outputs for plugin bundles and skill roots.
- e786cc3: Add read-only `skillset marketplace check` readiness reports for local and known-index external marketplace entries, including generated-output freshness, target support, JSON output, and not-ready diagnostics.
- 08e64b4: Add marketplace `sha` source support, lock provenance, and stale/pinned readiness diagnostics for `skillset marketplace check`.
- 17c221d: Add `skillset marketplace update` to render provider-supported marketplace indexes from Skillset marketplace source, refresh marketplace provenance in the existing root `skillset.lock`, and support mixed local/external Claude catalog entries through derived git-subdirectory sources.
- 6df1d3b: Keep native hook companion JSON files such as `hooks/hooks-cursor.json` from being misclassified as adaptive hook units during plugin adoption.
- 7ba60b7: Retire app-level core re-export facades and add a package ownership guard so CLI modules import owned package APIs or documented package internals directly.
- 02dfdfa: Move default generated plugin output to the plugin-first `plugins/<plugin>/<target>/` layout, with root-level Claude marketplace output and compatibility for explicit provider output roots.
- d542328: Replace the retired `tool_intent` contract with portable `tools` policy frontmatter, including provider-native overrides, schema validation, lookup docs, and generated target metadata.
- 85e6a5c: Document and prove project-agent orchestration compatibility by tying Claude native agent skill metadata and Codex skill-loading prefaces to activation probe evidence.
- 8e6a698: Cut change authoring commands over to reason-only pending entries backed by ledger events.
- f1f8a4a: Stop scaffolding tracked `.skillset/cache/.gitignore` sentinels now that operational cache payloads are XDG-backed.
- 771eba8: Stop treating retired provider-first plugin output roots as importable or conformance-relevant paths now that generated plugin output uses the plugin-first `plugins/<plugin>/<provider>` layout.
- 886998f: Share retained-run cache plumbing between `skillset test` and `skillset runtime-tester`.
- ed41dce: Fail loudly when `skillset runtime-tester --plugin` names an unknown or unsupported plugin.
- 816f3cb: Add `skillset runtime-tester` for retained non-interactive Claude and Codex prompt runs against isolated generated output, with Claude setting sources configurable by CLI flag or environment variable.
- da413f7: Render adaptive hooks with `context.strategy: toolkit` through an internal `skillset hooks context` runtime helper, proving helper-backed context delivery before the public toolkit package boundary lands.
- 1caebf3: Render adaptive hook `context.strategy: toolkit` wrappers through the published `skillset-toolkit` runtime context bin.
- 8b7f0f5: Add a shell-friendly `@skillset/toolkit` runtime context CLI for JSON and env output.
- 49dad00: Document and verify the toolkit runtime context support matrix through lookup output, schema examples, and adaptive hook fixtures.
- e2cbe8b: Promote the runtime context helper into the private `@skillset/toolkit/runtime` workspace package so hook scripts can build against the same typed provider context model the CLI uses.
- e0918ae: Add the portable tools capability registry and realization planner: registry facts record realization tier, surface, emitted field/rule family, diagnostics, and evidence per provider and aspect; renderers, render results, `skillset lookup skill tools --compat`, and `skillset explain` consume those facts; Cursor skills now receive the `.skillset.tools.yaml` metadata sidecar and Cursor tools overrides are validated at lint/build.
- 571d094: Enable `compile.unsupportedDestination: warn`, `skip`, and `force` for unsupported or lossy render results while failed render results still block every policy and selected soft policies remain visible in diagnostics plus lock provenance.

## 0.16.2

### Patch Changes

- f40a0ae: Add adaptive hook frontmatter attachment parsing and nearest-first source resolution.

## 0.16.1

### Patch Changes

- 544e75a: Store output-safety backups in per-run Git object stores while keeping existing restore commands unchanged.
- 3d70094: Add `skillset lookup` as a read-only static reference command for source fields, hook events, and target compatibility facts.
- dcf0291: Fix root native plugin adoption so `plugin:.` imports lift into `.skillset/plugins/<name>/` without copying root workspace config into plugin source.
- 6fe883c: Use root `skillset.yaml` plus `.skillset/` as the only authoring workspace layout, and add first-class named partials with workspace/plugin resolution, ambiguity diagnostics, and recursion cycle checks.

## 0.16.0

### Minor Changes

- 1f9198e: Make `skillset ci` report package Changesets issues alongside Skillset change-entry coverage.
- fad1771: Add preview-only `skillset dev --watch` for first-author source diagnostics and generated-output drift.
- 3c0b52b: Add maintainer-only `skillset providers check`, `skillset providers diff`, and `skillset providers update` commands for comparing adopted provider schema snapshots to live upstream sources, reviewing destination-format evidence, and refreshing checked-in schema provenance through an explicit `--yes` update.

### Patch Changes

- 94113e3: Move dedicated Skillset workspace change state to `skillset/changes` while ordinary workspaces continue using `.skillset/changes`.
- 47f5cc6: Derive safer automatic XDG cache bucket keys from hashed host-and-path checkout identity so ordinary workspaces no longer need `workspace.cacheKey`.
- 88d1199: Move Skillset-owned operational output paths to `.skillset/cache` and align deterministic output safety with the new cache boundary.
- dbbc7bd: Improve provider destination-format update diagnostics with user-facing source, output, and next-step guidance.
- d9b8d89: Add a provider destination-format migration registry for compatible, safe mechanical, and manual-review update paths.
- 964d4fa: Add adopted provider destination-format snapshots for Claude and Codex surfaces and route feature-registry evidence through those offline snapshots.
- bd10898: Wire safe provider destination-format migrations into `skillset check --fix` and the new `skillset update` preview/write command.
- 80c1ed9: Connect feature-registry target support rows to adopted provider destination-format, schema, and manual-overlay snapshot evidence.
- 438544f: Add adopted rolling-latest Claude and Codex provider schema snapshots with deterministic hashes and docs-only manual overlay records.
- a6df6a9: Refresh provider-source and render-result wording so feature registry output and docs use provider/destination vocabulary consistently.
- f15fdb8: Add the private Skillset schema contract package and align source validation with the descriptor contract, including stricter empty `allowed_tools` handling plus shared hook and pending change-entry schemas.
- 2c75777: Route compiler config and frontmatter parsing through shared schema validation.
- c0da87d: Generate checked-in Skillset schema reference artifacts and maximal examples from the shared schema contract package, and scaffold workspace manifests with a YAML language-server schema reference.
- 5619fe5: Add `skillset init --layout root` so existing repositories can explicitly opt into the root `skillset.yaml` plus `skillset/` source layout while keeping nested `.skillset/` as the default init scaffold.
- 259d195: Scaffold ignored operational cache and snapshot directories with tracked `.gitignore` sentinels.
- 61d82d3: Validate skill, agent, and instruction frontmatter through the shared schema contracts.
- 168b35d: Move deterministic test declarations into active source-root `tests.yaml` files and replace the retired `source`/`assertions` shape with selector-driven `select` and `checks` declarations.
- c86e9ad: Route Workbench workspace checks through the shared schema contract surface.
- 20de2d7: Add XDG path helpers and stable repository cache-key support for Skillset-owned operational state.
- 69bcfcc: Back Skillset operational cache paths with the repo XDG cache bucket while preserving logical `.skillset/cache/...` paths in reports, locks, isolated builds, tests, and generated guidance.

## 0.15.1

### Patch Changes

- a4d9350: Stage dedicated workspace test runs from `skillset.yaml`, `skillset/`, and `changes/` instead of copying the whole repository, and rename generated lockfiles from `.skillset.lock` to `skillset.lock`.

## 0.15.0

### Minor Changes

- 55504e5: Add configurable prompt argument placeholders for skill Markdown. `{{$ARGUMENTS}}`, `{{$ARGUMENTS[0]}}`, `{{$ARGUMENTS[1]}}`, and `{{$ARGUMENTS.name}}` now adapt to native Claude placeholders and a terse Codex instruction shim, with `compile.features.promptArguments: false` available to reject the feature. Adoption also normalizes raw Claude `$ARGUMENTS` forms to these Skillset placeholders so imported skills can build for Claude and Codex.
- 7aad82e: Add `skillset new` for preview-first source-unit scaffolding, including skills, project agents, plugin-container placement, and common skill support presets.

### Patch Changes

- d1e478d: Split the public `skillset check` and `skillset verify` commands. `check` now owns source/workspace authoring correctness, while `verify` owns generated-output freshness and isolated output verification.
- 5182d72: Add Workbench compatibility diagnostics for adapter conformance and feature-registry drift.
- 01424af: Introduce the private Workbench diagnostic primitives that back the new `skillset check` authoring-correctness surface.
- 9243321: Document the Workbench check presets and register the feature evidence used by generated Skillset guidance.
- 49f2975: Add Workbench Markdown diagnostics for nested backtick code fences so skill and reference docs can catch broken rendered examples before build output is trusted.

## 0.14.0

### Minor Changes

- 205c0c2: Flatten Skillset pending change entries from `changes/pending/*.md` to `changes/*.md`, keeping applied history, release records, and release state as JSON/JSONL ledger files in the same committed change directory while leaving generated-output provenance in `.skillset.lock`.
- 97d723d: Cut setup and import flows to the 1.0 workspace layout: `init` now scaffolds ordinary `.skillset/skillset.yaml` workspaces, `create` defaults to dedicated `skillset.yaml`/`skillset/` repos, and imports resolve the active source root.

### Patch Changes

- 78fd845: Add `skillset change amend <@ref>` so applied change-history wording can be corrected through an append-only amendment ledger and regenerated changelogs without rewriting original history.
- 6c155a9: Show source-suggestion diagnostics in Skillset CI reports.
- 1c58a8a: Explain generated `CHANGELOG.md` drift as a managed projection issue, pointing contributors to `skillset change reason <@ref>` before release and the planned amend flow for released history.
- 3e816ae: Add `skillset release amend` for append-only release metadata corrections.
- 8d38a39: Track skill partial dependencies in generated lock provenance and source hashes.
- a2d6f8e: Add `skillset suggest-source` for clean generated skill body recovery.
- a01bfd4: Refresh workspace-layout diagnostics and adoption reporting so current ordinary and dedicated Skillset workspaces are described with the 1.0 workspace marker language instead of legacy config paths.
- fe3bad1: Support Skillset 1.0 workspace detection for ordinary `.skillset/skillset.yaml` workspaces and dedicated root `skillset.yaml` workspaces.

## 0.13.5

### Patch Changes

- 9ebda21: Rename the internal render-result model vocabulary (lowering outcomes → render results). The `.skillset.lock` files now use the `renderResults` field, the `skillset-render-result@1` schema stamp, and the `rendered` status value; `skillset explain`/`doctor` and adopt report output use render-result labels.
- e876b7a: Cut the unsupported-render compile policy key from `compile.unsupported` to `compile.unsupportedDestination` with no legacy alias. Policy diagnostics now read "unsupported destination policy blocked …" and reference the new key.
- fefdf04: Add a `destination` dimension to render-result data so `target` always means the provider/runtime adapter (`claude`/`codex`) and `destination` names the concrete output artifact/scope under it (e.g. `skill`, `plugin-manifest`, `instruction`, `agent`, `target-native-island`, `skill-frontmatter`, plugin feature artifacts). The field flows through `.skillset.lock`, `skillset explain`/`doctor` JSON, and the explain/doctor text lines (`featureId -> destination`).
- 23b6ade: Refresh adopter-facing docs and self-hosted Skillset guidance for the derive/render/destination vocabulary, and rename the feature-registry `loweringOwner` field to `renderOwner` and the `lowering-outcomes` feature id to `render-results` (feature doc renamed to `docs/development/features/render-results.md`). Historical ADRs and the deterministic-projection concept are deliberately preserved.
- 27785ce: Add a terminology guard (`bun run terminology:guard`, wired into `bun run check`) that blocks retired derive/render/destination cutover vocabulary from active source, docs, generated guidance, CLI output, schema names, and tests, with explicit allowlists for historical ADRs and deferred concepts. Also reword the adapter-conformance status-mismatch message from "support lowered with" to "support rendered with".
- 1b896c1: Load repo source from the unified `.skillset/src` layout, migrate self-hosted guidance and fixtures to that layout, and normalize old-layout Git baselines during CI comparisons.
- 1683ec4: Split workspace build configuration from root source metadata. Root `.skillset/config.yaml` now accepts workspace/build keys only, root source identity and support metadata live in `.skillset/src/skillset.yaml`, setup commands scaffold both files, source hashes include both roots, and a limited local migration script can move early Skillset repos to the unified `.skillset/src/` layout.
- ec951f0: Update `skillset init` and `skillset create` scaffolds for the unified `.skillset/src` layout. Setup now creates placeholders for the main source families (`agents`, `hooks`, `plugins`, `rules`, `shared`, `skills`, `_claude`, and `_codex`) by default, and `--include` is reserved for the optional CI workflow.

## 0.13.4

### Patch Changes

- 26b2c3a: Report stacked pending change evidence in `skillset change check` while preserving strict stale-evidence failures.

## 0.13.3

### Patch Changes

- 76504a1: Document the private scoped-package publish posture for the core, lint, and transforms workspaces.
- d90bfef: Move authoring inspection and lint orchestration into the core package while keeping CLI compatibility shims.
- 9d4b379: Return structured check drift results from the core API while preserving CLI and helper failure behavior.

## 0.13.2

### Patch Changes

- fad23b6: Update GitHub workflow actions to Node 24-compatible major versions.

## 0.13.1

### Patch Changes

- 80bf65d: Harden package release automation with immutable workflow action pins and tag-authoritative GitHub release creation.
- b819ba0: Add GitHub-owned package release automation with Changesets version PRs, Bun publishing, and registry verification.
