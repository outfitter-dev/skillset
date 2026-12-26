---
"skillset": patch
---

Skills and plugins can ship a file named `skillset.lock`, for example as a sample. Skillset copies it byte for byte instead of reading it as one of its own locks, in `build`, `check`, `update`, `resolve`, `reconcile` and `dev`. `skillset resolve` also leaves a conflicted `skillset.lock` in a nested workspace or a test fixture for you to merge. Before, it kept one side and staged it.

Two source layouts that never worked properly now stop the build with an error that names the file:

- A name with a backslash, such as `rules/a\b.md`. It was recorded under a path that did not match the file on disk. Rename it, and delete the generated copies with the old name, because the old lock can't find them. Files in `node_modules` don't count.
- A project island file that lands where Skillset keeps a lock, such as `_claude/skills/skillset.lock`, or inside a directory with that name. The next build failed on it. Move or rename it.

A configured plugin lock stays a Skillset lock when the file is missing or damaged.
