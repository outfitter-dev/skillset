---
"skillset": minor
---

Breaking: resolve `--since` to a commit before reading its files, and report a value that names no commit as an unknown Git ref. A tree such as `HEAD^{tree}` is no longer accepted; pass a commit, branch, or tag instead. A commit-message search such as `:/fix the build` still works.
