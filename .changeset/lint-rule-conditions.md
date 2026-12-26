---
"skillset": minor
---

A rule in a lint package can now have a condition, written under `when`, in place of a count.

A condition is data. It compares counts with `gt`, `gte`, `lt`, `lte`, `eq`, and `ne`, tests a text property for an exact value or for being set, and matches one Markdown heading by text and level. `all`, `any`, and `not` join these. It can't run code, match a pattern, or read a file. A condition can have at most 16 parts, counting each `all`, `any`, and `not`, and 4 levels. A line inside a fenced code block is never a heading.

- A rule has `max` only when its condition compares a count with `max`. A policy can then set the limit. For any other rule, a policy can set only the severity.
- An example must give every value the condition reads, including the Markdown body for a heading. Skillset judges every example with the code that judges real units, each time it reads the package, so a rule with a wrong example can't be adopted.
- A value that doesn't exist or couldn't be read is never zero and never a pass. The rule leaves that unit out. It reports the rule as incomplete when a value couldn't be read.
- Three facts are new: a skill's headings, the license it declares and the one each rendered copy carries, and `sharedReaderCount`, the number of live units that read each shared file. A rule can now limit a skill's size after its includes expand, and how many units one shared file reaches.
- `skillset explain` on a shared file shows the findings that point at it.
- `--since` shows a changed condition in words. In the JSON report, `policyChanges` entries have `judges` where they had `counts`.

The lint policy guide shows both new rules in YAML and TypeScript, and says how to ask for a fact that is missing. A build of Skillset from before this change rejects a rule with `when` as an unknown key. The manifest stays at `version: 1`.
