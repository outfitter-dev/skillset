---
"skillset": patch
---

Skills and plugins can ship a file named `skillset.lock`, for example as a sample. Skillset copies it byte for byte instead of reading it as one of its own locks, in `build`, `check`, `update`, `resolve` and `reconcile`.

A source file or directory with a backslash in its name now stops the build with an error that names it. Before, a rule such as `a\b.md` was recorded under a path that did not match the file on disk. Rename the file to fix it.
