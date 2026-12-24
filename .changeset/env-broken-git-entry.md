---
"@skillset/env": patch
---

Refuse to update a generated environment file when a `.git` entry is present but Git cannot identify the repository, including dangling symlinks and unreadable paths.
