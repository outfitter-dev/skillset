---
description: Skillset reconciliation safely resolves managed generated edits against their canonical source projection.
---

# Reconcile Generated Edits

Cross-command workflow reference; no registry feature id.

Reconciliation resolves a conflict between [canonical source](../../glossary.md#canonical-source) and a managed [generated output](../../glossary.md#generated-output). It uses `skillset.lock` and the current [render](../../glossary.md#render) to identify ownership, preview a direction, and refuse reverse mappings that could lose meaning.

There is no source key for reconciliation. The existing source file, lock, expected rendering, change ledger, and release history remain authoritative.

## Choose a Direction

```bash
skillset reconcile .claude/skills/review/SKILL.md --use output
skillset reconcile .claude/skills/review/SKILL.md --use output --yes

skillset reconcile .claude/skills/review/SKILL.md --use source
skillset reconcile .claude/skills/review/SKILL.md --use source --yes
```

`--use output` accepts an eligible generated Markdown body edit into the source file that owns it, then rebuilds the affected generated [projection](../../glossary.md#projection). `--use source` discards the generated edit and restores the current source projection. Both preview by default and require confirmation or `--yes` to write. An eligible `--use output` preview prints a `proposed source patch`, the unified diff of the authored file; the confirmed run writes that change. An edit to several rule sections of one `AGENTS.md` gives one patch that covers each rule's file, and the confirmed run writes all of them or none.

Omitting the path or direction can prompt in an eligible interactive terminal. Automation must supply both. The generated [`reconcile` reference](../cli/reconcile.md) owns exact syntax.

## Eligibility

Output-wins accepts a body edit to generated Markdown when each edited part comes from one authored file:

| Generated file | Authored file the edit goes to |
| --- | --- |
| Skill `SKILL.md` | The skill's own `SKILL.md` |
| `.claude/rules/**/*.md` | The rule under `.skillset/rules/` |
| `.cursor/rules/**/*.mdc` | The rule under `.skillset/rules/` |
| `AGENTS.md` built from one rule without `paths:` | That rule |
| `AGENTS.md`, inside a rule section | The rule in the section's `source` attribute |
| Root `AGENTS.md`, before its first rule section | `.skillset/RULES.md` |
| `.claude/CLAUDE.md`, or root `CLAUDE.md` with `instruction_front_page: repo-root` | `.skillset/RULES.md`, or the root `AGENTS.md` in native-root mode |

Skillset renders the exact managed path from current source and compares the generated frontmatter block with the on-disk frontmatter after line-ending normalization. Any frontmatter difference, including formatting or comments, blocks reverse mapping because provider rendering can strip, derive, or transform source fields. When the edited field comes from an authored one, the refusal names it: an edit to Cursor `globs` or `alwaysApply`, or to Claude `paths`, points at `paths:` in the rule. A provider glob is never translated back into `paths:`.

Only the lines you changed move to source. Rendering rewrites relative links and `{{...}}` tokens, so an edit to a line that holds one is refused. For rules, so is any edit that would not come back the same after a rebuild. Make those changes in the authored file.

The output must also match the source it was built from, apart from your edit. When the source has changed since the last build, moving the output back would undo that change, so it is refused.

| Case | `--use output` result | Recovery |
| --- | --- | --- |
| Clean single-source body edit | Eligible, with the source patch in the preview | Review and confirm |
| Edit inside one or more rule sections of `AGENTS.md` | Eligible, with one patch for every rule edited | Review and confirm |
| Edit to a section's tag, such as `applies_to` | Refused, naming `paths:` and the rule that owns it | Edit `paths:` in that rule |
| Text added between or after rule sections | Refused, naming the rules around it | Move the text inside a section, or add it to a rule |
| Edit touches rewritten text or would not survive a rebuild | Refused | Edit the authored file |
| Generated frontmatter or metadata differs | Refused, naming the authored field when there is one | Edit canonical source fields directly |
| Source changed since the last build | Refused | Make the edit in source by hand, then use `--use source` |
| Edited body starts with a `---` line and would read as frontmatter | Refused | Edit the authored file |
| Lock is stale, corrupt, remapped, or absent | Refused | Restore trustworthy ownership first |
| Path is unmanaged | Refused | Decide ownership manually; Skillset cannot claim it |
| Edited text comes from a partial or a shared resource, or can't be traced to one source | Refused | Apply the intent to the owning source files manually |
| [Provider-native](../../glossary.md#provider-native) output has no adaptive round trip | Refused | Edit the provider-native source island |
| Other managed output or sibling [drift](../../glossary.md#drift) would be affected | Refused | Resolve the wider drift and rerun preview |
| Generated changelog changed | Refused | Use the change/release correction commands below |
| Current source no longer renders the path | Refused | Inspect `skillset explain <path>` and current configuration |

Source-wins still validates ownership and the current plan; it never overwrites an unmanaged path by pretending it is generated.

## Changelog Corrections

Generated `CHANGELOG.md` files project source-side history and are never reverse-patched:

- before release, use `skillset change reason <@ref>`;
- after release, use `skillset change amend <@ref>` for source-change wording;
- use `skillset release amend <@ref>` for release-event notes.

Then rebuild to refresh the projection. See [Changes](changes.md) and [Releases and Changelogs](releases.md).

## Writes, Errors, and Exit Behavior

Preview mode writes nothing. A confirmed output-wins operation updates the real source and rebuilds affected managed output and locks. A confirmed source-wins operation rebuilds from unchanged source. Failed safety classification, stale input, or conflicting sibling drift produces a nonzero refusal with the generated path, owning source when known, reason, and next manual action.

Reconciliation never mutates `~/.claude`, `~/.codex`, runtime trust, marketplace [activation](../../glossary.md#activation), or user/project provider settings. Reviewed settings suggestions are a distinct future feature because those files are not Skillset-owned generated output.

## CI Boundary

`skillset check --ci` can report the same ownership and output-wins eligibility for added or changed generated paths, and includes the source patch for each edited file that can move back. `skillset check --reverse` prints only those patches, for every edited file at once, and writes nothing. It can't be combined with `--fix`, which would discard the edits. The scaffolded workflow adds its report to the pull request comment. See [CI](ci.md). Neither command chooses a direction. `--fix` remains source-wins mechanical repair; automated CI source writeback is not implemented.

In JSON, `outputResolution.patch` holds the same diff and `outputResolution.authoredFields` lists each `{ key, sourcePath }` to edit instead. When a patch covers several files, `sourcePaths` lists them.

## Provenance

Reconciliation creates no second source of truth. Accepted output-wins changes canonical source, then ordinary build machinery updates generated files and locks. Source-wins changes only the managed projection. Run `skillset check --only outputs` afterward to confirm that source, output, and lock agree.

See [Output Safety](output-safety.md) for backups and restore, and [Troubleshooting](../../troubleshooting.md) for symptom-first recovery.
