---
"skillset": patch
---

Support native Codex plugin hooks that call an MCP tool. Validate the handler fields for each event and keep `SessionEnd` command-only. Emit adaptive status text on the Claude and Codex handlers that display it. The shared schema and compiler now reject misplaced group-level `statusMessage`. Move it into each affected handler in native files.
