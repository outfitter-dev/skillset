---
"skillset": patch
---

Importing a native plugin with an `agents/` directory now moves it to the plugin's `subagents/` source instead of copying it to the retired location, where the build refused it. Agent files are unchanged and still ship in the bundle's `agents/` directory. The move is recorded as a `native.agents-path` normalization.
