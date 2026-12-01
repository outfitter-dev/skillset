---
"skillset": patch
---

`skillset status` now reports destination-policy render blockers as completed blocked observations (exit 0), names a shell-quoted managed path in its reconcile next action, and still surfaces a corrupt scoped Claude rules lock when no source remains. `doctorSkillset` keeps an unreadable workspace config as a build error in its report instead of rejecting. Plugin dependency ranges accept prerelease versions again; `supports` constraints still reject them.
