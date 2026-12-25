---
"@skillset/env": minor
---

Breaking: refuse to update a generated environment file when Git fails or times out while Skillset looks up its local history. Previously a Git failure was treated as "no history", so an update could overwrite hand edits. Fix the reported Git error and apply again, or delete the generated file to have it written again. A broken `.git` entry counts as a Git failure too, and a repository reached through a linked folder now uses its own history.
