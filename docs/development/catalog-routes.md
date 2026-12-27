---
description: The catalog route comparison is contributor tooling that sets skill menus side by side on one fixed set of requests, offline.
---

# Catalog Route Comparison

A consolidated catalog has fewer skills and a shorter menu. That is not the same as routing requests better, because a merged skill has to be chosen and then has to lead to the right file. The catalog route comparison measures both on a fixed set of requests, so a smaller menu and a better outcome can be told apart.

It is contributor tooling under `scripts/catalog-routes/`. It isn't a Skillset command and it adds no public schema. Every command is offline: none starts an agent, calls a model, or uses the network.

## What It Is Not

The report is an offline simulation. A choice in it is what a word matcher or a human reviewer picked from the menu text. It is not evidence of what an agent loads, so the report never says a skill was activated.

Provider trials stay in the [ungraded eval runs](../reference/features/tests-and-evals.md) that `skillset eval run` retains ([ADR-0042](../adrs/0042-ungraded-cross-provider-eval-runs.md)). A trial report can't be passed in as a reviewer's choices: the parser refuses a file with trial fields. Nothing here grades an eval case or changes that contract.

## Inputs

| File | Schema | Holds |
| --- | --- | --- |
| Menu | `catalog-route-menu@1` | The skills of one catalog: each description, body size, files, and whether only a person can invoke it. |
| Probes | `catalog-route-probes@1` | The [activation probes](../reference/features/tests-and-evals.md#activation-probes) a workspace declares. |
| Requests | `catalog-route-requests@1` | Prompts with the skill, and optionally the file, that the baseline menu should reach. |
| Mapping | `catalog-route-mapping@1` | Where each baseline skill went in another menu. |
| Choices | `catalog-route-choices@1` | A reviewer's answers to one blinded packet. |

A menu is `pinned` when `snapshot` measured it from a commit, `working-tree` when `snapshot --root` measured files that no commit fixes, and `candidate` when someone wrote it as a proposal. A pinned menu names its commit, a working-tree menu can't, and a candidate has no `source` at all. The report keeps that label beside every menu.

The report also names every file it read, with the SHA-256 of the file's bytes, so its numbers can be traced to exact inputs.

`snapshot` doesn't walk source files. It reads the render and the skill facts the compiler already produces for [lint facts](features/lint-facts.md), and the probes come from the workspace's test declarations. A skill's files are the Markdown files in its rendered directory. The `cue` of a file is the lines of the skill body that name it, which is all a reader has before opening it. `snapshot` fails when the workspace builds no live skill for the target, because an empty menu would read as a measured one.

A menu is the live catalog. A workspace can render a draft beside the skill it would replace, under the same source id, so `snapshot` leaves out every skill the compiler resolved as a draft. It goes by that status and not by the name, so a live skill called `draft-plan` stays. A probe that names a skill which is only a draft is counted in `skipped`, as are probes for agents and plugins. When a live skill has the same id, the probe is for the live one. Two live skills with one id are still refused.

`snapshot` checks `--id` and `--label` before it reads the workspace, and reads the measured menu and probes back through the parsers of the other commands before it writes either file. A value those commands would refuse therefore leaves no output.

Each request is in one of two groups, and the groups are never counted together:

- `shared` requests exist word for word in every catalog given. `shared` finds them from the probe files and keeps the expectation each side wrote. It needs at least one other probe file, and no two may come from the same menu. The id of a shared request is `shared-` and the first twelve hex digits of the SHA-256 of its exact prompt, so it doesn't change when probes are reordered, added, or removed. Two prompts that get the same id are refused.
- `near-miss` requests are new. Write them to sit close to a boundary between skills, and don't reuse a prompt the catalog's authors have tuned against.

## Mapping

Requests are written against one baseline menu. For every other menu, a mapping says what happened to each baseline skill:

| Kind | Meaning |
| --- | --- |
| `kept` | The skill is still there under the same id. |
| `renamed` | The skill has a new id, given in `to`. |
| `merged` | The skill became part of `to`. Give `reference` when its text moved to a file of that skill. A request may have its own file of `to` under `requests`. |
| `split` | The skill became several. List them in `to`, and give each affected request its own destination under `requests`. |
| `removed` | Nothing replaces it. The expected choice becomes `none`. |

A request whose expected skill the mapping doesn't place is an error. So is a mapping that disagrees with the menu, such as a kept skill the menu lacks or a merged skill it still has.

A split skill whose id is still in the menu has to be one of its own parts. Otherwise the mapping is refused, because it would hide what happened to the skill that stayed.

When a kept or renamed skill moved the file a request expects, give the request its own destination under `requests`: the same skill, with the file's new path or with no file. A kept, renamed, or merged skill can't send a request to any other skill this way, and a request whose skill was removed can't have its own destination.

A mapping names requests by id. When a prompt is reworded or leaves the shared set, its id goes with it, and a destination under `requests` that still names the old id is refused for every menu the mapping places in that run. It can't pass to another prompt. Look up the new id in the requests file and check that the destination still fits the prompt.

A request that expects a file of a merged skill needs its own destination, because the merge would otherwise drop that file or replace it with the skill's `reference`. A request that expects `none` can't have a destination of its own.

A destination of its own may leave out the file that the request expects of the baseline skill. The comparison accepts that and lists the request under `droppedFiles` for the menu, in the report and the summary, because the request then no longer counts under next reference.

When a request also carries an expectation written for a menu, under `authored`, the mapping has to arrive at the same skill, and an expectation written for the baseline has to agree with the request's own. The menu has to be one that was given or that a mapping names.

## The Five Measures

The report gives five measures for each menu, judge, and request group. They are never added into one number, because a menu can improve one and worsen another.

1. **Top-level selection** is whether the judge chose the expected skill from the menu. The outcomes are `match`, `newly-offered`, `newly-hidden`, `wrong`, `not-in-menu`, `explicit-only`, `unknown`, and `missing`.
2. **Next reference** applies when the expected route needs a file. `reached` is the right file. `skipped` is the right skill opened without it, which is a failure of its own: a rename request that reaches the merged skill but not its rename playbook counts here. `wrong` is another file, and `blocked` means the expected skill was never opened. Ties between files are counted only for the requests that need one.
3. **Unavailable handoffs** counts requests whose loaded text names, in a code span, a skill that another compared menu has and this one lacks. A name counts when it is the bare id or a qualified form of it: `/skill`, `$skill`, `plugin:skill`, or `/plugin:skill`. Paths, package scopes, and environment variables don't count. Requests whose loaded text is unknown are counted beside the total, because a handoff in that text would go unseen. The menu also lists every such name in its text.
4. **Explicit-only exclusions** lists skills only a person can invoke. A menu never offers them. A request that expects one has `none` as its right answer, and a choice that names one is counted as `explicit-only`, not as a match. The report also lists every skill that was explicit-only in the baseline and that this menu offers to a model, whether it was kept, renamed, merged, or split, with the requests that expect it. For those requests, choosing the skill or choosing `none` is `newly-offered` and never a `match`, because each answer is right by one menu and wrong by the other. A deliberate merge is listed too, and the reader decides whether it was intended. The report lists the opposite change the same way: every skill the baseline offers to a model that only a person can invoke in this menu, with the requests that expect it. For those requests, choosing `none` is `newly-hidden` and never a `match`, because the menu lost a route the baseline had. Naming the hidden skill stays `explicit-only`, because the menu never offered it.
5. **Content loaded** is counted in characters, as [lint facts](features/lint-facts.md#values) count them. The menu is the descriptions of the offered skills, counted once. The entry body and the opened file are summed over the requests of the group, so a file counts once for each request that loads it. Only an offered skill can be opened, so a choice that names an explicit-only skill loads nothing: its body and files count as 0, and it hands nothing off. `oncePerGroup` gives the size of the same bodies and files with each counted once for the whole group.

### What the Numbers Don't Mean

- A lexical match doesn't mean an agent would choose that skill, and a lexical miss doesn't mean it wouldn't. The lexical judge only shows how much the wording of a request and a description overlap.
- A reviewer's match is one person's reading of the menu text. Record more than one reviewer when the result matters.
- `unknown` and `missing` are counted as themselves. Neither is a pass, and neither is zero content: a request with an unknown body or file has `null` for it, is left out of the content sums, and is counted in `unknownRequests`. A name the menu or the skill doesn't have is `null` too, because nothing says what the judge meant to open. A `0` means that nothing was opened, as after `none` or an explicit-only choice.
- An unavailable handoff is a name, not a proven instruction. A file that lists names, such as a registry, raises the count without handing anything off. The comparison doesn't know plugins, so it ignores the plugin in `plugin:skill` and looks only at the skill id.
- Content loaded describes the route a judge chose. `expectedContent` gives the same sizes for the expected route, whatever any judge chose.

## Judges

Both judges sit behind one interface in `contract.ts`, and both see only the offered menu.

The **lexical judge** matches words. It lowercases the text, keeps words of three letters or more, drops a fixed list of stopwords, and drops a final `s` from words longer than three letters. An entry's score is the sum, over the request words it has, of `ln(1 + entries / entriesWithTheWord)`. With no shared word the choice is `none`. A tie goes to the first id in order, and the report lists the tied ids and counts matches that only the tie-break produced. Files are chosen the same way, and their ties and the files reached only by the tie-break are counted apart from the skill ties.

The **recorded judge** replays a reviewer's choices. `packet` writes a blinded packet for each menu: the requests under hidden names, in an order unrelated to how they were written, beside the offered entries. It has no menu label, expectation, mapping, or group. The key that undoes the blinding is written to a different directory and stays with whoever compares. Neither directory can be inside the other, even through a symbolic link. Two menus that offer the same entries produce the same packet, and its one key lists both menus.

A reviewer answers in two stages, as an agent sees a skill's files only after opening the skill. The `skill` packet asks for a skill id, `none`, or `unknown`. Run `packet` again with those answers to write the `reference` packet, which shows each request only the files of the skill that reviewer chose.

Choices name the hash of the packet they answer. `compare` and `packet` derive the packets again from the current inputs and refuse choices that answer any other packet, so an answer can't outlive the menu or the requests it was given for. Both stages of one judge have to come from the same reviewer. A `note` beside a choice appears in the report file, on the row of its request.

## Run It

The fixture under `scripts/catalog-routes/fixture/` is an invented kitchen catalog with a baseline, its consolidation, and a terse candidate.

```bash
F=scripts/catalog-routes/fixture
INPUTS="--menu $F/kitchen-v1.menu.json --menu $F/kitchen-v2.menu.json --menu $F/kitchen-v2-terse.menu.json --requests $F/shared.requests.json --requests $F/near-misses.requests.json --mapping $F/kitchen-v2.mapping.json"

bun scripts/catalog-routes.ts compare $INPUTS --out /tmp/routes/report.json
bun scripts/catalog-routes.ts packet $INPUTS --out-dir /tmp/routes/packets --key-dir /tmp/routes/keys
```

Give each reviewer one file from `packets/` and nothing else. A reviewer who has seen a key, a mapping, or another menu's packet is no longer blind. The answer is a JSON file:

```json
{
  "schema": "catalog-route-choices@1",
  "packet": "<the packet's hash>",
  "reviewer": "<the reviewer's name>",
  "choices": [{ "request": "q01", "choice": "run-service" }, { "request": "q02", "choice": "none" }]
}
```

Pass every answer file with `--choices`, to `packet` for the second stage and to `compare` for the report. Both commands refuse an answer file that no current packet matches, and a reference-stage file without the skill-stage file of the same reviewer. `packet` then writes nothing.

To compare real catalogs, measure each one from its commit and find the requests they share:

```bash
bun scripts/catalog-routes.ts snapshot --id before --label "Before" --repo <repository> --commit <rev> --menu-out before.menu.json --probes-out before.probes.json
bun scripts/catalog-routes.ts shared --baseline before.probes.json --other after.probes.json --out shared.requests.json
```

`snapshot` reads the commit, not the checkout. It writes out every file of the commit with the bytes Git stores, so Git attributes such as `export-ignore` and line-ending settings change nothing. A submodule is left as an empty directory, and a file kept in Git LFS is its pointer. Git may not fetch, so a commit with objects that a partial clone never fetched is an error. The menu records the commit, its tree, and a hash of every rendered file a field of the menu was read from. Use `--root <dir>` instead of `--repo` and `--commit` to measure a working tree. Keep the inputs and results of a private catalog outside this repository.

## Add a Menu

1. For a built catalog, run `snapshot` with a new `--id`. For a proposal, write the menu file by hand with `"kind": "candidate"` and no `source`. A candidate's sizes are estimates until someone builds it.
2. Add the menu's id to the `to` list of a mapping, or write another mapping when its skills went somewhere different.
3. Run `compare` with the extra `--menu`. Fix every mapping problem it reports before reading a number.
4. Run `packet` again. A new menu has a new packet, and earlier answers stay valid only for the menus they were given for.

## Evidence

```bash
bun run test:focused -- scripts/__tests__/catalog-routes
```

The tests under `scripts/__tests__/catalog-routes/` cover each measure with a negative control: a wrong skill, the right skill without its file, a handoff to a missing skill, an explicit-only skill chosen, a stale packet, unknown and missing choices, an unplaced expectation, an explicit-only skill that a later menu offers, an offered skill that a later menu hides, a file dropped by a request's own destination, a commit with `export-ignore` paths, a partial clone without the commit's tree, a draft beside its live skill, a snapshot id no parser accepts, and a request that shares words with the wrong skill.
