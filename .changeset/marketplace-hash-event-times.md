---
"skillset": patch
---

Marketplace catalog lock entries no longer hash the time a change event ran, so adopting or refreshing the same source gives the same lock. Existing locks with a marketplace entry show its source hash as stale once; rebuild to refresh it.
