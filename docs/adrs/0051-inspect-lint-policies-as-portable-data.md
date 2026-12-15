---
id: 51
slug: inspect-lint-policies-as-portable-data
title: Inspect Lint Policies as Portable Data
status: proposed
created: 2026-12-12
updated: 2026-12-12
owners: ['[galligan](https://github.com/galligan)']
depends_on: [29]
---

# ADR-0051: Inspect Lint Policies as Portable Data

## Context

A maintainer can choose a budget while editing TypeScript. A reviewer opening the same repository needs to inspect that budget without granting the repository code execution. Native inspection must work with neither Node nor Bun on PATH under [ADR-0029](0029-global-cli-native-distribution.md#native-releases-use-an-explicit-target-and-artifact-contract).

## Decision

Use one versioned data contract for lint policy. Keep it separate from `skillset.yaml`. This proposal covers SET-968's local proof and leaves normal CLI discovery unchanged.

```yaml
version: 1
preset: strict
rules:
  plugin/skill-count: { max: 30 }
  workspace/plugin-count: { max: 30 }
```

Schema checks the version, preset, registered IDs and nonnegative safe integer limits. Each registry entry binds a subject to a count it supplies. A composed registry adds literal IDs to TypeScript completion and runtime validation together. A policy cannot request arbitrary code or load a package by name. Both producer and consumer need the same registry. The proof composes a third-party file budget in memory and embeds only built-ins in the inspector.

The inspector takes workspace plugin counts and per-plugin skill counts from the resolved graph. Each configured rule reports once per subject above its inclusive maximum, in sorted rule order. The proof uses warnings for `standard` and errors for `strict`. These are experimental severity choices. Workbench can adapt the resulting lint diagnostics through its existing bridge with an explicit workspace or plugin subject.

### Inspection accepts data only

The proof expects exactly one regular file at the inspected root, named `skillset.lint.yaml`, `skillset.lint.ts` or `skillset.lint.json`. Multiple candidates are an error even when identical. Never merge, select by timestamp or fall back after a parse error. Keep a trusted producer in a separate directory when inspecting its compiled JSON. Production discovery should preserve existing lint defaults when no file exists.

The static reader accepts this exact TypeScript wrapper around a JSON object.

```ts
import type { LintPolicy } from "@skillset/schema";

export default {
  "version": 1,
  "preset": "strict",
  "rules": { "plugin/skill-count": { "max": 30 } }
} satisfies LintPolicy;
```

The type position gives editor checks inside this workspace. Inspection never resolves the import or invokes a transpiler. JSON syntax excludes comments, trailing commas, unquoted keys, calls, spreads and computed values. Wrapper spelling and whitespace are deliberately narrow. Duplicate keys fail. Formatting tools can produce valid TypeScript outside this subset. Prefer YAML for hand-edited portable data until the cost of a bundled syntax parser is justified.

### Trusted compilation is separate

The proof's Bun-only producer requires `--trust-code <file>` before importing the module. It supports normal TypeScript composition, including computed budgets. The author grants full process authority to that file and its transitive imports. Validation after execution cannot contain side effects or guarantee deterministic output. Run it only on reviewed inputs and review the resulting JSON. Inspection never invokes this producer, even when the static reader rejects a file.

## Consequences

The [native proof](../../scripts/__tests__/lint-policy/policy.test.ts) compares both authoring formats and compiled JSON at 30 and 31, including a marker that only trusted execution creates. It builds a dedicated inspector with embedded Bun. It does not establish distribution parity for the shipping CLI, public package availability, compiled artifact freshness, filesystem race resistance or sandboxing of trusted code. Public type distribution remains subject to [ADR-0029's package boundary](0029-global-cli-native-distribution.md#each-package-has-one-role).

## References

- [Tenets](../project/tenets.md#builds-do-not-imply-trust) keep execution authority explicit.
- [ADR-0029](0029-global-cli-native-distribution.md) governs native independence and private package boundaries.
- [Schema contracts](../development/schema-contracts.md) assign shared validation to Schema.
