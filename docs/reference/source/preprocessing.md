---
description: Defines Skillset Markdown preprocessing variables, prompt arguments, exact partials, marked links, escapes, and failure behavior.
---

# Preprocessing

Skillset preprocesses Markdown [source](../../glossary.md#canonical-source) before [target](../../glossary.md#target) serialization. The language substitutes known document and path context, expands exact partials, and resolves marked links without becoming a general template engine.

Preprocessing applies to supported Markdown source, including every emitted skill-owned `.md` file and [rules](rules.md). Invalid reserved expressions fail with the source path and relevant name. Unrelated double-brace text, such as JSX object literals, remains unchanged.

A canonical plugin `.skillset/plugins/<plugin>/README.md` also supports document variables, partials, and marked links. A README with no active preprocessing token remains a byte-for-byte companion, including its BOM and line endings; unrelated JSX expressions, fenced partial examples, and unmatched braces do not opt it into normalization. Once the README uses active preprocessing syntax, Skillset renders it and its linked Markdown resource graph through the normal pipeline, records dependencies in the shared package lock, and requires every selected provider to produce identical paths, bytes, and provenance for the one shared package. Target-dependent output anywhere in that README graph fails as a shared-package path conflict. The [per-file opt-out](#disable-preprocessing) keeps the complete README byte-for-byte, including frontmatter, BOM, and line endings.

## Where expressions run

| Authored source | What Skillset reads |
| --- | --- |
| Skill bodies, nested and linked Markdown, [rules](rules.md) and active plugin READMEs | Expand document variables and [exact partials](#exact-partials). Resolve [marked links](#marked-links). Grouping, draft selection and import leave the grammar unchanged. Skill [prompt arguments](#prompt-arguments) depend on the destination. |
| Project [agent](../features/agents.md) body | Process the effective instructions as Markdown. A Codex `developer_instructions` override replaces the body. |
| Project agent `initialPrompt` | Use the target override when present. Claude and Cursor resolve marked links only. Codex expands variables, partials and links before wrapping the prompt. The inventory tracks only the inputs each enabled target reads. |
| Plugin subagent | Process the Markdown body. Prompt fields in frontmatter keep their authored expressions. |
| Native `.md` and `.mdc` files | Apply Markdown rules to the body with the file's own frontmatter. |
| Active native `.yaml`, `.yml`, `.json`, `.toml`, `.rules` and `.txt` files | Process the text with no document fields. Unknown double-brace variables fail. Explicitly opaque directories bypass processing. |
| Authored skill `agents/openai.yaml` | Process the sidecar with the skill's frontmatter and strict variables. Ordinary non-Markdown skill companions are copied as bytes. |

In Markdown, inline code and fenced blocks protect partials and marked links. Variables and prompt arguments still expand in code. Use [triple braces](#document-values) for one literal variable or the [per-file opt-out](#disable-preprocessing) for a complete template.

### Which language owns a token

Spaces inside the braces do not affect lookup. `{{this.description}}` always reads the document's own fields. An explicitly supplied variable wins next, followed by `skillset.*`, `parent.*` and `$ARGUMENTS`. A neighboring file cannot shadow those names. Missing fields and invalid reserved expressions fail even inside a foreign template.

In Markdown, `{{user.name}}` and `{{ user.name }}` stay literal unless the dotted name identifies a file beside the source. For example, `{{fragment.md}}` without that file stays literal. With the file present, it reports a retired relative include. To inline it, put the file under `shared/partials/` and write `{{> fragment}}`, or use `{{> plugin:fragment}}` for the current plugin.

Unrelated JSX objects, Liquid or Jinja expressions and GitHub Actions expressions such as `${{ github.ref }}` pass through Markdown. A matched pair such as `{{#if user}}Hi {{user.name}}{{/if}}` keeps its delimiters. Pair tags in the same file outside code, with the same name and nesting. An odd number of preceding backslashes marks an escaped tag, which pairs only with another escaped tag. Skillset still reads its own tokens between the tags. A lone `{{/if}}` looks like a retired path and fails.

## Document values

Use `{{this.<field>}}` to read shared frontmatter from the current document:

```markdown
This source is maintained by {{this.metadata.owner}}.
```

Nested dot paths are supported. Missing fields fail rather than producing an empty string. Strings, numbers, and booleans serialize as text. Objects and arrays serialize as fenced JSON in Markdown prose, as indented JSON when already inside a fenced block, and as compact JSON when the [destination](../../glossary.md#destination) is a structured sidecar.

For object and array values on a code-body line of a list- or blockquote-nested fence, generated JSON lines retain the container continuation prefix. Authored text around the variable stays on its original line; it is not repeated as a prefix. This behavior does not change string-valued substitutions or interpolation in fence opener info.

Triple braces preserve a recognized token literally. `{{{this.description}}}` renders as `{{this.description}}` instead of substituting the field. Other triple-brace expressions such as `{{{user/name}}}` keep all three braces, including in nested partials.

## Source and parent context

All preprocessed files can use:

| Expression | Meaning |
| --- | --- |
| `{{skillset.source_path}}` | Current source path relative to the [workspace](../../glossary.md#workspace). |
| `{{skillset.source_dir}}` | Directory containing the current source file. |
| `{{skillset.source_root}}` | Canonical Skillset [source root](../../glossary.md#source-root). |
| `{{parent.name}}` | Name of the owning source scope. |
| `{{parent.dir}}` | Directory of the owning source scope. |
| `{{parent.tree}}` | Deterministic tree for the owning source scope. |
| `{{parent.tree depth:<depth>}}` | The same tree limited to a depth from `0` through `8`. |

Rules additionally support `{{skillset.repo_root}}`, `{{skillset.output_dir}}`, and `{{skillset.source_rule}}`. They resolve for each concrete [destination](../../glossary.md#destination), so one rule can produce different correct paths for Claude, Codex, and Cursor.

## Prompt arguments

Skill Markdown can contain `{{$ARGUMENTS}}`, positional forms such as `{{$ARGUMENTS[0]}}`, and named forms such as `{{$ARGUMENTS.topic}}`. Claude receives native `$ARGUMENTS` and `$ARGUMENTS[N]` forms for whole and positional arguments. Named markers are rejected when rendering Claude output: they have no declared positional binding, so Skillset does not invent one. Claude’s [named arguments](https://code.claude.com/docs/en/skills#available-string-substitutions) use `$name` with an ordered native `arguments` declaration, not `$ARGUMENTS.name`. Use an explicit positional marker or author that provider-native declaration and body yourself. The Agent Skills baseline retains the marker and adds a short replacement instruction ahead of the body; Codex reads that same file, so it gets the same instruction. Cursor retains the marker without the notice. Shared plugin packages also retain the marker without a notice, but enabled provider bodies must agree with that shared body; a differing Claude substitution or unsupported named marker fails the build.

The workspace setting `compile.features.promptArguments` defaults to enabled. When disabled, Skillset-owned prompt argument expressions are rejected. See [project configuration](../../configuration/project-configuration.md) for the owning setting.

## Exact partials

Use `{{> ...}}` to insert another Markdown file. Names resolve to one exact file; Skillset does not search by basename or fall back between workspace and plugin roots.

| Expression | Exact source |
| --- | --- |
| `{{> intro}}` | `<source-root>/shared/partials/intro.md` |
| `{{> writing/tone}}` | `<source-root>/shared/partials/writing/tone.md` |
| `{{> plugin:intro}}` | Current plugin `shared/partials/intro.md` |
| `{{> plugin:writing/tone}}` | Current plugin `shared/partials/writing/tone.md` |
| `{{> shared:references/common.md}}` | `<source-root>/shared/references/common.md` |
| `{{> shared:partials/intro.md}}` | `<source-root>/shared/partials/intro.md` |
| `{{> plugin:references/common.md}}` | Current plugin `shared/references/common.md` |

`plugin:` requires plugin-bound source. Missing files report the workspace or plugin scope and the single expected repository-relative path. Included Markdown is recursively preprocessed, dependencies are recorded in generated provenance, unsafe traversal is rejected, and recursive cycles fail with the include chain.

Plugin `shared/partials/` files are include templates: they use the including document's frontmatter. Their packaged support copies stay verbatim rather than being evaluated as independent documents.

Bare `{{shared:...}}`, `{{plugin:...}}`, `{{@...}}`, relative-path partials, `root:`, and plugin-basename aliases are retired grammar and fail with current-syntax guidance.

## Marked links

Use a leading `@` outside the braces to resolve a path without inserting its contents:

```markdown
Read @{{shared:references/common.md}}.
Use @{{plugin:templates/checklist.md}}.
```

The accepted scopes are `shared:` and `plugin:`. `plugin:` is available only to plugin-bound source. For a skill body, the first path segment must be exactly `references`, `scripts`, `assets`, or `templates`. The linked file becomes an effective skill resource, defaults to the same `<group>/<rest>` destination beside `SKILL.md`, and the rendered text keeps the leading `@`, such as `@references/common.md`. An explicit `resources` exact-file or directory `to:` mapping wins and changes the rendered target.

For rules and project agents, marked links resolve to the appropriate committed source path; they do not create a skill resource. Code spans and fenced code blocks preserve marked-link text literally and imply no copy. Copied Markdown resources also preprocess their own partials and marked links. Each link is relative to its emitted file, including when a declared resource remaps the destination.

Missing files, invalid groups, unsafe traversal, symlink escapes, and destination collisions fail before output writes. Marked links accept files only; use explicit [`resources`](../features/resources.md) for directories, unlinked files, and destination remaps.

Cursor receives the same literal leading-`@` text as the other generated skill formats. Skillset copies the target file and validates the path, but it does not claim that Cursor interprets that text as a native UI context mention.

## Nested skill files and bounded includes

A skill's `examples/walkthrough.md` can use the same partials and marked links as its primary `SKILL.md`. A link to `shared:references/common.md` renders as `@../references/common.md` from that example. The primary and nested documents share one resource inventory, so repeated references produce one copy. Nested partial dependencies participate in the owning skill's lock entry and source hash.

The default also applies to unflagged imported Markdown. Add the per-file opt-out below when a document intentionally demonstrates literal template syntax. Non-Markdown files remain byte-preserving. Existing control-file exclusions remain in force: this does not begin emitting a skill's source `CHANGELOG.md` or preprocess generated license and sidecar files.

Within a skill, the include graph spans inline partials, marked links, and the outgoing references of copied Markdown. A cycle fails with the full active source chain. Four edges from a root document are allowed; a fifth fails with the chain and the `four-hop` limit. Shared descendants reached by separate paths are valid and still deduplicate their copies. These checks finish before managed output writes. The limit is Skillset's compilation contract, with Claude's documented [four-hop import limit](https://code.claude.com/docs/en/memory#import-additional-files) as its precedent; it is not a claim about other providers' runtime loading.

## Disable preprocessing

Set `skillset.preprocess: false` in source frontmatter to preserve all recognized preprocessing syntax literally:

```yaml
skillset:
  preprocess: false
```

For primary source documents, the control is source-only and is removed during [generated output](../../glossary.md#generated-output) serialization. A nested or copied Markdown file with this control is copied byte-for-byte, including its frontmatter, BOM, and line endings. Active nested files retain their authored frontmatter while their body is processed. No partial expands and no marked link implies a resource while preprocessing is disabled. Use it for documents whose double-brace syntax belongs to another language; do not use it to hide a missing field, broken partial, or unsafe reference.
