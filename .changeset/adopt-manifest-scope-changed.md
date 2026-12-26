---
"skillset": patch
---

Repository adoption now records `adopt.manifest-scope-changed`, an error-severity finding, when a native Claude plugin holds skills that neither the default `skills/` scan nor its manifest `skills` entries reach and the generated package would ship them, or would leave out a skill Claude loads.
