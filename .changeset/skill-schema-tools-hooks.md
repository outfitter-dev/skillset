---
"skillset": patch
---

Make the published JSON Schemas reject what a build already rejects, so editors flag it earlier. The skill schema rejects unknown or wrongly typed `tools` keys. The skill, agent, and plugin schemas reject empty hook attachment lists and attachment objects without `hook`. Text that is only spaces is rejected in `tools` policies, hook attachments, and the assertions of a test declaration.
