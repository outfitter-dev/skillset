---
"skillset": patch
---

Make `release apply` safe to run again after a run that ended before it finished. A change entry the recorded release already names is no longer released a second time; the rerun writes any history, state or release record the first run did not reach, removes its pending file and rebuilds generated output. Ctrl-C during `release apply` now restores the pending entries and their records.
