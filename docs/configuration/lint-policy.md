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

The [rule reference](../development/features/lint.md#capability-rules) says what each one judges, and [how the defaults were chosen](../development/features/lint.md#default-limits). `workspace/grant-widened` compares with an earlier commit, so it only reports under `--since`.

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

A rule reports a unit whose count is over a limit:

| Key | Meaning |
| --- | --- |
| `subject` | `skill`, `plugin`, or `workspace` |
| `count` | The number to judge, from the table below |
| `max` | The limit when no policy sets one. Required. |
| `severity` | The severity when no policy sets one. `warning` when left out. `off` makes the rule opt-in. |
| `message` | What is wrong. The finding adds the measured value and the limit. |
| `remediation` | What to do about it. Optional. |
| `examples` | Cases the rule must judge as stated |

| Subject | Counts |
| --- | --- |
| `skill` | `bodyCharacters`, `bodyLines`, `descriptionCharacters`, `discoveryCharacters`, `fileCount` |
| `plugin` | `discoveryCharacters`, `skillCount` |
| `workspace` | `fileCount`, `pluginCount`, `skillCount` |

Each example gives `facts` for one unit and expects `finding` or `pass`. It is judged with the rule's `max`, or with `options: { max: 300 }` to show what a policy's setting does. A rule needs at least one example of each. Skillset checks every example each time it reads the package, so a package with a wrong example is an error wherever it is used.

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

What isn't available yet: Skillset still reads only YAML and JSON policies, and `@skillset/schema` isn't published, so a package can't import `LintPolicy` to type a whole policy. Inside this repository, `LintPackageRules` and `LintPackagePresets` do that, and `scripts/__tests__/lint-package/` shows both.

### Upgrade a Package

- **A directory.** Edit it, then run `skillset check --only lint --since <ref>`. It selects every unit, and lists each rule that now runs differently, including one that is new, gone, or counts something else.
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
