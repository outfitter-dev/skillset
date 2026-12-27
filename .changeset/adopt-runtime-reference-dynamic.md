---
"skillset": patch
---

Adoption now reports a plugin file that builds a package path at run time, such as `${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js`, as an `adopt.runtime-reference-dynamic` warning instead of saying nothing. No dependency is inferred from the path; accept the finding once every file it can name ships.
