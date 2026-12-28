---
"skillset": minor
---

`skillset trial compare --at <before> [--at <after>]` tells a better workspace from a weaker lint policy. It judges the content of both revisions by the policy of both, and says whether the content or the policy made each finding differ. It also shows findings that the later policy hides, what each policy change does, and examples that no rule reports anymore. The result is evidence and never fails a build by itself. The rule authoring server has the same step as `trial_compare`.
