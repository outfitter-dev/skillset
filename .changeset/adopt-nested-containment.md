---
"skillset": patch
---

Stage nested adoption destinations correctly on POSIX when a directory name starts with two dots and a literal backslash.

Keep nested plugins separate during adoption on Windows, including when the repository root is itself a plugin.

Use the shared filesystem boundary check for transaction cleanup while preserving case-sensitive move identities.
