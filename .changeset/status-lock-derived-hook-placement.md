---
"skillset": patch
---

`skillset status` no longer fails its inspection on workspaces that use automatic session-hook placement. Inside the workspace read boundary it replays the placement the last build recorded in the lock instead of asking Git, so default workspaces get a completed observation and `status --activation` runs.
