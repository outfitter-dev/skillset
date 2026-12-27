---
"skillset": minor
---

`skillset reconcile --use output` now carries body edits made in generated rule files back to the authored rule: `.claude/rules/`, `.cursor/rules/`, an `AGENTS.md` built from one rule, the front page of the root `AGENTS.md`, and the Claude project instructions. Previews print the source patch, for skills too, and `skillset check --ci` includes it for edited files. An edit to a derived field such as Cursor `globs` is refused and names the authored field to change.

Reconciling is also safer for skills: authored `{{...}}` tokens stay in place, CRLF line endings are kept, and an edit is refused when the source has changed since the last build or when the edited body would be read as frontmatter.
