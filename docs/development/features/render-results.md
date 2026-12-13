---
description: The render-result contract defines how maintainers record, enforce, inspect, and verify per-operation destination outcomes.
---

# Render Results

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `render-results` | `implemented` | `not_applicable` | `not_applicable` | `not_applicable` |
<!-- skillset:generated:end feature-support -->

Related vocabulary: [Support Vocabulary](../../reference/features/README.md#support-vocabulary)

A render result records what one operation did with one [source unit](../../glossary.md#source-unit) for a provider [target](../../glossary.md#target), an adopted `standardProfile`, or both logical consumers of one [destination](../../glossary.md#destination). The feature registry owns static capability; render results own operation-specific facts such as rendered, transformed, degraded, skipped, unsupported, or failed output.

## Ownership and Inputs

`packages/core/src/render-result.ts` owns schema `skillset-render-result@2`, normalization, serialization, and structural validation. `render-result-collector.ts` derives build records from the resolved [build](../../glossary.md#build) graph, generated lock items, companion files, and unsupported features. `apps/skillset/src/import.ts` creates import-specific records, while `apps/skillset/src/adopt.ts` aggregates survey, import, and build results. `render-result-policy.ts` enforces unsupported-destination policy. Build, import, adoption, status, and explain presentation consume the normalized record instead of inventing parallel outcome vocabularies.

The schema fields are:

| Field | Contract |
| --- | --- |
| `schema` | Exact `skillset-render-result@2` stamp. Readers still accept persisted `skillset-render-result@1` records, which cannot carry `standardProfile`, and advance them to `@2` after validation; writers emit only `@2`. |
| `sourceUnit` | Required stable source selector. |
| `sourcePath` | Optional review and diagnostic path. |
| `featureId` | Required feature-registry id or event id. |
| `target` | Optional provider target for target-specific facts. |
| `standardProfile` | Optional Agent standard identity for standard-owned facts; never a provider target. |
| `destination` | Optional non-empty artifact or scope beneath the target. |
| `status` | Required render-result status. |
| `reason` | Required for `degraded`, `lossy`, `unsupported`, and `failed`. |
| `policy` | Default, scope/target exclusion, or unsupported-destination decision. |
| `outputs` | Sorted generated paths and optional output kinds. |
| `outputRoot` | Optional logical output root whose `skillset.lock` carries an output-less result that source-unit ownership cannot place, such as the skill root of an omitted project copy. |
| `diagnostics` | Sorted structured diagnostic references. |
| `evidence` | Sorted registry evidence supporting the classification. |

Normalization produces deterministic field order and sorts outputs, diagnostics, and evidence. External-doc evidence requires a verification date.

For a result without files, an explicit `outputRoot` takes precedence. Otherwise the workspace lock remains the fallback. Other locks retain the result only when the resolved provider skill root, standard root or plugin membership identifies them. A project copy records omissions for the copied skill. The package lock records omitted plugin features, even when a project copy of one of its skills is present. A directory name alone cannot establish ownership. An isolated build applies the same rules inside its mirror.

## Render-Result Statuses

| Status | Maintainer meaning |
| --- | --- |
| `rendered` | Faithful target representation was produced. |
| `target_native` | Explicit provider-specific source passed through to its matching target. |
| `transformed` | File shape changed while authored intent was preserved. |
| `metadata_only` | Information was retained for provenance or a sidecar but is not target-enforced. |
| `degraded` | A useful but weaker fallback was produced. |
| `lossy` | The available [projection](../../glossary.md#projection) would drop required meaning. |
| `unsupported` | The destination cannot represent the feature faithfully. |
| `externally_managed` | Installation, [activation](../../glossary.md#activation), distribution, or another external owner controls the behavior. |
| `intentionally_skipped` | Scope, target configuration, or policy excluded the output. |
| `failed` | Validation or rendering could not produce safe output. |

Provider-only plugin components outside a destination's component contract are uncovered: they use `intentionally_skipped`, `policy: default`, an explicit support reason, and `plugin-component-uncovered` diagnostic provenance without output for that destination. They do not block supported provider output or imply runtime support. Invalid standard-carried components, dependency edges, and project-use hydration retain their existing policy. See [ADR-0046](../../adrs/0046-provider-only-plugin-components-remain-uncovered.md).

The default unsupported-destination policy is `error`. `warn`, `skip`, and `force` can soften only `lossy` and `unsupported`; `failed` always blocks. A softened result retains the renderer's already-defined output set and provenance. It cannot synthesize output, broaden a provider capability, or relabel an unsupported projection as faithful. A softened selected build that would contain only lock files and no usable output still fails; usable output is checked across the selected build, not separately for each enabled target.

## Outputs and Consumers

Build, diff, and output checks return render results through structured operation results and persist applicable records in [generated-output](../../glossary.md#generated-output) `skillset.lock` files. Import and adoption reports attach records to render-relevant preservation or skip facts. `skillset status --json` and `skillset explain --json` expose complete records; text output summarizes the review-sensitive subset.

Ordinary provider artifacts do not receive debug sentinels or render-result payloads. Conformance uses the structured records to compare produced outcomes with feature-registry claims.

An applicable adopted standard produces standard-profile results without author selection. Candidate and retired profiles produce no normal output or claims. If a provider reuses the same physical file, the lock and result model preserve the standard owner and provider consumer rather than fabricating `target: agents`.

## Changing the Contract

When adding a producer, status, policy, destination, or diagnostic:

1. Change the schema and validation owner first.
2. Update the collector or operation that has enough context to produce the fact.
3. Preserve the distinction among provider target, standard profile, and concrete destination.
4. Add policy tests for any blocking behavior and build tests for the emitted record.
5. Update registry evidence or support claims when the result reveals a capability change.

```bash
bun run test:focused -- packages/core/src/__tests__/render-result.test.ts packages/core/src/__tests__/render-result-policy.test.ts packages/core/src/__tests__/render-result-build.test.ts
bun run conformance:adapters
bun run docs:check
```

## Diagnostics

- A missing `reason` on a review-sensitive status is a schema violation; fix the producer rather than filling it during presentation.
- A status that disagrees with feature-registry capability is a conformance issue. Inspect the renderer, provider evidence, and selected scope before changing either side.
- A softened policy that adds, removes, or fabricates output is an enforcement bug. Policy may permit an existing projection, not define one.
- A source validation or lint problem without a destination fact belongs in diagnostics, not a synthetic render result.
- A softened selected build with only lock files and no usable output must fail. An omitted target may coexist with usable output elsewhere in the selected build, but its unsupported result must remain visible.

## Evidence and Decisions

- [Render Results](../../adrs/0018-render-results.md) defines the active outcome model; [ADR 0017](../../adrs/0017-lowering-outcomes-and-loss-ledger.md) is superseded historical context.
- [Deterministic Projection and Adapter Conformance](../../adrs/0019-deterministic-projection-and-adapter-conformance.md) defines registry/result comparison.
- [Post-Tools Policy Boundary](../../adrs/0021-post-tools-policy-boundary.md) defines the difference between enforcement and compatibility metadata.
- `packages/core/src/{render-result,render-result-collector,render-result-policy}.ts` owns the schema, build production, and policy; `apps/skillset/src/{import,adopt}.ts` owns import production and adoption aggregation.
- `packages/core/src/__tests__/{render-result,render-result-policy,render-result-build}.test.ts` proves normalization, validation, policy, persistence, and representative status behavior.
- `apps/skillset/src/__tests__/{contract,adopt}.test.ts` proves CLI and adoption report integration.
