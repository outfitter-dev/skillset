---
"skillset": patch
---

`skillset status --activation` now gives a skip reason that covers any failure to gather activation evidence, not only a render failure. The bundled Windows preflight qualifies the PowerShell script shim that bare `skillset` resolves to, so a package-manager install is no longer reported as unknown.
