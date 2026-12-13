---
"skillset": patch
---

Reject non-portable backslash names when discovering, comparing and staging plugin sources on macOS and Linux. This keeps literal filenames distinct from nested paths, matching the existing direct import check.
