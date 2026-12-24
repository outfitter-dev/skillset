---
"skillset": minor
---

Add `skillset check --only lint`, a read-only lint report for a workspace. It exits `0` when nothing blocks, `1` for a blocking finding, and `2` when lint could not finish. `--since <ref>` reports only the units that changed files affect, including every reader of a changed shared file. Plain `check`, `check --only outputs`, and `check --ci` are unchanged.

`skillset explain <path>` now also shows lint findings and measured sizes, in a new `lint` field under `--json`. Two paths that it used to call unknown are now explained:

- A shared file that a unit reads was `kind: "unknown"` with exit `1`. It is now `kind: "source-shared"` with exit `0`, and lists its readers.
- A skill's evals file was `kind: "unknown"` with exit `1`. It is now `kind: "source-skill"` with exit `0`.

When the render fails, `explain` still exits `1`, but it now shows the lint findings for a source file beside the error.
