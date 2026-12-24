---
"skillset": patch
---

Recover a workspace write that did not finish. A confirmed write now records where every file it holds belongs before it moves the first one, so a process that ends early no longer leaves files in a `.skillset-workspace-transaction-*` directory with nothing saying where they go: `status`, `diff` and `check` report the directory, and the next confirmed write puts the files back before it continues. Ctrl-C, `SIGTERM` and `SIGHUP` now stop a write between steps and restore the workspace before the process exits. A marketplace update stopped midway leaves each file whole.
