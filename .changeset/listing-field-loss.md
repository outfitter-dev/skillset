---
"@skillset/core": minor
---

Report authored `skillset.listing` fields that no enabled target carries as `lossy` render results (`render/<target>-listing-field-omitted`), including values a provider override replaced. Under the default `compile.unsupportedDestination: error` policy these now block the build instead of being dropped silently; enable a target that carries the field, remove it from source, or set the policy to `warn`.
