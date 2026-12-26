---
"skillset": minor
---

Add the steps of writing a lint rule as commands, and the same steps as local tools for an agent.

- `skillset trial facts` lists every fact a rule can read, with what it means and how many values the workspace has for it. It exits `2` when it could not read every value.
- `skillset trial check <path>` checks a draft or a rule package and its examples, and gives each problem with its file, line, and key. It exits `1` when there is one.
- `skillset trial brief <subject>/<name> --kind <count|text> --reason <text>` prints a proposed fixture and what to say when asking for a fact that doesn't exist. It writes nothing.
- `skillset trial serve` offers those steps and the preview as tools over the Model Context Protocol on standard input and output, for one workspace. It is read-only. With `--write` it also offers adoption, which still needs the digest of a reviewed preview. It makes no network calls and runs no code from the workspace.

Each tool returns the JSON its command prints with `--json`.

An adoption with `skillset trial --yes` now ends with how to undo it: the entries to remove or set back, and the draft and package each came from. The `skillset.lint.draft@1` report has the same steps in `adoption.undo`.

`skillset trial` with no draft path now names these routes in its error. A draft whose path is exactly `facts`, `check`, `brief`, or `serve` has to be given as `./facts` and so on.
