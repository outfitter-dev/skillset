---
"skillset": patch
---

Make the published skill, agent, and plugin JSON Schemas reject the `tools` policies and hook attachments that a build already rejects: unknown or wrongly typed `tools` keys, empty hook attachment lists, and attachment objects without `hook`. Editors now flag them before a build does.
