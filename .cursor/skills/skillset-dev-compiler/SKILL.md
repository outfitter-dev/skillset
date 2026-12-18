---
description: Implement or review Skillset compiler behavior, standalone packages (legend, writer, env), package ownership, rendering, command composition, operation results, and generated-output semantics. Use for changes under apps/skillset or packages/core, provider-evidence, legend, writer, env, lint, transforms, toolkit, or workbench that are not primarily shared schema-contract changes.
metadata:
  skillset.schema: "1"
  version: 0.1.0
name: skillset-dev-compiler
---

# Skillset Compiler Development

## Work From The Owner

1. Read `docs/project/tenets.md`, the relevant ADRs, and `docs/development/package-ownership.md`.
2. Inspect the closest implementation, its package-root API, and focused tests before editing.
3. Place provider-neutral compiler facts and write semantics in `@skillset/core`; keep CLI parsing, presentation, prompts, and exit mapping in `apps/skillset`.
4. Keep provider evidence in `@skillset/provider-evidence`, shared source shape in `@skillset/schema`, authoring diagnostics in `@skillset/workbench`, and reusable lint or transform behavior in their owning packages.
5. Keep standalone packages (`@skillset/legend`, `@skillset/writer`, `@skillset/env`) independent of the compiler (`bun run standalone-packages:guard`). Source `@skillset/env` worktree capability facts from `@skillset/legend/worktrees` and delegate surgical JSONC edits, diffs, and target ownership classification to `@skillset/writer` (bundled into `@skillset/env`'s `dist/index.js` without adding unpublished workspace runtime dependencies).
6. Require a legend-sourcing adapter under `packages/provider-evidence/src/legend-sourcing/<id>.ts` and a `recorded-versions.json` entry whenever adding a provider (agent runtime or workspace host) to `docs/reference/legend/v1/providers.json`; `scripts/docs/__tests__/legend-providers.test.ts` enforces this rule.
7. Return structured diagnostics and operation facts from compiler layers. Do not hide writes, call `process.exit`, or make core behavior depend on terminal presentation.

Read [references/package-map.md](references/package-map.md) when choosing an owner, changing a large implementation anchor, or deciding whether an internal should become a package-root export.

## Review Transform Meaning

Apply the transform review contract in `CONTRIBUTING.md` and the meaning-before-syntax tenet. Require current primary evidence for the source construct and each target representation at the exact recognizer breadth, including regex captures and context assumptions. Do not infer intent from provider prefixes, filenames or ambiguous `@...` syntax; preserve unknown meaning or leave it provider-native.

Review recognition, transformation, automatic dialect declaration and exception validators together. Pair a supported semantic case with nearby negative cases and assert output bytes; one recognized span cannot opt unrelated document text into translation. A reversible `.claude/` prefix replacement can still invent an unsupported destination. Synthetic intent fixtures prove dispatch, not real provider support.

Use existing loss/unsupported result contracts. Exceptions need an owner, rationale, exact target scope, evidence and regressions. Entry metadata and finite coverage are mechanical checks, not semantic proof; inspect evidence freshness and unsupported contexts explicitly. Follow `fixtures/README.md` for conformance and pinned external comparison evidence.

## Implement And Verify

- Add focused tests for each behavior change and run them with `bun run test:focused -- <test-files...>`.
- Run `bun run typecheck` for TypeScript or package changes.
- Run `bun run standalone-packages:guard`, `bun run check:legend` (for legend changes), and `bun scripts/env-smoke.ts` (for `@skillset/env` or bundled writer/worktrees changes).
- Run the relevant deterministic or adapter conformance lane for rendering, destination, provider, or structured-result changes.
- If self-hosted source or generated-output promises change, run `bun run skillset:build`, inspect the generated diff, then run `bun run skillset:check` and `bun run skillset:check:outputs`.
- Add the required package Changeset and Skillset change entry when the release or source-change contracts require them.
- Run `bun run check` before handoff.

Do not publish, install generated artifacts, mutate user-level provider configuration, or turn provider-specific behavior into fake portable behavior.
