---
"skillset": patch
---

Preserve a shipped skill's identity across `skillset rename`, including release history, pending change evidence, distribution and internal-use selectors, and the append-only `source.moved` lifecycle event. Refuse retired-name history collisions and live renames that would detach a paired draft.
