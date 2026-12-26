---
"skillset": minor
---

Add `skillset trial <draft-path>`, which previews what a draft lint policy would change before any of it is adopted. The preview judges one render of the workspace with the policy as it is and with the draft's rules, and shows each example's expected and actual outcome, the findings the draft adds and removes, the sources they belong to, and the include chain behind a finding. It writes nothing. `--adopt <rule> --reviewed <digest> --yes` writes only the named rules into the workspace's policy file, keeps every other byte of it, and refuses when anything reviewed has changed, an example is wrong, or the preview is incomplete.
