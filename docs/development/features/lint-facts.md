---
description: Lint facts are the typed measurements of skills, plugins, evals, rules, and the workspace that lint rules read.
---

# Lint Facts

A lint fact is one measured value with an owner, a phase, and an availability state. Lint rules read facts instead of opening files, so two rules can't measure the same thing differently.

No command reports facts yet. `skillset check` is unchanged.

## Ownership

| Part | Owner |
| --- | --- |
| The fact catalog, units, phases, and result types | `packages/schema/src/lint-facts.ts` |
| Collecting facts from a resolved [workspace](../../glossary.md#workspace) | `collectLintFacts` in `packages/core/src/lint-facts.ts` |
| Reader queries over reference edges | `packages/lint/src/facts.ts` |

The `lintFacts` catalog is the single list. `CountFacts`, which limits what a count rule can name, is derived from its numeric entries.

## Phases

- `source` facts describe the authored file, before any reference is expanded.
- `rendered` facts describe the file the compiler writes. They come from one ordinary [render](../../glossary.md#render), not from a second expansion.

A rendered fact describes one physical file and lists every consumer of that file. A plugin skill has one shared file for all [targets](../../glossary.md#target), so it's counted once. A standalone skill has one file for each skill root, and those bodies can differ. An `AGENTS.md` composed from several rules is one fact with several owners.

## Values

- `characters` are Unicode code points, not bytes or UTF-16 units.
- `lines` match what an editor shows. A trailing newline ends the last line and doesn't start another.
- Bodies exclude frontmatter.

An observation has one of three states:

| State | Meaning |
| --- | --- |
| `observed` | The value was measured. Zero is a real zero. |
| `absent` | There is nothing to measure, such as eval cases on a skill with no eval declaration. |
| `unavailable` | The value could not be measured. Never treat it as zero or as a pass. |

When a render fails, every rendered fact is `unavailable` with the compiler's message. Source facts are still observed.

## Drafts

A draft has its own unit id, which ends in `#draft`, and never counts toward `plugin/skillCount` or `workspace/skillCount`. A skill that no destination renders keeps its source facts, and its rendered facts are `absent`.

## Reference Edges

While it renders, the compiler reports each reference that a skill or rule follows:

- `inline` for expanded text such as `{{> note}}`
- `link` for a linked file such as `@{{shared:references/guide.md}}`
- `resource` for a file declared in frontmatter

Each edge names the owner, the file holding the token, its line and column, and the path of files leading there. Depth 1 means the owner's own files hold the reference. Files beside `SKILL.md` count as the skill's own.

Use `directReaders` and `transitiveReaders` to ask who reads a shared file. Each owner is listed once, however often it names the file. Both return `unavailable` when the render failed, because the edges stop where the compiler stopped. The reference that resolves to no file stays in the list with its reason.

Edges cover skills and rules that render. Plugin package files and project agents can also read partials, but they are not lint scopes and have no edges.

## Adding a Fact

1. Add the entry to `lintFacts` with its scope, unit, and phases.
2. Produce it in `collectLintFacts` for each phase it lists.
3. Cover the observed, absent, and unavailable cases that apply.

```bash
bun run test:focused -- packages/core/src/__tests__/lint-facts.test.ts packages/lint/src/__tests__/facts.test.ts
```

## Evidence

- `packages/core/src/__tests__/lint-facts.test.ts` covers phases, ownership, drafts, consumers, and edges against real renders.
- `packages/lint/src/__tests__/facts.test.ts` covers the reader queries.
