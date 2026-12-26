---
"skillset": minor
---

Add `skillset trial <draft-path>`, which previews what a draft lint policy would change before any of it is adopted. The preview judges one render of the workspace with the policy as it is and with the draft's rules, and shows each example's expected and actual outcome, the findings the draft adds, removes, and changes, the sources they belong to, the includes behind a finding, and the lint status on each side. A rule that judged nothing says why instead of showing zero. The preview writes nothing. `--adopt <rule> --reviewed <digest> --yes` writes only the named rules and the packages they come from into the workspace's policy file, keeps every other byte of it, and refuses when anything reviewed has changed, an example is wrong, or the preview is incomplete.

Declaring a package turns on every rule it defines at its own default, so adopting one rule of a new package also turns on the others. The preview lists each of them with its severity, whether or not it has findings.

Every command that reads a lint policy or package now refuses a file that isn't valid UTF-8.
