---
"skillset": minor
---

Add `skillset change split <@ref> <source-unit>...`, which moves some source units of a pending change, with their recorded evidence, into a new entry with the same reason, bump, and group. It previews by default and writes with `--yes`. When a pending change spans a scoped release, `skillset release plan` now prints the exact split command.
