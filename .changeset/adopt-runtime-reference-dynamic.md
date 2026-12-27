---
"skillset": patch
---

Adoption reports two more kinds of plugin file reference instead of saying nothing:

- A package path built at run time, such as `${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js`, becomes an `adopt.runtime-reference-dynamic` warning. No dependency is inferred from the path; accept the finding once every file it can name ships.
- A reference to a file that import renamed, such as a hook that reads `${CLAUDE_PLUGIN_ROOT}/LICENSE` after import renamed the notice to `LICENSE.txt`, becomes an `adopt.runtime-reference-omitted` error whose message names the new file.
