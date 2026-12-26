---
"skillset": minor
---

Breaking: reject a test declaration whose `runtime.expect.contains`, `runtime.expect.notContains`, or `checks.files[].contains` is not a non-empty string. Such a value, for example the unquoted number in `notContains: 500`, was ignored, so the test passed without checking it. Quote the value to keep the assertion.
