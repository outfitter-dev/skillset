---
"skillset": patch
---

Importing a native plugin with an `agents/` directory now moves it to the plugin's `subagents/` source instead of copying it to the retired location, where the build refused it. Agent files still ship in the bundle's `agents/` directory; CRLF line endings in agent Markdown become LF, and an agent containing `{{` template syntax is refused before the plugin is claimed. The move is recorded as a `native.agents-path` normalization.
