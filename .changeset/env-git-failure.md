---
"@skillset/env": patch
---

Refuse to update a generated environment file when Git fails or times out while Skillset looks up its local history. Previously a Git failure was treated as "no history", so an update could overwrite hand edits.
