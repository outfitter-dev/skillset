---
description: Lint facts are the typed measurements of skills, plugins, evals, rules, and the workspace that lint rules read.
---

# Lint Facts

A lint fact is one measured value with an owner, a phase, and an availability state. Lint rules read facts instead of opening files, so two rules can't measure the same thing differently.

The [lint operation](lint.md) reads them. `skillset explain <path>` shows the facts for the unit that owns a path.

## Ownership

| Part | Owner |
| --- | --- |
| The fact catalog, units, phases, and result types | `packages/schema/src/lint-facts.ts` |
| Collecting facts from a resolved [workspace](../../glossary.md#workspace) | `collectLintFacts` in `packages/core/src/lint-facts.ts` |
| Reader queries over reference edges | `packages/lint/src/facts.ts` |

`collectLintFacts` is a private core internal, imported as `@skillset/core/internal/lint-facts`, until a consumer needs a public contract. `observeWorkspace` in the same file also returns the render behind the facts, so a caller that needs both renders once.

The `lintFacts` catalog is the single list. `CountFacts`, which limits what a count rule can name, is derived from its numeric entries. A [condition](../../configuration/lint-policy.md#conditions) in a lint package can name the same numbers, the entries with the `text` unit as properties, and `skill/headings` through its heading test. It can read nothing else, so a fact that packages need is added here first.

## Phases

- `source` facts describe the authored file, before any reference is expanded.
- `rendered` facts describe the file the compiler writes. They come from one ordinary [render](../../glossary.md#render), not from a second expansion.

Rendered facts describe what renders. A build can still refuse that output by policy, such as an unsupported destination, so a rendered fact doesn't prove that a build succeeds.

A rendered fact describes one physical file and lists every consumer of that file. A plugin skill has one shared file for all [targets](../../glossary.md#target), so it's counted once. A standalone skill has one file for each skill root, and those bodies can differ. An `AGENTS.md` composed from several rules is one fact with several owners.

`skill/headings` lists the headings of the body with their level, text, and line. `markdownHeadings` reads them with the Markdown parser the compiler already uses, so a line inside a code block, an HTML block, a quote, or a list item isn't a heading. A source heading has the line of the authored file. A rendered heading has the line of the rendered file, which no finding points at.

`skill/license` has both phases. The source fact is the license the skill's own frontmatter declares: `skillset.license`, or a top-level `license` without one. It's `absent` for `skillset.license: none`, and for a license that comes only from a parent or a `LICENSE.txt`. The rendered fact is the `license` in the frontmatter of each rendered `SKILL.md`. It's `absent` for a copy without one, which includes a target that doesn't carry the field.

`workspace/sharedReaderCount` has one value for each file that a live unit references: the number of live units that read it, directly or through another file. Drafts aren't counted, though `transitiveReaders` and `skillset explain` list them. Each value names its file in `sources`. It's `absent` when no live unit references a file, and `unavailable` when the render failed.

`skill/fileCount` counts every file in the rendered skill directory, including a Codex sidecar. `plugin/discoveryCharacters` counts only the plugin's own package, not the copies this workspace renders for its own use. `skill/discoveryCharacters` is one skill's part of that budget for each target. It's `absent` for a target that loads the skill only on explicit request.

## Values

- `characters` are Unicode code points, not bytes or UTF-16 units.
- `lines` count every line of the body, including the blank line that usually follows frontmatter. A trailing newline ends the last line and doesn't start another.
- Bodies exclude frontmatter.

An observation has one of three states:

| State | Meaning |
| --- | --- |
| `observed` | The value was measured. Zero is a real zero. |
| `absent` | There is nothing to measure, such as eval cases on a skill with no eval declaration. |
| `unavailable` | The value could not be measured. Never treat it as zero or as a pass. |

When a render fails, every rendered fact is `unavailable` with the compiler's message. Source facts are still observed, except a probe count that depends on where a named skill renders. An inconsistency found while reading a finished render is a compiler bug, so it throws instead.

An activation probe names a skill by its id alone, and it only counts for a skill that renders for one of the probe's targets. When several such skills share an id, each one gets credit for the probe unless the test selects its source, which matches how the compiler resolves probes. A probe with several targets counts once.

## Drafts

A draft has its own unit id, which ends in `#draft`, and never counts toward `plugin/skillCount`, `workspace/skillCount`, or `workspace/sharedReaderCount`. A skill that no destination renders keeps its source facts, and its rendered facts are `absent`. Activation probes don't reach drafts, so that fact is `absent` for them too.

## Reference Edges

While it renders, the compiler reports each reference it follows:

- `inline` for expanded text such as `{{> note}}`
- `link` for a linked file such as `@{{shared:references/guide.md}}`
- `resource` for a file declared in frontmatter

Edges cover every source that the compiler expands: skills, rules, plugin package files, project agents, and islands (files authored for one target). Package files such as a README or a plugin subagent belong to the plugin unit. Agents and islands are listed as units so an edge has a real owner, but they have no facts of their own.

A `parent.tree` listing has no edge, because it depends on a directory instead of a file.

Each edge names:

- the owner
- the reference as authored
- the line and column of the token
- for expanded text, the size of the authored file it names
- the chain of files from the owner to the file that holds the token

A chain with one entry means the owner's own files hold the reference. Files beside `SKILL.md` count as the skill's own. Files in a plugin's `shared/` directory don't count as the plugin's own, so a reference inside one is a step further away.

The position is missing for a declared resource. It's also missing when an agent prompt or a hook command repeats the token, because the compiler expands only part of that file and the authored place is ambiguous.

Use `directReaders` and `transitiveReaders` to ask who reads a shared file. Each owner is listed once, however often it names the file. Both return `unavailable` when the render failed, because the edges stop where the compiler stopped. A reference that resolves to no file, or that forms a cycle or goes too deep, stays in the list with its reason.

## Adding a Fact

1. Start from the failing fixture when a package author [asked for the fact](../../configuration/lint-policy.md#when-a-fact-is-missing): a manifest that fails to load because it names the fact. `skillset trial brief` proposes that manifest. Add its rule and examples to the cases in `packages/schema/src/__tests__/lint-package.test.ts`, where it fails for the same reason.
2. Add the entry to `lintFacts` with its scope, unit, and phases, and one sentence in `lintFactMeanings` that says what it counts and what it is when there is nothing to count. `skillset trial facts` prints that sentence, and the type doesn't compile without it. A count or a `text` entry of a skill, plugin, or workspace is then a name a package rule can use, with no other change. List it in the tables of the policy guide.
3. Produce it in `collectLintFacts` for each phase it lists.
4. Cover the observed, absent, and unavailable cases that apply.

```bash
bun run test:focused -- packages/core/src/__tests__/lint-facts.test.ts packages/lint/src/__tests__/facts.test.ts packages/schema/src/__tests__/lint-package.test.ts
```

## Evidence

- `packages/core/src/__tests__/lint-facts.test.ts` covers phases, ownership, drafts, consumers, headings, licenses, shared readers, and edges against real renders. One test compares the files named by edges with the `preprocessDependencies` that the lock records for every kind of source, so a new source kind that doesn't report its references fails.
- `packages/lint/src/__tests__/facts.test.ts` covers the reader queries.
