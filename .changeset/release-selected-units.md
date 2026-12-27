---
"skillset": minor
---

`skillset release plan` and `release apply` accept source units, such as `skillset release apply plugin:tools --yes`, and release only their pending changes. The others stay pending with the versions a full release would give them. A change with scopes on both sides stops the release, and problems outside the selection are warnings.
