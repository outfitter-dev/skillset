---
"skillset": patch
---

Keep the automatic SessionStart hooks when `skillset move` or `skillset rename` writes in a repository that ignores its skill roots. The disposable copy they compile in has no Git repository, so the hooks were taken out and the output was stale after the write.
