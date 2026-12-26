---
"skillset": patch
---

Repository adoption now records `adopt.manifest-scope-changed`, an error-severity finding, when a native Claude plugin manifest lists only some of its skills and the generated package would ship the others, or leave a listed one out.
