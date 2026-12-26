---
"skillset": minor
---

Breaking: refuse a change reason with a line that starts with `Bump:`, `Group:`, `Ignored:`, `Scope:`, or `Scopes:`. `change add`, `change reason`, and `change migrate` used to accept it, and the line then silently changed the entry's release impact, scopes, or ignored state. Reword the line, for example by starting it with another word. `change add --group` now also refuses a value with a line break.
