---
"@skillset/cli": minor
---

Reserve `--scope` for configuration destinations. Use repeatable `--only skills|plugins|instructions` with build, diff, list, explain and output checks. Change entries take positional source units and new source placement uses `--in`. Claude hook setup uses `--scope local`, while Codex project setup keeps `--scope project`. Retired spellings fail as usage errors.

Filtered standalone skill output retains unsupported hook diagnostics for its selected destination.
