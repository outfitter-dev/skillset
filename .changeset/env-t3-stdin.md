---
"@skillset/env": patch
---

Run every step of a T3 Code setup or teardown script that contains a quote or backslash, even when a step reads standard input, and fail the script when it cannot be decoded. Emitted files now carry emitter format v4, so the next apply rewrites generated files once.
