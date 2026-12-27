---
"skillset": patch
---

A scope may now set `skillset.license` to a license id and keep its own `LICENSE.txt`. The file ships as the notice and the id fills the manifest `license` field. Import and adoption no longer refuse a plugin or Agent Skill whose manifest names a license id and also bundles license text; only `license: none` beside a bundled notice still fails.
