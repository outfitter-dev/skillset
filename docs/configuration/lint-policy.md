---
description: A lint policy sets the severity, limits, and scope of lint rules, and can extend presets and other policy files.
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

A policy is data. Skillset doesn't run or download anything to read one. It doesn't read TypeScript or JavaScript policies, or the `.yml` spelling, and says so when it finds one at the root.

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
- `strict` makes every breach of a limit an error. It adds no limit, and leaves the rules without a limit as they are.
- Presets combine, so `extends: [lean, strict]` makes the tighter limits errors.
- A path starts with `./` or `../`, is relative to the file that names it, and ends in `.yaml` or `.json`. The file must be inside the workspace, and can't be or be behind a symbolic link.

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
```

`skillset check --only lint --since <ref>` compares the policy with the one where your branch left that ref, and lists each rule whose severity, limit, or scope is different, with the units it affects. That includes a change in a file the policy extends. A changed policy file selects every unit, and so does an earlier policy that can't be read.

A policy that can't be used stops both commands with an error that names the file and the setting.
