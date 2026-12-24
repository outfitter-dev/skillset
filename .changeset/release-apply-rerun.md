---
"skillset": patch
---

Make `release apply` safe to run again after a run that ended before it finished. A change entry the recorded release already names is no longer released a second time; the rerun removes its pending file and rebuilds generated output without adding history, ledger or release records. Ctrl-C during `release apply` now restores the pending entries and their records.
