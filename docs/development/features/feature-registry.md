---
description: The feature registry defines how maintainers add, validate, document evidence for, regenerate, and troubleshoot capability entries.
---

# Feature Registry

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `feature-registry` | `implemented` | `not_applicable` | `not_applicable` | `not_applicable` |
<!-- skillset:generated:end feature-support -->

Related vocabulary: [Support Vocabulary](../../reference/features/README.md#support-vocabulary)

The feature registry is Skillset's typed record of feature identity, static provider capability, ownership, documentation, and evidence. It is internal compiler infrastructure, not a public extension API. The generated [support matrix](../../reference/support-matrix.md), authored feature pages, diagnostics, [render results](render-results.md), and conformance checks consume the same entries.

## Ownership and Inputs

`packages/core/src/feature-registry.ts` owns feature entries and Skillset's support decisions. `@skillset/provider-evidence` owns adopted provider [destination](../../glossary.md#destination)-format snapshots, JSON Schema snapshots, manual overlays, and dated runtime evidence. Core references those facts; it must not copy their provider inventories into another registry.

Each Core entry accepts these maintainer-facing fields:

| Field | Meaning |
| --- | --- |
| `id` | Stable feature id used by docs, diagnostics, render results, reports, and future conformance checks. |
| `title` | Reader-facing feature name. |
| `summary` | One-sentence feature description. |
| `kind` | Broad feature family such as source, metadata, workflow, plugin component, target-native, adoption, or change management. |
| `status` | Feature entry status: implemented, planned, reserved, deferred, future, or unsupported. |
| `sourceShape` | Source path, config key, frontmatter key, or generated fact shape that defines the feature. |
| `targetSupport` | Static capability records for each supported [target](../../glossary.md#target). |
| `targetSupport.<target>.provider` | References to adopted destination formats, schemas, overlays, and unsupported destination keys. |
| `runtimeSupport` | Optional runtime, distribution, or harness support records. |
| `renderOwner` | Module or workflow that owns rendering/reporting behavior. |
| `validationOwner` | Module or workflow that owns validation behavior. |
| `docs` | Authored pages that explain the feature. |
| `evidence` | Documentation, source, tests, fixtures, provider facts, or bounded assumptions supporting the claim. |

Keep entries compact. Examples, authoring guidance, and detailed caveats belong on the linked public or development feature page.

## Outputs and Consumers

Registry support is a static capability claim; a [render result](render-results.md) is a fact about one operation. For example, the registry says whether Codex can represent plugin dependencies in general, while a [build](../../glossary.md#build) result says whether one dependency was rendered, degraded, excluded by scope, or rejected under the active policy.

`docs:generate` reads registry `docs` links and `targetSupport` rows to update generated feature-support blocks and the support matrix. Core diagnostics and `skillset lookup` use feature ids and support vocabulary. Adapter conformance compares representative produced results with the declared capability rather than treating the registry itself as runtime proof.

Feature ids may appear in locks, structured diagnostics, operation reports, `status`, `explain`, and conformance fixtures. They do not belong in ordinary provider artifacts unless a target contract explicitly requires them.

The internal output conformance report counts distinct file paths. Shared files retain every applicable render-result role and validate each role independently; outcome order does not select a winning provider. Identical diagnostics are deduplicated, while distinct provider or standard findings remain attributable. Direct single-role inputs remain supported. Shared plugin skills retain the compatible frontmatter envelope; these structural checks do not establish provider recognition or runtime behavior.

When conformance receives current generated locks, it uses their primary skill anchors and matching rendered source identity to exclude copied resources from skill validation. Lock paths are resolved beside the supplied lock, including isolated output prefixes. Malformed or inconsistent supplied ownership fails extraction explicitly; missing primary files cannot be substituted by resources. Auxiliary-only Codex entries are not primary skill entries. Callers without locks retain classification for conventional provider paths. A SKILL.md without a resolved provider or standard role and without a recognized conventional path produces an unclassified-skill diagnostic. That diagnostic names the output and available source path without inventing a provider reference; callers can supply resolved role metadata to select validation.

## Changing the Registry

When adding or changing an entry:

1. Confirm the render and validation owners and the exact source shape.
2. Add provider evidence strong enough for each support claim. Implemented destination claims should prefer checked-in provider snapshots plus renderer tests.
3. Link the page that owns the reader or maintainer explanation.
4. Update renderer, validator, diagnostic, and conformance evidence in the same change when the support claim changes.
5. Regenerate and verify the [projections](../../glossary.md#projection).

## Test Declaration Anchors

Test evidence may supply an optional `testTitle` alongside its descriptive `note`. `docs:check` and `docs:generate` require that exact title to occur once in the referenced repository file as a static `test` or `it` call imported from `bun:test`. Aliases and the direct `only`, `skip`, `todo`, and `concurrent` modifiers are supported, including declarations inside suites. Comments, strings, shadowed names, suite titles, computed titles, namespace imports, and `each` expansions are not accepted as anchors. Use a uniquely named static declaration when adding an anchor; legacy notes without `testTitle` remain descriptive only.

This maintainer check parses source without executing it. A skipped test still has a declaration; the check proves neither execution nor the truth of its assertions or evidence note. Review the actual assertions and run the appropriate tests when changing a claim. Core's `checkFeatureRegistryDrift` continues to check file references; declaration validation belongs to the documentation gate and adds no TypeScript parser dependency to the compiler runtime.

Anchors are Core registry metadata, not source frontmatter. Registry and lookup consumers can expose them. Evidence identities distinguish anchored declarations in the same file, while unanchored crosswalk ids remain unchanged. Render-result normalization deliberately omits `testTitle`, preserving persisted result and lock evidence. The public capability reference continues to omit contributor paths. Changing evidence on a capability can change its authority hash; review that evidence rather than refreshing pins without qualification.

## Provider Evidence Refresh

Provider evidence refresh is explicit and never runs during ordinary builds or checks:

```bash
bun run providers:check
bun run providers:diff
bun run providers:update
```

`providers:check` compares adopted sources with upstream. `providers:diff` reports readable changes and manual-review surfaces. `providers:update` rewrites checked-in snapshots only after review.

### Hosted Provider Validation Refresh

The registry maintainer owns the Claude, Codex, Cursor, and Agent Skills validation lanes. Check their authoritative upstream identities explicitly:

```bash
bun run providers:validate:check
```

The command reports each registry pin as `current`, `changed`, or `refresh-failed`; `refresh-failed` is the fetch-failed outcome and must not be treated as current evidence. Ordinary builds and checks remain offline. For a `changed` lane, review the provider release or commit, update its exact pin, source publication time, retrieval time, immutable acquisition URLs, hashes, and complete validator dependency closure in `packages/provider-evidence/src/provider-validation.ts`.

Run `bun run providers:validate:hosted` in the hosted Linux workflow against the candidate. Acquisition downloads allow up to three attempts for transient network failures, HTTP 5xx responses, and HTTP 429 rate limits. For a 429, the downloader honors a valid `Retry-After` of at most 30 seconds and uses backoff if the header is missing or invalid. A longer requested wait, any other 4xx, or a hash mismatch fails acquisition immediately.

The report distinguishes `validation-current`, `stale-verification`, `validation-pending`, acquisition failures, and validator failures. A validator-rejected candidate keeps the prior `lastSuccessfulValidation` receipt and known-good pin; do not advance that receipt from a fetch, source edit, or failed run. After the exact candidate passes, record the hosted run URL, completion time, and exact pin as `lastSuccessfulValidation`, then rerun both commands and review the generated provider-validation reference. A stale receipt requires the same hosted validation even when the upstream pin remains current. Ordinary runs fail at the freshness gate before validating, so renew a stale receipt by dispatching **Provider Validation** with `refresh` enabled: that run skips only the up-front freshness assertion, still validates every lane, and its passing run URL and completion time become the new `lastSuccessfulValidation`.

These lanes are separate from the provider schema snapshot commands above; `providers:check`, `providers:diff`, and `providers:update` do not refresh hosted CLI or helper pins.

Run:

```bash
bun run docs:generate
bun run docs:check
bun run conformance:adapters
bun run test:focused -- packages/core/src/__tests__/feature-registry.test.ts packages/core/src/__tests__/feature-registry-check.test.ts
```

Package-facing changes under `packages/core/src/**` or `packages/provider-evidence/src/**` also follow the [package release procedure](../package-releases.md).

## Troubleshooting

- A duplicate id, unknown vocabulary value, incomplete target row, invalid evidence reference, or missing documentation link is a registry validation failure; fix the owning entry rather than weakening the checker.
- A generated support block or matrix mismatch means registry facts changed without regeneration, or authored docs point at the wrong feature. Regenerate and inspect the projection.
- A registry row that disagrees with emitted output is a conformance failure. Verify the renderer and provider evidence before changing the support classification.
- Provider [drift](../../glossary.md#drift) without a reviewed migration remains manual review; do not update a snapshot merely to make `providers:check` green.

## Evidence and Decisions

- [Feature Reference and Schema Registry](../../adrs/0005-feature-reference-and-schema-registry.md) defines the decision.
- `packages/core/src/feature-registry.ts` defines the current typed registry.
- `packages/core/src/feature-registry-check.ts` checks documentation, evidence, and coverage drift.
- `packages/provider-evidence/src/{index.ts,schema-snapshots.ts,provider-runtime-evidence.ts}` owns provider evidence.
- `packages/core/src/activation-policy.ts` derives Skillset [activation](../../glossary.md#activation) claims, stages, reasons, actions, and fallback semantics from that evidence.
- `packages/core/src/__tests__/{feature-registry,feature-registry-check}.test.ts` pins registry vocabulary, evidence, documentation links, and coverage behavior.
- [Deterministic Projection and Adapter Conformance](../../adrs/0019-deterministic-projection-and-adapter-conformance.md) defines the registry-to-output evidence loop.
