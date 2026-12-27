---
description: Takes a workspace from its first lint rule to a shared preset, a CI check, and a verified refactor, with recovery steps.
---

# Adopt Lint Rules

This guide takes a [workspace](../glossary.md#workspace) from no lint policy to one that your team shares and CI checks. It then uses the same measurements to fold one skill into another. You see what each change does before anything is written.

The examples use an invented bicycle workshop with three skills: `patch-tube`, `true-wheel`, and `tune-gears`. Use your own skill names, rule names, and package names in their place.

## Before You Start

- **A Skillset that has lint.** Skillset 0.34.0 doesn't have it. Run `skillset trial facts`. If it says that it expected another command, your version is too old.
- **A workspace that builds.** `skillset check` passes. If it reports an old lock or a setting that is no longer supported, fix that first, because lint needs the workspace to load. See [Troubleshooting](../troubleshooting.md).
- **A clean Git worktree.** Every step below is easy to undo when your earlier work is committed.

Nothing here needs a network connection, a model, or an account, except installing a package in [step 5](#5-share-rules-across-repositories).

## 1. See Where You Stand

```bash
skillset check --only lint
```

Without a policy, the built-in rules run with their default limits, and each finding is a warning. The command writes nothing. It exits `0` when nothing blocks. It exits `1` for a finding with severity `error`, and also when the workspace, the policy, or a package can't be read. It exits `2` when some rules couldn't finish.

## 2. Write One Rule

State what the rule should catch in one sentence: "A skill should show an example." Then look for a fact that answers it:

```bash
skillset trial facts
```

`headings` answers this one. If no fact fits, stop and read [When a Fact Is Missing](../configuration/lint-policy.md#when-a-fact-is-missing).

A rule lives in a package, and a package can be a directory in your workspace. Give the rule one example that should get a finding and one that should pass:

```yaml
# lint/shop/skillset.lint-package.yaml
version: 1
namespace: shop
rules:
  shop/has-examples:
    subject: skill
    when: { not: { heading: Examples, level: 2, phase: source } }
    message: A skill should show an example
    remediation: Add a second-level heading named Examples, with one worked case.
    examples:
      - { name: no section, body: "# Tune gears", expect: finding }
      - { name: has the section, body: "## Examples", expect: pass }
```

Write a draft policy that turns it on. A draft changes nothing until you adopt it:

```yaml
# drafts/examples.yaml
version: 1
packages:
  shop: ../lint/shop
rules:
  shop/has-examples: warning
```

Check both files. Each command prints every example with what it expected and what it got:

```bash
skillset trial check lint/shop
skillset trial check drafts/examples.yaml
```

## 3. Preview It

```bash
skillset trial drafts/examples.yaml
```

The preview lists each finding the draft adds or removes and the exact lines it would write to the policy. If the findings aren't the ones you meant, change the rule and preview again.

To see everything lint knows about one skill, use `explain`:

```bash
skillset explain .skillset/skills/tune-gears/SKILL.md
```

## 4. Adopt It

The preview ends with a command that holds the digest of what you reviewed. Run that command as printed:

```bash
skillset trial drafts/examples.yaml --adopt shop/has-examples --reviewed sha256:<digest> --yes
```

It creates `skillset.lint.yaml` when there is no policy. If the draft, the policy, a package, or the workspace changed after the preview, it writes nothing and asks you to review again.

Adopting one rule from a package you didn't use before also turns on that package's other rules, except those that are off by default. The preview names each one after `also turns on`.

Start a rule as a `warning`. Change it to `error` when its existing findings are fixed, so the first day of the rule doesn't block unrelated work.

## 5. Share Rules Across Repositories

When a second repository needs the same rules, publish the package and pin one exact version of it. Install it with your package manager, because Skillset installs nothing:

```yaml
# skillset.lint.yaml
version: 1
packages:
  shop: ./lint/shop
  team: { name: "@team/lint-rules", version: 1.2.0 }
extends: [team/recommended]
rules:
  shop/has-examples: warning
overrides:
  # A tube patch has one way to go, so an example adds nothing.
  - files: [.skillset/skills/patch-tube/]
    rules:
      shop/has-examples: off
```

`team/recommended` is a preset the package defines. Your own `rules` come after it, and your `overrides` come last. `skillset explain` shows where each setting on a path comes from.

Before you commit, compare the policy with the one in your last commit:

```bash
skillset check --only lint --since HEAD
```

It names each rule whose severity, limit, or scope is different, with the skills it affects.

[Lint Policy](../configuration/lint-policy.md) has every rule, option, and preset, and how to [write a package](../configuration/lint-policy.md#write-a-package).

## 6. Check It in CI

`skillset check` and `skillset check --ci` don't run the lint policy. Add a step of its own to your workflow:

```bash
bunx @skillset/cli check --only lint
```

When the policy uses an installed package, install your dependencies before this step. Pin the `@skillset/cli` version, as [Continuous Integration](continuous-integration.md#choose-the-ci-distribution) describes.

## 7. Refactor and Verify

Commit your policy first, so that the refactor is the only change you would have to undo.

Lint can show that a workspace has more skills or more menu text than you want. One fix is to fold a skill into a reference file of another skill:

```bash
skillset refactor fold .skillset/skills/true-wheel .skillset/skills/tune-gears/references/true-wheel.md
```

The preview compiles the change in a disposable copy. Read these parts before you go on:

- **Direct entries lost.** People can no longer call the skill by name, and a model can no longer choose it.
- **Context.** The menu gets shorter, and the text a reader opens gets longer.
- **Tasks for a person.** What the plan can't decide, such as where the other skill should mention the new file.

The preview prints more than one digest. Run the command it ends with, which has the digest of the whole plan:

```bash
skillset refactor fold .skillset/skills/true-wheel .skillset/skills/tune-gears/references/true-wheel.md --reviewed sha256:<digest> --yes
```

Then do the tasks and build. A link from the other skill to the new file is usually the first:

```markdown
When the wheel wobbles, follow [true a wheel](references/true-wheel.md).
```

```bash
skillset build --yes
skillset check
skillset check --only lint
```

The preview lists the lint findings the refactor adds and removes under your policy, but it doesn't refuse a refactor that adds an error. Run lint again to confirm the result. The other skill now ships more files, so a rule on `fileCount` can start to report it.

`skillset check --ci` then asks for a change entry for both skills and prints the commands that record them. [Refactors](../reference/features/refactors.md) lists what a plan shows and what it refuses.

## Recover

| Situation | What to do |
| --- | --- |
| You adopted a rule and want it gone | Follow the `to undo` lines that adoption printed. When adoption created the policy, delete the file. |
| Adoption or a refactor says something changed | Nothing was written. Preview again and use the new digest. |
| One skill is a fair exception | Add an [override](../configuration/lint-policy.md#exempt-one-unit) with the reason in a comment. |
| `@team/lint-rules is not at node_modules` | Install your dependencies. |
| The policy pins one version and another is installed | Install the pinned version, or change the pin and review what the new version sets. |
| You wrote a refactor and want to go back | If it isn't committed and the worktree was clean before it, run `git stash --include-untracked`. This sets aside every uncommitted change, not only the refactor. |
| You want the skill back later | Remove links to the reference file from the other skill and run `skillset build --yes`. Then run `skillset refactor extract <file> <new-skill-directory> --description "<text>"`, review it, and run the command it ends with. A name that has release history can't be used again. |

An unusable policy stops only `check --only lint`, `explain`, and `trial`. `skillset build` and plain `skillset check` keep working.

## Change the Policy Format or Version

- **YAML to JSON, or back.** Keep one policy file at the root. Write the other form, delete the first, and run `skillset check --only lint --since HEAD`. The two forms are the same when it lists no rule with a different setting.
- **TypeScript.** Skillset doesn't read `skillset.lint.ts`. You can still [type a package's rule names](../configuration/lint-policy.md#types-for-a-package) from its JSON manifest.
- **A new package version.** Install it and change the pin in the same commit. See [Upgrade a Package](../configuration/lint-policy.md#upgrade-a-package).
- **The first lint defaults.** To keep the earlier, tighter limits, see [Keep the Earlier Defaults](../configuration/lint-policy.md#keep-the-earlier-defaults).
- **`skillset.yaml` doesn't change.** The lint policy is a separate file, and no step here edits the workspace config.

## Limits

- A rule reads only the facts that `skillset trial facts` lists. It can't run code or match a pattern.
- Lint measures text and structure. It doesn't show that an agent chooses the right skill or follows it.
- Some skills can't be folded, for example one with hooks, eval cases, or change entries that aren't released yet. [Refactors](../reference/features/refactors.md#what-is-refused) has the full list.
- A refactor preview compiles the workspace more than once, so it takes several times as long as lint. The difference shows in a workspace with hundreds of skills.
