---
"@skillset/env": minor
---

Breaking: reject a `[share]` copy pattern that starts with `./` and show the pattern to use instead. Such a pattern follows gitignore syntax, where `./` never matches, so the file was silently not copied into new worktrees. Replace `./.env.local` with `/.env.local`.
