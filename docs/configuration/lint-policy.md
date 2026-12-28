---
description: A lint policy sets the severity, limits, and scope of lint rules, and can extend presets, other policy files, and packages of rules.
---

# Lint Policy

A lint policy changes what `skillset check --only lint` and `skillset explain` report: how severe a rule is, the limit it uses, and the paths it covers. Without a policy, every rule keeps its default, and the defaults are the recommended policy. Other commands don't read the policy.

Put it at the workspace root, next to `skillset.yaml`, as `skillset.lint.yaml` or `skillset.lint.json`:

```yaml
version: 1
extends: [strict, ./policies/team.yaml]
rules:
  skill/body-lines: { max: 300 }
  eval/skill-coverage: error
overrides:
  - files: [.skillset/skills/experiments/]
    exclude: [.skillset/skills/experiments/released/**]
    rules:
      eval/skill-coverage: off
```

A policy is data. Skillset doesn't run, download, or install anything to read one, or to read a [package](#packages) it declares. It doesn't read TypeScript or JavaScript policies, or the `.yml` spelling, and says so when it finds one at the root.

### Complete Names in an Editor

An editor that uses the YAML language server, such as VS Code with the YAML extension, can complete rule names, options, and presets, and mark a mistyped one. Put this comment on the first line of a policy:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas/0.1.0/lint-policy.schema.json
version: 1
extends: [strict]
```

For a [package](#write-a-package), use `lint-package.schema.json` at the same address. Skillset ignores the comment. A JSON file has no place for it, and a `$schema` key is an error, so associate `skillset.lint.json` with the schema in your editor's settings, such as `json.schemas` in VS Code.

The schema accepts any `<namespace>/<name>` that isn't a built-in scope, because it can't see which packages you declare. Skillset itself still decides what is valid, so run `skillset check --only lint` too. The [schema reference](../reference/schemas/README.md) links both files.

To go from a first rule to a shared policy step by step, follow [Adopt Lint Rules](../guides/lint-adoption.md). This page is the reference.

## Rules

Each rule takes a severity, `off`, `warning`, or `error`, or a mapping:

| Option | Meaning |
| --- | --- |
| `severity` | `off`, `warning`, or `error`. An error makes `check --only lint` exit `1`. |
| `max` | The largest value that passes. Only rules with a limit have it. |

| Rule | Default | Has a limit |
| --- | --- | --- |
| `skill/body-characters` | `warning` over 20,000 | Yes |
| `skill/body-lines` | `warning` over 500 | Yes |
| `skill/description-budget` | `warning` over 500 | Yes |
| `skill/duplicate-description` | `warning` | No |
| `plugin/skill-count` | `warning` over 30 | Yes |
| `plugin/discovery-budget` | No limit, so it doesn't run | Yes |
| `workspace/plugin-count` | No limit, so it doesn't run | Yes |
| `eval/skill-coverage` | `off` | No |
| `workspace/output-unsupported` | `off` | No |
| `workspace/output-degraded` | `off` | No |
| `workspace/output-unproven` | `off` | No |
| `workspace/grant-widened` | `off` | No |

The [rule reference](../development/features/lint.md#capability-rules) says what each one judges, and [how the defaults were chosen](../development/features/lint.md#default-limits). `workspace/grant-widened` compares with an earlier commit, so it only reports under `--since`, [between a fix and the source it changes](#try-a-suggested-fix), or [between two revisions](#tell-a-better-workspace-from-a-weaker-policy).

A rule from a [package](#packages) takes the same settings, under its own name, such as `acme/short-body`.

A policy can't set the other checks in the report. They find source that doesn't build or doesn't work for a target, and turning one off would report a pass for a workspace that then fails to build.

## Order

Settings apply in this order, and a later one replaces an earlier one:

1. Everything in `extends`, left to right. Each file comes after the files it extends itself.
2. The policy's own `rules`.
3. The policy's own `overrides` that match the path, top to bottom.

Each option is replaced separately, so `skill/body-lines: error` keeps the limit it inherits, and `skill/body-lines: { max: 300 }` keeps the severity. A rule that is `off` also keeps its limit, and has it again when a later setting turns the rule on. Setting only `max` doesn't turn a rule on.

A file's `rules` also replace what the overrides of a file it extends set.

A file that is extended more than once applies once, at its first place. A file that extends itself, directly or through another, is an error.

## Extends

`extends` lists presets by name and policy files by path:

- `lean` tightens four limits: 10,000 characters for a body, 400 for a description, 20 skills in a plugin, and 8,000 characters for all the descriptions a plugin adds to discovery. A breach stays a warning.
- `portable` turns on the three `workspace/output-*` rules, for a workspace that should work the same on every target. Unsupported output is an error, and degraded or unproven output is a warning.
- `strict` makes every breach of a built-in limit an error. It adds no limit, and leaves the rules without a limit as they are. It doesn't set a rule from a [package](#packages); a package can ship its own strict preset.
- Presets combine, so `extends: [lean, strict]` makes the tighter limits errors.
- A preset of a declared [package](#packages) is `<namespace>/<name>`, such as `acme/recommended`. Its place in the order is the same as a file's: after the presets it extends itself, and once, however many others extend it.
- A path starts with `./` or `../`, is relative to the file that names it, and ends in `.yaml` or `.json`. The file must be inside the workspace, and can't be or be behind a symbolic link.

## Packages

A package holds rules and presets that more than one workspace uses. A rule defines one check. A preset selects rules and sets them. A policy declares each package it uses, under the namespace the package gives itself:

```yaml
version: 1
packages:
  acme: ./lint/acme
  team: { name: "@team/lint-rules", version: 1.2.0 }
extends: [acme/recommended, strict]
rules:
  acme/short-body: { max: 9000 }
  team/few-skills: off
overrides:
  - files: [.skillset/skills/api/]
    rules:
      acme/short-body: off
```

A package is one of two things:

- **A directory in the workspace.** The path starts with `./` or `../` and is relative to the file that names it. The directory must be inside the workspace, and can't be or be behind a symbolic link. It is in Git with the rest of the workspace, so `--since` sees a change to it.
- **A package at one exact version.** Skillset looks in `node_modules` at the workspace root, and nowhere else. The `package.json` there must have that name and version. A range or a tag is an error, because it doesn't say which rules apply.

Skillset reads one file from a package, its manifest, as data. It never runs a package's code or scripts, and never installs or downloads one. When a package is missing, or the installed version isn't the pinned one, the command stops and says what to install or change.

Package managers that keep a store, such as pnpm and Bun's isolated installs, make `node_modules/<name>` a link into that store. Skillset follows that one link when it stays inside `node_modules`, and the report gives the directory it leads to. A link that leaves `node_modules`, as a workspace package or `bun link` makes, is an error: declare that directory by its path. A linked `node_modules` or scope directory is an error too.

Each file declares the packages whose rules or presets it names, so a file that only extends another needn't repeat them. One namespace is one package: two files that declare different packages under the same namespace are an error.

### Write a Package

Put `skillset.lint-package.json` or `skillset.lint-package.yaml` at the top of the package's directory:

```yaml
version: 1
namespace: acme
rules:
  acme/short-body:
    subject: skill
    count: bodyCharacters
    max: 8000
    severity: warning
    message: A skill body should fit on one screen
    remediation: Move detail into files under references/ and link them.
    examples:
      - { name: at the limit, facts: { bodyCharacters: 8000 }, expect: pass }
      - { name: one over, facts: { bodyCharacters: 8001 }, expect: finding }
presets:
  acme/base:
    rules:
      acme/short-body: { max: 6000 }
  acme/recommended:
    extends: [acme/base]
  acme/strict:
    extends: [acme/base, strict]
    rules:
      acme/short-body: error
```

The namespace is lowercase letters, digits, and hyphens. It can't be `eval`, `plugin`, `rules`, `skill`, or `workspace`, so a package rule never takes a built-in rule's name. Every rule and preset is written with its full name, `<namespace>/<name>`, exactly as a policy names it.

A rule has one of two forms. `count` is the short one: it reports a unit whose count is over `max`. [`when`](#conditions) is a condition for anything else.

| Key | Meaning |
| --- | --- |
| `subject` | `skill`, `plugin`, or `workspace` |
| `count` | The number to judge, from the table below. Use this or `when`, never both. |
| `when` | A [condition](#conditions). The rule reports each unit it is true for. |
| `max` | The limit when no policy sets one. Required with `count`. With `when`, it is required when the condition compares a number with `max`, and an error otherwise. |
| `severity` | The severity when no policy sets one. `warning` when left out. `off` makes the rule opt-in. |
| `message` | What is wrong. The finding adds the measured value and the limit. |
| `remediation` | What to do about it. Optional. |
| `examples` | Cases the rule must judge as stated |

| Subject | Counts |
| --- | --- |
| `skill` | `bodyCharacters`, `bodyLines`, `descriptionCharacters`, `discoveryCharacters`, `fileCount` |
| `plugin` | `discoveryCharacters`, `skillCount` |
| `workspace` | `fileCount`, `pluginCount`, `sharedReaderCount`, `skillCount` |

Each example gives `facts` for one unit and expects `finding` or `pass`. It is judged with the rule's `max`, or with `options: { max: 300 }` to show what a policy's setting does. A rule needs at least one example of each. Skillset checks every example each time it reads the package, so a package with a wrong example is an error wherever it is used. A rule can't be adopted until its examples pass.

### Promise a Whole Policy

An example shows one rule. A pass doesn't say that the rest of a policy accepts the same unit, and an example can contradict it. Say which one you mean with `promise: policy`:

```yaml
examples:
  # A local example: only this rule has to pass it.
  - { name: long body, facts: { bodyCharacters: 7900 }, expect: pass }
  # A promise: every rule of a policy with this rule on has to pass it.
  - name: a catalog entry
    promise: policy
    path: .skillset/skills/catalog/SKILL.md
    facts: { bodyCharacters: 900, bodyLines: 30, descriptionCharacters: 380 }
    expect: pass
```

If a preset of the package also sets `skill/description-budget: { max: 300 }`, the rule still passes the second example, and the promise is broken. `skillset trial check` names both rules, the preset that set the limit and what it was reached through, and the value that breaks it. An example without the promise is never judged this way.

| Checked | Under |
| --- | --- |
| `skillset trial check <package>` | Each preset of the package, or its defaults when it has no preset |
| `skillset trial check skillset.lint.yaml` | The workspace's policy, with everything it extends and its overrides |
| `skillset trial <draft-path>` | The policy with the draft. A promise that only the draft breaks blocks adoption. One that the policy breaks already is shown and blocks nothing. |

Each promise has one result:

- **Holds:** every rule that is on and can be judged from one example passes it.
- **Broken:** a rule that is on reports it. `skillset trial check` exits `1`.
- **Unknown:** no rule reports it, and one couldn't be judged. The example doesn't give a value that the rule reads, says with `null` that it doesn't exist, or gives a source count that its own text contradicts. Or an override decides and the example has no `path`. The result names the rule and the reason. It isn't an error, and it is never counted as a pass.

`path` says where the unit would be, from the workspace root, so that overrides apply to it as they would to a real one. The file doesn't have to exist. Without a path, a conflict is reported only when every combination of overrides reports it. A promise needs `expect: pass`, and can't have `options`, because the policy sets those.

Give the text rather than the count where you can. A `description` property also gives `descriptionCharacters`, and a `body` also gives `bodyCharacters`, `bodyLines`, and the headings. Rules that need more than one unit, such as `skill/duplicate-description`, are listed as what one example can't show. Checking a promise doesn't change what `skillset check --only lint` reports.

### Conditions

A condition is data. It names facts that Skillset already measures and compares them. It can't run code, match a pattern, or read a file, and a key it doesn't list is an error.

```yaml
rules:
  acme/few-files:
    subject: skill
    when: { fact: fileCount, gt: max }
    max: 20
    message: A skill should ship few files
    examples:
      - { name: at the limit, facts: { fileCount: 20 }, expect: pass }
      - { name: one over, facts: { fileCount: 21 }, expect: finding }
  acme/licensed:
    subject: skill
    when:
      all:
        - { fact: descriptionCharacters, phase: source, gt: 0 }
        - not: { property: license, phase: source, present: true }
    message: A described skill should declare a license
    examples:
      - { facts: { descriptionCharacters: 40 }, properties: { license: null }, expect: finding }
      - { facts: { descriptionCharacters: 40 }, properties: { license: MIT }, expect: pass }
```

A condition is one test, or `all`, `any`, or `not` around other conditions:

| Form | True when |
| --- | --- |
| `{ fact: <count>, <operator>: <number> }` | The count compares as stated. The operators are `gt`, `gte`, `lt`, `lte`, `eq`, and `ne`. Use exactly one. |
| `{ fact: <count>, gt: max }` | The count is over the rule's `max`, which a policy can set. Only `gt` can read `max`, and never below a `not`. For the least a value can be, use `lt: <number>`. |
| `{ property: <name>, equals: <text> }` | The text is exactly that text. Nothing in it is a pattern. Facts hold text trimmed, so a blank text or one with space around it is an error. |
| `{ property: <name>, present: true }` | The text exists. `present: false` is true when it doesn't. |
| `{ heading: <text>, level: 2 }` | The Markdown body has a heading with exactly that text. `level` is 1 to 6, and any level matches when it is left out. |
| `all: [...]` | Every condition in the list is true |
| `any: [...]` | At least one is true |
| `not: <condition>` | The condition is false |

| Subject | Counts | Properties | Headings |
| --- | --- | --- | --- |
| `skill` | The counts above | `description`, `license` | Yes |
| `plugin` | The counts above | None | No |
| `workspace` | The counts above | None | No |

A skill is measured twice: as authored (`source`) and as rendered (`rendered`). A test of a fact with both must say which, with `phase`. `bodyCharacters`, `bodyLines`, `description`, `descriptionCharacters`, `license`, and headings have both. `fileCount` and `discoveryCharacters` are rendered only, so `phase` can be left out. A plugin or workspace count has one phase.

For `license`, `source` is what the skill's own frontmatter declares, as `license` or `skillset.license`. It leaves out `skillset.license: none`, a `LICENSE.txt`, and a license the skill inherits. `rendered` is the `license` in each rendered copy. Not every target's copy carries it, so a skill that declares a license can have a copy without one. To ask whether an author declared a license, use `source`.

#### Several Rendered Copies

A standalone skill renders one copy for each target, and those copies can differ. A test of a rendered value is true when any copy makes it true:

- `not` around a test means that no copy makes it true.
- `present: true` means that at least one copy has the value, and `present: false` means that no copy has it.
- `ne` isn't the same as `not` around `eq`. `ne` is true when some copy differs, and `not` around `eq` when every copy does.
- A copy without the value is ignored when another copy has one.

For example, a skill renders three copies. Two have `license: MIT`, and one has no license. `{ property: license, phase: rendered, equals: MIT }` and `present: true` are true, and `present: false` is false. No test here can find the one copy without a license.

Each test is judged alone, so two tests in one `all` can be true for different copies.

A heading test reads the structure of the Markdown, not its lines. It matches an ATX (`## Usage`) or Setext heading at the top level of the document, by its text after inline code and emphasis are reduced to plain text. A line inside a fenced or indented code block, an HTML block, a block quote, or a list item is never a heading. There is one selector, and it selects by text and level only.

A condition can have at most 16 parts, counting each `all`, `any`, and `not`, and at most 4 levels, counting the condition itself. A larger one is an error that says to split the rule.

#### Missing Values

A value can be missing in two ways. A rule never reads either as zero, and never passes a unit because of one.

- **It doesn't exist.** A skill with no description has no `descriptionCharacters`. A comparison, `equals`, or heading test of it has no answer, so the rule leaves the unit out and reports that as a skip. The rule is still complete. `not` keeps this: `not` around a test with no answer has no answer either. To ask whether a value exists, use `present`, which always has one.
- **It couldn't be read.** A failed render leaves every rendered value unread. The rule leaves the unit out and is reported as incomplete, as a built-in rule is.

`all` and `any` decide as soon as they can. `all` is false when one part is false, and `any` is true when one part is true, whatever else is missing. Otherwise, a value that couldn't be read counts before one that doesn't exist.

#### Examples for a Condition

An example must give everything the condition reads, so it can't pass by leaving something out:

- `facts` for each count, and `properties` for each text.
- `body` for a heading test. It is Markdown text, read by the same reader that reads a real skill.
- A value is plain, or `{ source: ..., rendered: ... }` when the two phases differ. `null` says the value doesn't exist. A property can't be blank or have space around it, because no fact is. `descriptionCharacters` can't be 0 in a condition's example, because a missing description has no count. To find one, test `{ property: description, phase: source, present: false }`.

An example that the rule would leave out is an error, because that is neither a finding nor a pass.

#### Expanded Size and Shared Files

Two things a count of the authored file can't show are how large a skill is once its includes expand, and how many units one shared file reaches. Both are conditions:

```yaml
rules:
  acme/expanded-body:
    subject: skill
    when: { fact: bodyCharacters, phase: rendered, gt: max }
    max: 12000
    message: A skill should stay small after its includes expand
    remediation: Link the largest include instead of including it.
    examples:
      - { name: at the limit, facts: { bodyCharacters: { source: 900, rendered: 12000 } }, expect: pass }
      - { name: one over, facts: { bodyCharacters: { source: 900, rendered: 12001 } }, expect: finding }
  acme/shared-reach:
    subject: workspace
    when: { fact: sharedReaderCount, gt: max }
    max: 5
    message: A change to one shared file reaches many units
    remediation: Split the file, or raise the limit to accept the reach.
    examples:
      - { name: five units read the file, facts: { sharedReaderCount: 5 }, expect: pass }
      - { name: six units read the file, facts: { sharedReaderCount: 6 }, expect: finding }
```

The same two rules as TypeScript data. The `LintPackageRule` type checks that each test has one form with only its own keys, one operator, and a heading level from 1 to 6, and that no `all` or `any` is empty. Reading the package checks those too, and everything else, such as fact names, phases, where `max` can be used, size, and the examples:

```ts
import type { LintPackageRule } from "@skillset/schema";

export const rules = {
  "acme/expanded-body": {
    subject: "skill",
    when: { fact: "bodyCharacters", phase: "rendered", gt: "max" },
    max: 12_000,
    message: "A skill should stay small after its includes expand",
    remediation: "Link the largest include instead of including it.",
    examples: [
      { name: "at the limit", facts: { bodyCharacters: { source: 900, rendered: 12_000 } }, expect: "pass" },
      { name: "one over", facts: { bodyCharacters: { source: 900, rendered: 12_001 } }, expect: "finding" },
    ],
  },
  "acme/shared-reach": {
    subject: "workspace",
    when: { fact: "sharedReaderCount", gt: "max" },
    max: 5,
    message: "A change to one shared file reaches many units",
    remediation: "Split the file, or raise the limit to accept the reach.",
    examples: [
      { name: "five units read the file", facts: { sharedReaderCount: 5 }, expect: "pass" },
      { name: "six units read the file", facts: { sharedReaderCount: 6 }, expect: "finding" },
    ],
  },
} satisfies Record<string, LintPackageRule>;
```

Skillset reads the YAML or JSON manifest, not the TypeScript, so write the typed form out as JSON to ship it. `@skillset/schema` isn't published yet, so the import works only inside this repository for now.

- `acme/expanded-body` reads the body the compiler writes. Its finding points at the largest include.
- `sharedReaderCount` is one number for each file that a live unit references: the live units that read it, directly or through another file. Drafts don't count. The rule reports the workspace once, at the file that reaches furthest. An override can't exempt one shared file, because overrides select units. Because this rule only compares one count with `max`, `count: sharedReaderCount` says the same thing in the short form.

#### When a Fact Is Missing

A condition can read only the facts in the tables above. A rule can't compute one of its own. `skillset trial facts` lists them with what your workspace has for each. If your rule needs a number or a text that isn't there, ask for the fact with a fixture that fails for that reason alone:

1. Run `skillset trial brief <subject>/<name> --kind <count|text> --reason "<what the rule should catch>"`, for example `skillset trial brief skill/codeBlockCount --kind count --reason "A skill should have at most three code blocks"`. It prints a proposed package manifest and draft that use the fact, the error the manifest fails with today, and what an issue must say about the fact. It writes nothing. When a fact has that name but is of another kind, such as `skill/headings` for a count, it says what that fact can answer and how to ask for a new one under another name.
2. Add the two proposed files by hand, and replace the placeholder limit and example values with real ones.
3. Run `skillset trial check proposals/<name>`. It reports an error such as `when.fact names "codeBlockCount", which a skill does not have`, with the file and line, and prints the brief command again.
4. Open an issue in the Skillset repository with the files and that error. Say what the fact counts, for which subject and phase, and what it is when there is nothing to count.
5. If the fact is then measured both as authored and as rendered, add `phase: source` or `phase: rendered` to the condition. The proposed rule has no phase, and a rule must give one for a fact that has two.

The fixture is done when the package loads, its examples pass, and the workspace gets the finding. Until then, the rule can't be adopted, which is better than a rule that guesses. Don't write the rule against another fact as a stand-in.

#### Earlier Versions of Skillset

Lint packages aren't in a released Skillset yet, so no released version reads one. A build from before conditions rejects a rule with `when` as an unknown key and stops. It never skips the rule or runs part of it. The manifest stays at `version: 1`.

A preset is a policy without `version` or `packages`. It can set the package's own rules and the built-in ones, and can have `overrides`. It can extend built-in presets and presets of its own package, and not files or other packages. Set your own rules to `error` in a preset such as `acme/strict`, because the built-in `strict` sets only built-in rules. Two presets that extend the same one share it: it applies once.

To try a package before you publish it, declare its directory by path in a workspace and run `skillset check --only lint`.

### Types for a Package

A JSON manifest can give TypeScript authors the package's rule names, options, and preset names with no generated code, because TypeScript reads the keys of a JSON module:

```ts
import type manifest from "./skillset.lint-package.json";

export type RuleId = keyof typeof manifest.rules;
export type PresetName = keyof typeof manifest.presets;
```

That is why rules and presets are keyed by their full names. The importing project needs `resolveJsonModule`, which the `bundler` module resolution turns on. A YAML manifest can't be imported this way.

What isn't available yet: Skillset still reads only YAML and JSON policies, and `@skillset/schema` isn't published, so a package can't import `LintPolicy` to type a whole policy. Inside this repository, `LintPackageRules` and `LintPackagePresets` do that, and `scripts/__tests__/lint-package/` shows both. A rule with a `max` takes a limit there, and any other rule takes only a severity, as in a policy file.

### Upgrade a Package

- **A directory.** Edit it, then run `skillset check --only lint --since <ref>`. It selects every unit, and lists each rule that now runs differently, including one that is new, gone, or judges something else. A changed count or condition is shown in words, such as `it judged bodyCharacters, and now judges bodyCharacters (rendered) > max`.
- **A pinned package.** Install the new version with your package manager and change `version` in the policy, in the same commit. Until the two agree, lint stops with an error.
- `--since` can't compare across a pin that moved, because it reads only the version installed now. It says so, and selects every unit. To see what the upgrade changes, run `skillset check --only lint` before and after.
- A policy that names a rule or preset the new version dropped is an error that names it.
- A manifest with a `version` this Skillset doesn't read is an error. Upgrade Skillset, or stay on the earlier package.

Skillset trusts a pinned version to hold what it held before. It doesn't notice an edit inside `node_modules` that keeps the version, even in a repository that commits `node_modules`. Keep a package you change often in the workspace instead.

## Overrides

`files` and `exclude` match the authored path of a unit, such as `.skillset/skills/demo/SKILL.md` for a skill or `.skillset/plugins/kit/skillset.yaml` for a plugin. The path starts at the workspace root, also in a file from another directory.

| Pattern | Matches |
| --- | --- |
| `*` | Any part of one name |
| `**` | Any number of directories. It must be a whole name between slashes. |
| `?` | One character |
| `{a,b}` | Either one, within one name |
| `name/` | Everything below the directory, like `name/**` |

A pattern with brackets, backslashes, a leading `!` or `/`, `..`, a slash inside braces, or braces that don't match is an error. Matching is case-sensitive.

An override of the workspace's own policy that applies to no unit is listed in the report, because it usually means a path was renamed.

## Exempt One Unit

Turn a rule off, or raise its limit, for one path. The file is the record, so put the reason next to the setting. YAML has comments for that; JSON doesn't.

```yaml
version: 1
extends: [lean]
overrides:
  # The API table is read on every call, so a reference file would save nothing.
  - files: [.skillset/skills/api/]
    rules:
      skill/body-characters: { max: 14000 }
```

A raised limit is better than `off`, because the skill can still outgrow it. When the path is renamed, the report lists the override as unused.

## Keep the Earlier Defaults

These rules started with a body limit of 10,000 characters and with `eval/skill-coverage` on. To keep both:

```yaml
version: 1
rules:
  skill/body-characters: { max: 10000 }
  eval/skill-coverage: warning
```

## Try a Draft

To see who a rule would affect before you turn it on, write the change as a draft and run `skillset trial`. A draft is a policy file anywhere in the workspace that has only `version`, `rules`, and the `packages` those rules come from:

```yaml
# drafts/tighten.yaml
version: 1
packages:
  markers: ../lint/markers
rules:
  skill/description-budget: { max: 300 }
  markers/alpha: warning
```

```bash
skillset trial drafts/tighten.yaml
```

The preview renders the workspace once. Your policy as it is judges the result, and so does your policy with the draft's rules written into it. The preview then shows:

- each rule the draft sets, with its setting before and with the draft
- each example of the package rules it sets, with what the example expected and what it got
- for each rule, how many findings there are now and with the draft, and each finding the draft adds or removes
- each finding on both sides whose severity or limit is different, under `changed`, and the source of each one that stays the same, under `unchanged`
- the includes behind a finding, such as `through .skillset/shared/wrap.md > .skillset/shared/alpha.md`
- the sources whose findings differ, with `+` for a rule that starts to report the source, `-` for one that stops, and `~` for one whose severity or limit is different
- whether lint passes, is blocked, or is incomplete, now and with the draft
- the lines that adoption would write to the policy file, and every other rule that they turn on

```text
skill/description-budget: 1 finding now, 3 with the draft
  added (2)
    .skillset/skills/a1/SKILL.md
      description is 350 characters; the limit is 300
    .skillset/skills/b1/SKILL.md
      description is 420 characters; the limit is 300
  changed (1)
    .skillset/skills/plain/SKILL.md
      description is 520 characters; the limit is 300
      warning over 500, then warning over 300

lint status passed now, passed with the draft

policy skillset.lint.yaml
  would write rules.skill/description-budget: max 300

reviewed: sha256:59e7…4b32
skillset: preview only; to adopt these rules, run
  skillset trial drafts/tighten.yaml --root /path/to/workspace --adopt skill/description-budget --reviewed sha256:59e7…4b32 --yes
```

A preview writes nothing, runs nothing from the draft, and makes no network calls. `--adopt <rule>` tries only the rules you name, and can be repeated. `--json` gives the same report as data, with the schema `skillset.lint.draft@1`.

For a heading, `through` lists only the includes whose file has it, and none when the skill writes the heading itself. For the size of a body it lists every include, because each one adds to the size. When the preview can't tell which include is behind a finding, as when a variable makes the heading, it says `this skill includes` for each of them instead. It says both when a file has the heading but the body has it more often than the files account for.

Some rules can't judge anything in a preview. `workspace/grant-widened` compares access with an earlier commit, which a preview doesn't have, and other rules may find nothing of the kind they judge. The preview says `not judged here` and why. That doesn't mean the rule would report nothing.

Declaring a package turns on every rule it defines, each at its own default severity and limit. When you adopt one rule of a package that your policy doesn't declare yet, the others come on too, except those that are off by default. The preview lists each of them, whether or not it has findings:

```text
policy skillset.lint.yaml
  would write packages.markers: ./lint/markers
  would write rules.markers/alpha: warning
  also turns on markers/beta: error (package default)
```

Adoption doesn't write a setting for those rules. Their findings appear under `other rules`. To keep one off, set it to `off` in the draft and select it too.

### Adopt Rules From a Draft

The preview ends with a digest and the command that adopts what you reviewed. The command names the workspace, so you can run it from any directory. The JSON report has the same command in `adoptCommand`, as a list of arguments in `argv` and as text for a shell in `shell`. When a path has a character that isn't safe to paste, there is no `shell`, and the text output shows the list of arguments. The digest covers the draft, the selected rules, every policy file and package manifest that was read, the measured workspace, both reports, and everything else the preview shows. Adoption runs the preview again and writes only when the digest is the same:

```bash
skillset trial drafts/tighten.yaml --adopt skill/description-budget --reviewed sha256:59e7…4b32 --yes
```

Adoption writes one file, the policy at the workspace root, and creates `skillset.lint.yaml` when there is none. It writes only the rules you name with `--adopt` and the `packages` entry each of them needs, which also turns on the package's other rules. Comments, order, spacing, and every other setting keep their bytes. A rule that already has options keeps the ones the draft doesn't set. The examples stay in the package manifest, which adoption doesn't change.

Adoption refuses, writes nothing, and exits `1` when:

- anything the digest covers has changed since the preview
- an example of a package that a selected rule comes from is wrong
- the draft, a policy file, or a package changed just before the policy file was written
- another adoption in the same workspace is running and doesn't finish within 10 seconds

It exits `2` when `--yes` is given without `--reviewed`, or the other way round. It also exits `2` when a rule could not judge everything. The preview then says that the difference is not complete, shows the error when the workspace could not be rendered, and prints no digest. Fix what is incomplete first.

Skillset can't edit every way of writing a policy without rewriting it. It says why and asks you to add the rules by hand when `rules` or `packages` has entries between braces or is an alias in YAML, when the setting it would replace has a comment or an anchor inside it, or when a JSON file has several entries on one line. It fills an empty `{}`. It refuses a policy file that isn't valid UTF-8.

Adoptions in the same workspace take turns, so the second of two at once sees the policy that the first one wrote, and refuses. Review the preview again to adopt the rest.

Running the same adoption again writes nothing and exits `0`, because the policy already says what the draft asks.

An adoption ends with how to undo it. Each line names one entry it wrote, what it wrote there, and the draft and package the entry came from:

```text
to undo
  remove packages.markers (adoption wrote ./lint/markers, from drafts/tighten.yaml, package lint/markers)
  remove rules.markers/alpha (adoption wrote warning, from drafts/tighten.yaml, package lint/markers)
  Edit skillset.lint.yaml by hand. If a rules or packages section is left with no entry, remove its key too or write {} after it, because a policy can't have a blank one. Removing a packages entry also turns off the other rules of that package.
```

For an entry that replaced an earlier setting, the line says `set <entry> back to` with the earlier setting. When adoption created the policy file, deleting the file undoes it. There is no undo command: you make the edit, and `skillset explain <path>` shows where each setting comes from afterwards. The JSON report has the same steps in `adoption.undo`.

A draft can't have `extends` or `overrides`. Put those in the policy itself.

## Try a Suggested Fix

A change that clears one finding can cause another. `skillset trial fix` tries suggested fixes before anyone edits the source. Each fix is a patch file in the workspace, as `git diff` writes one:

```bash
skillset trial fix fixes/cut.patch fixes/move.patch
```

```text
lint status passed now, with 1 finding

fixes/cut.patch: REGRESSION
  changed .skillset/skills/guide/SKILL.md
  removed .skillset/skills/guide/references/detail.md
  adds error skill/bundle-link-missing .skillset/skills/guide/SKILL.md: ...

fixes/move.patch: works
  changed .skillset/skills/guide/SKILL.md
  changed .skillset/skills/guide/references/detail.md
  removes warning skill/body-characters .skillset/skills/guide/SKILL.md: body is 298 characters; the limit is 200

skillset: fixes/move.patch works; nothing was written, so apply the one you choose yourself
```

Each patch is applied and rendered alone in a disposable copy, and linted there with the workspace's policy. The command then compares that report with the one you have now. It never writes to the workspace. To use a fix, apply the patch yourself, such as with `git apply`.

| State | Meaning |
| --- | --- |
| `works` | It removes at least one problem and adds none, and the changed source renders |
| `regression` | It adds a problem or makes one worse, whatever else it removes. A body that is over its limit and grows is worse. |
| `no-effect` | It removes no problem and adds none |
| `does-not-render` | The changed source doesn't load or render, for a reason that isn't a rule's finding |
| `incomplete` | Nothing got worse, but a rule couldn't judge everything |
| `unusable` | The patch can't be read, doesn't apply, or changes something other than authored source |

A patch can add, change, and remove text files in the authored source. It can't change the policy, a file the policy extends, a lint package, the workspace config, release records, or generated output, because then the two reports would not be about the same rules.

When a rule can't judge everything with the fix, as when the render fails, a finding of that rule that is gone isn't shown as removed. When a rule couldn't judge everything before the fix, a finding of that rule is shown as `now reports` and doesn't count as new.

The command exits `0` when at least one fix works, `2` when none does and one is incomplete, and `1` otherwise.

## Choose a Limit From Earlier Revisions

A limit that fits today's workspace may have been wrong a month ago. `skillset trial replay` judges pinned snapshots of a workspace with the rules of one [draft](#try-a-draft):

```bash
skillset trial replay drafts/tighter.yaml --at v1.0.0 --at main --at v0.9.0
```

```text
draft drafts/tighter.yaml, 449b14720274

v1.0.0 (d8cc01ee6737): judged, 50 units, 55143cbc8cd2
  plugin/skill-count: 1 finding, 1 judged; measured plugin:kit 48

main (d1ceaf3996e6): judged, 31 units, 6c859ee7727f
  plugin/skill-count: 0 findings, 1 judged; measured plugin:kit 29

v0.9.0: MISSING
  why: v0.9.0 names no commit in this clone; nothing was fetched

v1.0.0 to main
  plugin/skill-count: 1 change, 0 the same
    no longer reports plugin:kit at 48

main to v0.9.0
  plugin/skill-count: not compared; v0.9.0 is missing
```

`--at` takes a Git revision and `--fixture` takes a directory of the workspace that is a workspace itself. Give either one as often as you need. Each revision is compared with the one before it, in the order you give them, also when you give one twice. Fixtures have no order, so they aren't compared.

For a rule with a `max`, `measured` shows the value of each unit whatever the limit is. A package rule can compare more than one value with `max`, and then the one that decides is shown: the smallest under `all`, and the largest under `any`. A unit has no value when no `max` changes its result. When the draft's limit could judge a unit and another one would need a value that isn't there, as when the snapshot doesn't render, the text says `no value for` the unit and `--json` lists it under `unmeasured`. The two values above show that a limit of 30 would have reported the plugin at `v1.0.0`, and a limit of 50 would have reported neither revision. The text lists the five largest values, and `--json` has all of them.

| State | Meaning |
| --- | --- |
| `judged` | Every rule judged everything it applies to |
| `incomplete` | A rule couldn't judge everything, as when the snapshot doesn't render, or part of the snapshot was left out |
| `missing` | The revision isn't in this clone, or the fixture isn't in the workspace |
| `unusable` | The snapshot is there and doesn't load as a workspace |

Each snapshot is judged alone. `workspace/grant-widened` compares two states, so it judges nothing here and says `0 judged`.

A snapshot that couldn't be judged stays in the report with its reason, and no change is claimed between it and another. A change names the units it is about. A renamed skill has a new id, so it shows as one that is gone and one that is new.

Only the draft's rules are used, as the draft and its packages are now. The policy a revision had is ignored. The report has a digest of the draft with its packages and one of each snapshot's files, so you can tell whether two replays had the same inputs. The Skillset version also decides what a rule measures, and it isn't part of either digest.

A revision is read from the objects in this clone, without a checkout. Nothing is fetched, no Git filter or hook runs, and no code from the snapshot runs. Skillset copies the files to a temporary directory, reads them there, and removes the copy. What Git ignores follows from the snapshot's own `.gitignore` files, including the ones above a workspace that isn't at the root of its repository. Your checkout, `.git/info/exclude`, and your global excludes have no part in it. A link that leads outside the snapshot, a link to an absolute path, and a submodule are left out and listed. A fixture is copied without `.git` and `node_modules`.

The command exits `0` when every snapshot was judged, and `2` when one wasn't.

## Tell a Better Workspace From a Weaker Policy

Two lint reports can't show why a finding went away. The skill may be shorter, or the limit may be higher. `skillset trial compare` judges the content of two revisions by the policy of each:

```bash
skillset trial compare --at v1
```

```text
before v1 (17fb9eae2032): policy declared
after HEAD (0c9bca13275e): policy declared

findings
  content before, policy before: 0
  content after, policy before: 1
  content before, policy after: 0
  content after, policy after: 0

policy changes
  WEAKER plugin/skill-count: limit-increased; warning at 30 to warning at 50, set
  by a default and skillset.lint.yaml; for plugin:kit

changed findings
  HIDDEN plugin/skill-count plugin:kit: plugin has 31 skills; the limit is 30
    cause: policy; warning at 30 before, warning at 50 after
```

Here one change added a 31st skill and raised the limit from 30 to 50. Neither revision has a finding of its own, so the two reports are the same. The comparison shows the finding that the higher limit hides.

`--at` takes a Git revision. Give the earlier one first. The later one is `HEAD` when you leave it out, so commit your work before you compare it. Both are read [without a checkout](#choose-a-limit-from-earlier-revisions), and nothing is fetched or run.

Each finding that differs has a cause:

| Cause | Meaning |
| --- | --- |
| `content` | The new content alone makes the difference |
| `policy` | The new policy alone makes the difference |
| `both` | Each makes a part of it, such as a new value from the content and a new severity from the policy |
| `either` | The new content is enough, and so is the new policy |
| `together` | Neither is enough without the other |
| `unknown` | The rule couldn't judge everything in one of the four runs |

A finding that both revisions have is changed when its value, severity, limit, or targets differ, or for a rule from a package, its message. A new line or file alone doesn't count.

A finding is gone from the content when its skill is deleted or renamed, too. The report then says that only one revision has the unit.

A policy change is `weaker` when a rule is removed, turned off, or off for more units, when its severity drops, or when its limit goes up. It is `stronger` when it goes the other way. It is `unclear` when a change does both, when a rule with the same id judges something else, or when the settings differ only for paths that no unit has.

A rule can also be replaced by one that misses a case, while the number of rules and findings stays the same. So each example that a [package](#packages) rule of the earlier policy reports is judged by the later policy. An example that no rule reports anymore is `DROPPED`. An example without a path is judged as one that no override names, and is `unknown` when only an override could make a rule report it. A rule that already reported the example beside the example's own rule doesn't count as the replacement.

The exit code is `0` when all four runs are complete, and `2` when one isn't, as when a policy needs an installed npm package that the revision doesn't contain. A weaker policy doesn't change the exit code. The report is evidence for a reviewer or another tool, and loosening a policy can be the right choice. For the same commits and the same Skillset version, `--json` always has the same output, with the schema `skillset.lint.comparison@1`.

The built-in rules and their defaults are those of the Skillset that you run. A default that changed between two Skillset releases doesn't show here.

## Write a Rule With an Agent

An agent can write a rule with the same steps an author uses. Each step is a command, and each command has a tool of the same name on a local server:

| Step | Command | Tool |
| --- | --- | --- |
| See which facts a rule can read, and what the workspace has for each | `skillset trial facts` | `trial_facts` |
| Check a draft, a package, or the policy, with its examples and [promises](#promise-a-whole-policy) | `skillset trial check <path>` | `trial_check` |
| Ask for a fact that doesn't exist | `skillset trial brief <subject>/<name> --kind <count|text> --reason <text>` | `trial_brief` |
| Preview the findings a draft adds and removes | `skillset trial <draft-path> [--adopt <rule>]` | `trial_preview` |
| See what a draft reports at [earlier revisions](#choose-a-limit-from-earlier-revisions) | `skillset trial replay <draft-path> --at <revision>` | `trial_replay` |
| See whether [content or policy](#tell-a-better-workspace-from-a-weaker-policy) changed the findings | `skillset trial compare --at <before> --at <after>` | `trial_compare` |
| [Try a fix](#try-a-suggested-fix) for a finding | `skillset trial fix <patch>...` | `trial_fix` |
| Adopt the rules you reviewed | `skillset trial <draft-path> --adopt <rule> --reviewed <digest> --yes` | `trial_adopt` |

The work goes in this order:

1. State what the rule should catch, in one sentence. That sentence becomes the rule's `message`.
2. Run `skillset trial facts` and choose the fact the rule reads. If none fits, run `skillset trial brief` and stop there. See [When a Fact Is Missing](#when-a-fact-is-missing).
3. Write the rule in a [package](#write-a-package) with one example that should get a finding and a nearby one that should pass, and a draft that sets it.
4. Run `skillset trial check` on the package and on the draft until both are valid. A problem has its file, line, and the key it is at. Reading a file stops at its first problem, so check again after each fix.
5. Run `skillset trial` on the draft and read who the rule would affect. Change the rule or the draft and preview again until the findings are the ones you mean.
6. Show the preview to the person who owns the policy. Adopt only when they agree, with the digest of the preview they saw.

`skillset trial facts` exits `2` when it couldn't read every value, as when the workspace doesn't render, and then says that a count is not the whole workspace. `skillset trial check` exits `1` when the file has a problem or a promise is broken. Neither writes anything, and `skillset trial brief` doesn't read the workspace at all.

### Serve the Steps to an Agent

`skillset trial serve` offers the same steps to an agent as tools, over the Model Context Protocol on standard input and output:

```json
{
  "mcpServers": {
    "skillset": { "command": "skillset", "args": ["trial", "serve", "--root", "/path/to/workspace"] }
  }
}
```

- The server works on one workspace, the one given at start. No tool takes another root, and a path outside the workspace is refused.
- It is read-only unless you start it with `--write`. Without that flag `trial_adopt` isn't listed, and a call to it is refused with the reason. A person can then run the command that `trial_preview` returns in `data.adoptCommand`.
- With `--write`, `trial_adopt` still needs the `reviewed` digest of a preview, and refuses when anything the digest covers has changed since. It writes the one policy file that `skillset trial --yes` writes.
- It opens no network connection, and runs no code from the workspace, a draft, or a package. The only program it can start is Git: `git check-ignore`, to learn whether Git ignores an output directory, `git apply`, to apply a patch in a disposable copy, and `git rev-parse`, `git ls-tree`, `git cat-file`, and `git init`, to read a revision into such a copy. Git reads its own configuration for that, which can be outside the workspace, such as `~/.gitconfig`. Skillset itself reads only the workspace.

Each tool returns the JSON that its command prints with `--json`, as `structuredContent` and as text. `isError` is true when the command would exit with a code other than `0`, and the code is in `exitCode`. So a refused adoption, an invalid draft, and an incomplete listing each come back as a result to read, not as a protocol error.

The server speaks protocol versions `2025-11-25`, `2025-06-18`, and `2024-11-05`, and the client starts with `initialize`. A client that asks for any other version is offered `2025-11-25`. That includes `2025-03-26`, which requires a server to accept batches of messages, because this server takes one message at a time. It has tools only. A client that speaks only a later version that has no `initialize` can't connect yet.

## See What Applies

`skillset explain <path>` lists each rule's setting for that path and where each option comes from:

```text
policy
  skill/body-lines: error over 300 (severity: preset strict; limit: skillset.lint.yaml)
  eval/skill-coverage: off (skillset.lint.yaml overrides[0])
  acme/short-body: error over 6,000 (severity: preset acme/strict of @team/lint-rules 1.2.0; limit: preset acme/base of @team/lint-rules 1.2.0)
```

A package in the workspace reads as `in lint/acme`. A package rule that nothing sets has its package's own default, shown as `package acme in lint/acme`. The report lists each declared package with the number of rules it defines, and the JSON report has its name, version, and directory under `policy.packages`.

`skillset check --only lint --since <ref>` compares the policy with the one where your branch left that ref, and lists each rule whose severity, limit, or scope is different, with the units it affects. That includes a change in a file the policy extends, or in a package kept in the workspace. A changed policy file or package manifest selects every unit, and so does an earlier policy that can't be read.

A policy that can't be used stops both commands with an error that names the file and the setting.
