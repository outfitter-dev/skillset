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
| Generated output | The generated files the change adds, changes and removes, as the isolated compile produced them. |
| Evaluations | Eval cases and activation probes that belong to an affected skill, with what the change does to each. |
| Direct entries lost | For each target, whether the folded skill can no longer be invoked by name and can no longer be chosen from the menu. An extract loses none. |
| Context | Menu text against loaded text, in characters as [lint facts](../../development/features/lint-facts.md) count them. Menu is the descriptions a target loads up front for the skills the plan touches. Loaded text is what a reader opens to reach the moved content: the entry body, plus the playbook when there is one. |
| Permissions | Whether only a person can invoke the home of the content before and after, and the tool grants the content had that its new home lacks. |
| Other placements | Each sibling skill of the destination that could hold the playbook, leaving the skill as it is, and leaving it as a skill only a person can invoke, each with its cost. Only the selected placement is compiled. |
| Isolated compile | The three states described below. |
| Tasks | Work the plan leaves to a person. None of it is written. |
| Refused | Why the plan cannot be written, when it cannot. |
| Plan digest | What `--reviewed` takes. It covers every part above. |

`--json` prints the same plan as one result document, without file contents.

A fold makes the menu shorter and the route longer. Whether that is a better collection is a judgment the numbers don't make: a fold removes a description that requests were matched against, and nothing sends a reader to the new playbook until someone writes that sentence. The plan lists both as tasks.

## What Stays a Task

The planner rewrites what the [move and rename machinery](skills.md) already rewrites: marked path references and structured fields. It never edits prose. These are listed as tasks instead:

- Text in the destination that says when to read the playbook. The description the fold removes is quoted, so its wording is not lost.
- Whether the destination's description should name what the folded skill handled.
- A plain mention of the folded skill in another document.
- A mention, inside the moved text, of a companion file by its old path.
- Tool grants the destination lacks. The plan adds none.
- Activation probes that expect the folded skill.
- Frontmatter of the folded skill other than `name` and `description`, which a reference file cannot carry and the fold drops.
- A change record. `skillset check --ci` names each uncovered scope after the write.

## What Is Refused

A refused plan still shows every part it could work out, exits with status 1, and cannot be written by any digest. Clear the cause and plan again.

| Code | Cause |
| --- | --- |
| `hooks` | The folded skill carries hooks. A reference cannot. |
| `evaluations` | The folded skill owns eval cases. Move them to the destination or retire them first. |
| `resources` | The folded skill declares a shared resource the destination does not. Two skills that declare the same resource fold without a refusal. |
| `live-reference` | The folded body has a live reference token. A playbook is not known to expand it the same way. |
| `agent-reference` | An agent lists the folded skill. A reference cannot be listed. |
| `config-reference` | Workspace or plugin config names the folded skill's selector, such as a distribution source or a `plugins.internal_use` selection. |
| `pending-change` | A pending change entry names the folded skill. |
| `explicit-only` | The change would let a model reach text a person held back: a fold of a skill only a person can invoke into a skill a model is offered, or an extract out of a skill only a person can invoke. |
| `generated-output` | Generated output is not current, so the plan cannot tell its own effects from a pending rebuild. Run `skillset build` first. |
| `isolated-compile` | The change did not compile in the disposable workspace. |

Some requests have no plan at all and fail with a message: a source or destination outside the source tree or the workspace, a path that crosses a symbolic link, a link inside the folded skill, a destination that already exists, a draft or a skill with a paired draft, a fold of a skill into itself, a playbook that has frontmatter of its own, an extract without a one-line description, and an extract to a name whose release history belongs to an earlier skill.

## Isolated Compile

The plan is applied to a copy of the workspace in a temporary directory and compiled there. The workspace itself is not written. The plan compares three states:

| State | Is |
| --- | --- |
| `before` | The current source, rendered. |
| `intermediate` | The changed source, rendered but not yet written. |
| `final` | The files the build wrote in the copy, read back from disk. |

Each state lists its live skills and a digest of the path, mode and bytes of every rendered file the build owns whole. Lock files are left out of the digest, because a lock records the build that wrote it.

`rebuild identical: yes` means the written output equals the derived output and a second derivation of the copy agrees. That proves reproduction only. It does not show that an agent behaves the same after the change, and the plan says so wherever it prints the result.

## Writing a Plan

```text
skillset refactor fold <from> <to> --reviewed sha256:<digest> --yes
```

`--yes` requires `--reviewed`, and `--reviewed` requires `--yes`. No other flag selects a write.

Before anything is written the plan is made again from the current workspace. When its digest is not the reviewed one, the command stops with `plan is stale` and writes nothing. The digest covers the whole compile, so an edit to any source file between the preview and the write makes the plan stale, including a file the plan does not move. The plan is then made once more, immediately before the first file moves, and the write stops if that one differs.

The write is one [workspace transaction](output-safety.md#interrupted-writes). A failure partway puts every file back. A process that dies without that chance leaves a journal directory, and the next confirmed write rolls it back first. A plan that was current before the failure is current again afterward, so the same digest still writes it.

Files the plan does not name are not touched. That holds for untracked files, unmanaged files beside generated output, and other skills.

Running the same command again after a write does nothing: when the source is absent and the destination exists, the plan's state is `applied` and no file is written.

## Fold Then Extract

An extract after a fold, with the original description, returns the same directory layout, the same companion files byte for byte, and the same `SKILL.md` body. It does not restore:

- Any frontmatter field other than `name` and `description`: tool grants, invocation limits, resources, and so on.
- The description itself, unless you pass the same text.
- Prose that was edited by hand to route to the playbook.
- The selector's standing in the change ledger. A refactor appends no ledger event, so a fold reads as a removed unit and an extract as an added one.

A skill with release history cannot be extracted back to its old name. The fold plan says so before the fold is written.

## Replaying Requests, References and Permissions

Whether requests still arrive at the right text is measured with contributor tooling, not by the command. A plan carries what those tools read, under `replay`:

- `mapping` has the shape of a [`catalog-route-mapping@1`](../../development/catalog-routes.md#mapping) from a menu `before` to a menu `after`: the folded skill is `merged` into the destination with the playbook as its `reference`, and an extract is a `split`.
- `references` gives each moved file's path inside its skill before and after, for a request that expects a file.
- `permissions` repeats the invocation limits and missing grants per target.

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
- The folded skill's body is moved as written. Headings are not renumbered and links are not rewritten unless the rename machinery already rewrites them.
- The replay mapping names skills by id, as the route comparison does. Two plugins with a skill of the same id cannot be told apart in it.
- A source file edited after the last check and before its own move, a window of milliseconds, is not detected. `move` and `rename` share that window.
