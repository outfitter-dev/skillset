---
"skillset": minor
---

Breaking: a write is now refused while a `.skillset-workspace-transaction-*` directory that Skillset cannot roll back itself still holds workspace files, and `skillset check` exits 1 in that state. This covers directories left by earlier releases, which kept no record. To continue, move the held files under `preimages/` back to their paths if they are missing there, delete the directory, and run the command again; the message lists the files.

Recover a workspace write that did not finish. A confirmed write now records where every file it holds belongs before it moves the first one, so a process that ends early no longer leaves files in a `.skillset-workspace-transaction-*` directory with nothing saying where they go: `status`, `diff` and `check` report the directory, and the next confirmed write puts the files back before it continues. A file you already restored yourself counts as put back, and a leftover directory that holds no workspace files is removed. Ctrl-C, `SIGTERM` and `SIGHUP` now stop a write between steps and restore the workspace before the process exits. Files created or edited after the interruption are left in place. A marketplace update stopped midway leaves each file whole.
