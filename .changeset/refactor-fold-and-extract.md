---
"skillset": minor
---

Add `skillset refactor fold <skill-dir> <skill>/references/<name>.md` and `skillset refactor extract <playbook> <new-skill-dir> --description <text>`. A fold turns a skill into a reference playbook of another skill, and an extract turns a playbook back into a skill.

Both preview by default and write nothing. The plan shows the file mapping, the generated files added, changed and removed, the evaluations affected, the direct entries a fold removes, menu text against loaded text in characters, permissions, other placements with their costs, and the tasks left to a person. It is compiled in a disposable copy of the workspace, with no model and no network.

A plan is written only with `--reviewed <digest> --yes` and the digest the preview printed. A workspace that changed since the preview is refused as stale. A plan that would drop hooks, eval cases, resources, listed references or a person-only invocation limit is refused instead of guessed at. Plain prose is never rewritten; it is listed as a task.
