---
description: Skillset collection refactors plan a fold of a skill into a reference playbook, or the extract that undoes it, compile the change in a disposable workspace, and write it only for a reviewed digest.
---

# Collection Refactors

Cross-command workflow reference; no registry feature id.

A collection changes shape as it grows. A skill that turned out to be one step of another skill reads better as a reference playbook of that skill. A playbook that people keep asking for by name reads better as a skill of its own. [`skillset refactor`](../cli/refactor.md) plans both changes, shows what each one costs, and writes a plan only after a person has reviewed it.

```text
skillset refactor fold .skillset/skills/true-wheel .skillset/skills/tune-gears/references/true-wheel.md
skillset refactor extract .skillset/skills/tune-gears/references/true-wheel.md .skillset/skills/true-wheel --description "True a wobbling wheel."
```

- `fold` takes the directory of a shipped skill and a destination of the form `<skill>/references/<name>.md` inside another shipped skill. The body of the folded `SKILL.md` becomes that file. Every other file of the folded skill moves under `<skill>/references/<name>/` with its path kept, so no name can collide with a file the destination already has.
- `extract` takes such a playbook and a new directory directly inside a skill collection. The playbook becomes the body of the new `SKILL.md`, and files under `references/<name>/` move to the root of the new skill. `--description` is required, because menu text is authored. The planner never derives it from the playbook.

Both run as a preview unless a reviewed digest is given. The preview uses no model, no decision service and no network. The only process it starts is the local `git check-ignore` query that every build makes.

## What a Plan Shows

| Part | Holds |
| --- | --- |
| Mapping | Each authored file and where it goes, as `entry` (the `SKILL.md` or the playbook) or `companion`. |
| Rationale | Why the files land where they do. |
| Links rewritten | Each Markdown link destination the plan rewrites, with the file it is in, the destination as written and the destination it becomes. |
| Generated output | The generated files the change adds, changes and removes, as the isolated compile produced them. |
| Evaluations | Eval cases and activation probes that belong to an affected skill, with what the change does to each. |
| Direct entries lost | For each target, whether the folded skill can no longer be invoked by name and can no longer be chosen from the menu. An extract loses none. |
| Context | Menu text against loaded text, in characters as [lint facts](../../development/features/lint-facts.md) count them. Menu is the descriptions a target loads up front for the skills the plan touches. Loaded text is what a reader opens to reach the moved content: the entry body, plus the playbook when there is one, each as rendered. Where a target does not render the home of the content, the loaded text is printed as `unreachable`, never as a number. |
| Permissions | For every target that renders the old home or the new one: whether only a person can invoke it before and after, the tool grants the content had that its new home lacks, the grants its new home adds, the denials its new home lacks, and whether the target renders the content for the first time or no longer renders it. A side a target does not render is printed as `not rendered`. |
| Other placements | Each sibling skill of the destination that could hold the playbook, leaving the skill as it is, and leaving it as a skill only a person can invoke, each with its cost. Only the selected placement is compiled. |
| Isolated compile | The three states described below. |
| Rendered text compared | For each reader of an output, how many moved files were compared as rendered before the change and after it. The JSON result lists each pair of rendered files under `renderedComparisons`. See [Rendered Text](#rendered-text). |
| Lint findings | What the change adds to, changes in and removes from `skillset check --only lint` under the workspace's own policy. See [Lint Findings](#lint-findings). |
| Tasks | Work the plan leaves to a person. None of it is written. |
| Refused | Why the plan cannot be written, when it cannot. |
| Plan digest | What `--reviewed` takes. It covers every part above, and the SHA-256 and permission bits of each file the plan moves and of the destination's `SKILL.md`, which the JSON result lists under `inputs`. |

`--json` prints the same plan as one result document, without file contents.

Context and permissions are read from a render of the changed source. When the change does not compile, because that source does not render or a file is in the way of its output, the plan prints `not observed` in their place and reports no number, no grant and no task that rests on one. The plan's `observed` field is then `false`.

A fold makes the menu shorter and the route longer. Whether that is a better collection is a judgment the numbers don't make: a fold removes a description that requests were matched against, and nothing sends a reader to the new playbook until someone writes that sentence. The plan lists both as tasks.

## Lint Findings

The plan runs [lint](../../development/features/lint.md) on the current source and on the changed source, with the same [policy](../../configuration/lint-policy.md) on both sides, and lists the difference:

- **Added** and **removed** findings are on one side only. A finding about a file the plan moves is removed at the old path and added at the new one, because overrides and exceptions go by path.
- **Changed** findings come from the same rule, for the same skills and file, and say something else than before, such as another measured value or severity, or the same thing on more or fewer targets. When neither side's targets include the other's, or only one side names targets, the finding is listed as added and removed instead. A finding whose line alone changed is not listed.
- **Rules that could not judge everything**, before or after, are named, because a finding of theirs can be missing from the list.

The plan says why it has no comparison when the policy can't be used or the changed source does not render. A file in the way of the generated output refuses the plan, and the comparison is still there. A lint finding never refuses a plan, even an error, so read this part before you write. `workspace/grant-widened` compares against a Git commit and is not judged here; the permissions part shows tool grants.

The digest covers the findings. A policy edit that changes them makes a reviewed digest stale.

## What Stays a Task

The planner rewrites what the [move and rename machinery](skills.md) already rewrites: marked path references and structured fields. It also rewrites a Markdown link destination, in a file the plan moves, when the build's Markdown parser reads it as a link that resolves exactly to a file the plan moves. An inline link, an image and a reference definition are rewritten, a query or fragment is kept, and a destination written with a leading `./` keeps it. The same text in a code span, a code fence, an escaped bracket such as `\[text](path)`, an HTML comment, an HTML block or plain prose is not a link and is left as written. A fold moves no declared [resource](resources.md): a link to a resource that both skills declare from the same file to the same place is rewritten to the destination's own copy. It never edits prose. These are listed as tasks instead:

- Text in the destination that says when to read the playbook. The description the fold removes is quoted, so its wording is not lost.
- Whether the destination's description should name what the folded skill handled.
- A plain mention of the folded skill in another document.
- A plain mention of a moved file by its old path, or of a moved directory such as `references/` or `cd scripts`, in the entry or in any companion. Each task names the document that holds the mention. A Markdown link to a moved file is not a plain mention, whether the plan rewrites its destination or the destination still resolves as written, as a link between two companions does.
- For an extract, a mention in the playbook or its companions of a file that stays in the host skill, of a file the host gets from its `resources`, or of the host's entry as `../SKILL.md`, and a mention in the host's remaining documents of a file that leaves. A bare `SKILL.md` is not listed, because it is as likely the new skill's own.
- Tool grants the destination lacks. The plan adds none.
- Tool grants the destination has and the moved text did not. Its steps run with them after the change.
- A target that renders the destination and not the folded skill, where the moved text becomes reachable for the first time, and a target that renders the folded skill and not the destination, where the moved text becomes unreachable.
- A positional placeholder past the first argument, such as `$2`, which is as likely an amount of money.
- A fence line such as `` ```! `` that the Markdown parser reads as the text of another code block. The plan does not refuse it, and says so.
- The same two cases where only the rendered entry shows them, because a partial or a variable brings the text in. The task names the rendered file and who reads it.
- A moved file whose rendered text could not be compared before and after: a reader that gets the file on one side only, or a change that did not compile. The plan says what was not compared and never reports it as compared.
- Activation probes that expect the folded skill.
- Frontmatter of the folded skill other than `name` and `description`, which a reference file cannot carry and the fold drops. Comments in that frontmatter are dropped with it, and each is quoted.
- A file the plan rewrites whose permission bits are neither `644` nor `755`. A rewritten file keeps whether it can be executed and no other bit. A file that is only moved keeps its mode.
- The name itself. Every fold plan says that releasing the fold's change entry gives the folded selector release history, after which no extract can use the name again.
- A change record. `skillset check --ci` names each uncovered scope after the write.

## What Is Refused

A refused plan still shows every part it could work out, exits with status 1, and cannot be written by any digest. A write given the digest of a refused plan stops with `plan is refused` and lists each cause. Clear the cause and plan again.

| Code | Cause |
| --- | --- |
| `hooks` | The folded skill carries hooks. A reference cannot. |
| `evaluations` | The folded skill owns eval cases. Move them to the destination or retire them first. |
| `resources` | The folded skill declares a resource the destination does not declare from the same source file to the same place. Two skills that declare the same file to the same place fold without a refusal. |
| `plugin-reference` | A file that moves to another plugin, or out of every plugin, holds a `plugin:` reference or partial. The same name would be read from another plugin, or from none. |
| `link` | A Markdown link the move would break and the planner does not rewrite: a link to a moved file in a form it cannot rewrite, a link to a directory of moved files, a link to a resource the folded skill declares and the destination does not declare from the same file to the same place, an extracted playbook's link to a file that stays in the host, or a remaining host document's link to a file that leaves. |
| `skill-syntax` | The entry has `$ARGUMENTS`, a positional `$0` or `$1`, a `$name` that its `arguments` field declares, a `${CLAUDE_*}` substitution, a command written as ``!`command` `` anywhere in a line, or a fenced code block whose info string starts with `!`. Claude fills these in or runs them only in a skill's own `SKILL.md`, so a fold would leave them as plain text and an extract would start to fill them in or run them. The fenced block is found by the Markdown parser, so a tilde fence, a longer fence and an indented fence count. The rest is matched lexically, as in the import report, and includes code fences. The same scan runs on the entry as each target renders it, before the change and after, so a command or a placeholder that a partial or a variable brings in is refused too. That refusal names the rendered file, who reads it and the line of the rendered file. |
| `preprocessing` | The folded skill sets `skillset.preprocess: false` and its body has a [preprocessing](../source/preprocessing.md) token: a partial, a marked link, a Skillset variable, or a triple-brace escape of one. A reference file has no frontmatter, so the build would expand what is literal text today. A companion keeps its own frontmatter and is not affected, and a host that turns preprocessing off does not govern its playbooks, so an extract has no such hold. |
| `location-variable` | A Markdown document the plan moves has `{{parent.dir}}`, `{{parent.tree}}`, `{{skillset.source_path}}` or `{{skillset.source_dir}}`, or `{{parent.name}}` when the name of its directory changes. The build fills these in from where the file is, so the same text would render differently after the move. It is refused instead of listed, because a task would let a write change rendered text that no part of the plan shows. An escaped `{{{...}}}`, `{{skillset.source_root}}` and a document with preprocessing off are not matched. |
| `rendered-text` | A moved file would not render as it does today, and no part of the plan accounts for the difference. The message names the source file, who reads the output, the two rendered files and the first line that differs, with a short excerpt of each side. A location variable inside a partial is the usual cause. See [Rendered Text](#rendered-text). |
| `live-reference` | The folded body has a live reference token. A playbook is not known to expand it the same way. |
| `agent-reference` | An agent lists the folded skill. A reference cannot be listed. |
| `config-reference` | Workspace or plugin config names the folded skill's selector, such as a distribution source or a `plugins.internal_use` selection. |
| `pending-change` | A pending change entry names the folded skill. |
| `explicit-only` | The change would let a model reach text a person held back. A fold is refused when, on any target, only a person can invoke the folded skill and a model is offered the destination. It is also refused when only a person can invoke the folded skill somewhere and a model is offered the destination on a target that does not render the folded skill. An extract out of a skill only a person can invoke is refused. |
| `denied-tools` | The old home of the content denies a tool that its new home does not. Denials are compared as written. An extract out of a skill with a denial is refused, because the plan writes a skill with none. Where Claude does not render the old home, its denial is read from source, `tools.claude.deny` and portable keys such as `shell: false` alike, and the plan is refused when Claude renders the new home without it. |
| `generated-output` | Generated output is not current, so the plan cannot tell its own effects from a pending rebuild. Run `skillset build` first. |
| `isolated-compile` | The change did not compile in the disposable workspace. A path in the message is shown from the workspace root, so the same failure gives the same digest every time. |

Some requests have no plan at all and fail with a message: a source or destination outside the source tree or the workspace, a path that crosses a symbolic link, a link inside the folded skill, a destination that already exists, a fold whose destination skill already has a `references/<name>/` directory, a draft or a skill with a paired draft, a fold of a skill into itself, a `node_modules` directory inside the files to move, which the disposable workspace does not copy, a playbook that opens with a frontmatter fence, an entry that starts with a byte order mark or is not valid UTF-8, a text document that is not valid UTF-8 and would have to be rewritten, an extract without a one-line description, and an extract to a name whose release history belongs to an earlier skill.

## Isolated Compile

The plan is applied to a copy of the workspace in a temporary directory and compiled there. The workspace itself is not written. The plan compares three states:

| State | Is |
| --- | --- |
| `before` | The current source, rendered. |
| `intermediate` | The changed source, rendered but not yet written. |
| `final` | The files the build wrote in the copy, read back from disk. |

Each state lists its live skills and a digest of the path, mode and bytes of every rendered file the build owns whole. Lock files are left out of the digest, because a lock records the build that wrote it.

`rebuild identical: yes` means the written output equals the derived output and a second derivation of the copy agrees. That proves reproduction only. It does not show that an agent behaves the same after the change, and the plan says so wherever it prints the result.

## Rendered Text

The holds above read authored text, and authored text does not show what a partial or a variable expands to. So the plan also reads what the build renders. It has both renders already: the current source and the changed source in the disposable workspace.

Each moved file is compared as rendered before the change with the same file as rendered after it, once for each output of the skill that holds it. An output before is paired with the output after that keeps its skills in the same directory, or, for a move between plugins, with the one that has the same readers. A file other than Markdown is compared byte for byte. A Markdown document may differ only in these ways:

- A link destination the plan lists under links rewritten.
- A link destination or a rendered path reference, the `@path` a [marked link](../source/preprocessing.md) becomes, that still names the same file: a file the plan moves, at the place it lands, or a file both skills hold at the same place with the same bytes, as a shared resource is.
- For the entry, the generated frontmatter it gets or loses, the blank lines directly under it, and whitespace at the end of the text. A companion keeps its header byte for byte.

Any other difference is refused as `rendered-text`. Link destinations and path references are found lexically, by the same pattern on both sides.

The plan reports what it compared and nothing more. A pair that was compared and differs is a refusal. A pair that could not be formed is a task. A file that no output holds on either side is not rendered and is not listed. A file that is rendered on one side only is a task: the build leaves a `CHANGELOG.md` out of a skill's root, for example, and renders the same file once a fold has moved it under `references/`.

## Writing a Plan

```text
skillset refactor fold <from> <to> --reviewed sha256:<digest> --yes
```

`--yes` requires `--reviewed`, and `--reviewed` requires `--yes`. No other flag selects a write.

The preview prints the command that writes its plan, quoted for a POSIX shell, with `--root` when the preview was given one. A description that holds a control character cannot be printed on a shell line, so the arguments are printed as a JSON array instead.

Before anything is written the plan is made again from the current workspace. When its digest is not the reviewed one, the command stops with `plan is stale` and writes nothing. The digest covers the bytes and mode of each file the plan moves and of the destination's `SKILL.md`, and the whole compile. An edit to any other source file the build reads makes generated output stale, which a plan refuses, so it changes the digest too. A file the build does not read, such as a note outside the source tree, is outside the digest by design: the plan neither reads nor writes it. The plan is then made once more inside the write, and the write stops if that one differs.

The transaction then checks the files themselves. Each file the plan moves is secured first and compared with the bytes and mode the plan read, and the destination's `SKILL.md` is compared with the text the plan read, both before the first write and before the transaction commits. An edit made after the last plan stops the write, puts every file back and is kept.

The write is one [workspace transaction](output-safety.md#interrupted-writes). A failure partway puts every file back. A process that dies without that chance leaves a journal directory, and the next confirmed write rolls it back first. A plan that was current before the failure is current again afterward, so the same digest still writes it.

Files the plan does not name are not touched. That holds for untracked files, unmanaged files beside generated output, and other skills.

Running the same command again after a write does nothing: when the source is absent and the destination exists, the plan's state is `applied` and no file is written. A source directory that holds no file counts as absent. A write removes the directories it empties and leaves a directory that was already empty, so a folded skill with an empty directory leaves that directory behind and the same fold still has nothing to do.

## Fold Then Extract

An extract after a fold, with the original description, returns the same directory layout, the same companion files byte for byte, and the same `SKILL.md` body, with each rewritten link destination as it was written, a leading `./` included. A fold removes every directory it empties, in source and in generated output, so the same fold run again is a no-op. It does not restore:

- Any frontmatter field other than `name` and `description`: tool grants, invocation limits, resources, and so on.
- The description itself, unless you pass the same text.
- Prose that was edited by hand to route to the playbook.
- The selector's standing in the change ledger. A refactor appends no ledger event, so a fold reads as a removed unit and an extract as an added one.

A fold gives up the name. A skill with release history cannot be extracted back to its old name, and a skill without any gets some as soon as the fold is recorded as a change and that entry is released. Every fold plan says so before the fold is written, whichever case applies.

## Replaying Requests, References and Permissions

Whether requests still arrive at the right text is measured with contributor tooling, not by the command. A plan carries what those tools read, under `replay`:

- `mapping` has the shape of a [`catalog-route-mapping@1`](../../development/catalog-routes.md#mapping) from a menu `before` to a menu `after`: the folded skill is `merged` into the destination with the playbook as its `reference`, and an extract is a `split`.
- `references` gives each moved file's path inside its skill before and after, for a request that expects a file.
- `permissions` repeats the per-target permission changes.

Snapshot the menu before and after the write, add held-out requests, and compare them with the [catalog route comparison](../../development/catalog-routes.md). Use the [behavior trace check](../../development/behavior-traces.md) to require that a trace opens the mapped playbook. `scripts/__tests__/refactor-replay.test.ts` does both on an invented workspace. Neither tool starts an agent, so a replay is a statement about menu text and recorded actions.

## Extending the Planner

Only `fold` and `extract` exist. The rest of this section describes how other refactors would fit; none of it is implemented.

A refactor is a set of file mappings with roles, a list of holds that a mapping cannot carry, and a description of what a person reads. The planner turns the mappings into moves and updates, hands them to the same machinery `move` and `rename` use for reference rewriting and for the isolated compile, and derives the rest of the plan from observations of the two compiles. A new refactor supplies its endpoints, its holds, and its entry in the replay mapping.

- **Split** would turn one skill into two or more. Its endpoints are a set of sections or files per new skill. The planner cannot choose which requests go to which part, so each part needs its own authored description, and the replay mapping is a `split` whose requests each need a destination. Shared companion files are the hard case: a file two parts need either stays with one part and becomes a task for the other, or becomes a shared resource, which is the next refactor.
- **Share** would lift a file that several skills carry into `shared/` and declare it as a resource on each. Its holds differ from a fold's: files that differ by a byte are refused instead of merged, and a plugin skill cannot reach workspace `shared/` material without the declaration the [resources](resources.md) contract requires. No direct entry is lost, so the plan would report context and collateral only.
- **Move** of a playbook between two skills, without a skill appearing or vanishing, is a fold's file mapping without the entry rewrite. It loses no direct entry and removes no menu text. The existing `skillset move` moves whole skills between collections and would stay as it is.

Each of these should keep the rules the two existing refactors follow: authored intent is never inferred from prose, an ambiguity is refused or listed as a task, other placements are shown with their costs, and a write needs the digest of the plan that was reviewed.

## Limits

- One refactor per plan. Two folds are two previews and two writes.
- The folded skill's body is moved as written, byte for byte, with the line endings it has. An extract writes its frontmatter with the playbook's line endings. Headings are not renumbered, and no text is rewritten other than marked references and the Markdown link destinations described above.
- Denials are compared as written. A destination that denies the same tool under another spelling is still refused.
- A `{{this.*}}` variable in a folded body reads frontmatter the fold drops. The build then fails on the missing field, and the plan is refused as `isolated-compile` with that message.
- The comparison of rendered text covers the files the plan moves. A file that stays is not compared, and neither is a file no target renders.
- A link is followed only inside the files the plan moves and the host skill. A link from an unrelated document to a moved file is not found by the planner; the build refuses a bundle link that resolves to a missing file.
- The replay mapping names skills by id, as the route comparison does. Two plugins with a skill of the same id cannot be told apart in it.
- Two edits made after the plan inside the write are not detected, in the time between that plan and the end of the transaction, which is one verification of generated output and the file operations. A source file the plan neither moves nor writes, other than the destination's `SKILL.md`, is left as edited, and the generated files written then describe the source as it was planned, so the next `skillset check` reports them stale. A generated file edited by hand in that time is overwritten, as any build would overwrite it.
