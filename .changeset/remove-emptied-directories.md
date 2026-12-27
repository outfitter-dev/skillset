---
"skillset": patch
---

Remove every directory a source write empties. A skill with two or more companion directories used to leave its own empty directory behind, in source and in generated output, when `skillset promote` moved its files out. A directory that still holds anything is left alone.
