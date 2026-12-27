---
description: The runtime-adapter contract defines how maintainers classify, document evidence for, test, and troubleshoot runtime consumption.
---

# Runtime Adapters

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `runtime-adapters` | `planned` | `not_applicable` | `not_applicable` | `not_applicable` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](../../reference/features/README.md#support-vocabulary)

A runtime adapter describes how a concrete agent runtime consumes a Skillset [projection](../../glossary.md#projection). It is deliberately separate from `compile.targets`: [targets](../../glossary.md#target) select provider [renderers](../../glossary.md#render), while runtime records describe consumption, compatibility mechanisms, setup, and observed behavior.

The registry feature remains `planned` because Skillset has no general runtime-adapter source or configuration contract. Individual `runtimeSupport` evidence rows and the `skillset test` harness are implemented seams; neither one graduates the general feature by itself.

## Ownership and Inputs

`packages/core/src/feature-registry.ts` owns `runtimeSupport` records and their vocabulary. `apps/skillset/src/test-runtime-adapter.ts` owns executable ad hoc adapters used by `skillset test`. Provider runtime evidence and [activation](../../glossary.md#activation) inspection facts belong in `@skillset/provider-evidence`; Core derives Skillset readiness and fallback policy from those facts.

A runtime-support row can record:

- runtime id and support status;
- compatibility mechanism and required reason;
- evidence and verification dates;
- caveats and setup requirements;
- diagnostic references.

The status distinguishes native consumption, deliberate shims, weaker degraded behavior, external management, unsupported behavior, and planned work. `shimmed` means a named compatibility mechanism can work but is not enforced by the provider; it must not be relabeled `native` or confused with semantic loss.

## Target, Runtime, and Distribution Boundary

| Concept | Owner | Example |
| --- | --- | --- |
| [Build](../../glossary.md#build) target | `compile.targets` and provider adapter | Claude, Codex, or Cursor output |
| Runtime support | Feature-registry `runtimeSupport` row | Codex CLI consumes Codex output; an agent skills preface is shimmed |
| Runtime test adapter | `skillset test` adapter implementation | Isolated non-interactive prompt and retained artifacts |
| Distribution | Distribution or marketplace workflow | A repository, plugin root, marketplace, or package [destination](../../glossary.md#destination) |
| Activation | Runtime or user-controlled state | Trust, installation, enablement, or discovery |

Adding a runtime must not make `compile.targets` accept another provider. A runtime can consume an existing target projection, a distribution artifact, or an activation harness without changing the compiler's provider set.

## Outputs and Consumers

Registry runtime rows feed capability inspection, readiness reports, Workbench runtime diagnostics, and authored provider/reference explanations. `skillset test` can exercise implemented Claude, Codex, and Cursor adapters against isolated local renderings and retain inspectable artifacts under the logical `.skillset/cache/tests/ad-hoc` path.

The runtime registry currently classifies Claude Code, Codex CLI, Codex App, Cursor, and tracked future runtimes. The registry is the exhaustive owner; this page intentionally does not duplicate its full matrix.

Runtime evidence is not [generated output](../../glossary.md#generated-output). Builds remain compact and [provider-native](../../glossary.md#provider-native), and runtime installation or trust remains [externally managed](../../start/build-versus-activation.md).

## Adding or Changing an Adapter

Use the [shared intake procedure](../adapter-intake.md) and fixture to qualify a new surface and record the evidence for its support decision.

1. Establish current provider/runtime documentation or checked-in inspection evidence.
2. Add or update the `runtimeSupport` row with an honest status, mechanism, caveat, setup, and evidence.
3. Implement an adapter only when a deterministic isolated invocation is known.
4. Add registry-vocabulary tests and adapter tests without requiring ordinary builds to contact the runtime.
5. Update the provider reference when the user-visible readiness boundary changes.

```bash
bun run test:focused -- packages/core/src/__tests__/feature-registry.test.ts packages/core/src/__tests__/runtime-readiness.test.ts apps/skillset/src/__tests__/ad-hoc-test.test.ts
bun run docs:check
```

External adoption conformance remains an opt-in slow lane:

```bash
bun run conformance:external
```

It may acquire pinned fixtures and writes XDG-backed reports under the logical `.skillset/cache/fixtures/` path. It does not belong in default checks.

Each entry in `fixtures/external/repos.yaml` pins an `expect` block: `result: pass`, or `result: fail` with the one `stage` that fails and a `detail` naming the known cause. A `compare` detail starts with its finding count, such as `1 open adoption finding(s) need review: ...`, so a second blocker shows as drift. A run that matches its expectation reports `matched` and does not fail the lane. Any other outcome is drift and exits non-zero, including another failed stage or an unexpected pass. When a fix changes a fixture's outcome, update its expectation in the same change. `update` keeps expectations, so a re-pin shows what moved.

Each round trip sorts the files that differ from the original into four classes. `mode-only` files have the same bytes and a different mode. `formatting` files match once line endings, trailing spaces and the final newline are normalized, or are JSON that parses to the same value. `frontmatter-only` files are Markdown whose body matches after that normalization. Everything else is `content`, which a reviewer still has to explain. The saved evidence reports only the counts. On their own the classes do not pass or fail a fixture. An `expect` block may also pin them under `differences`, as a count for each class, such as `content: 1`. A class it leaves out is pinned at zero. When a pinned run's counts move, the run drifts, so a known-good baseline cannot quietly gain a new `content` difference.

Every fixture whose isolated build succeeds is then adopted a second time from a clean start. The harness compares `skillset.yaml`, `.skillset/` outside its cache, and the isolated build with the first adoption, byte for byte and with file modes. The only normalization is the `updatedAt` time that `.skillset/changes/state.json` records for each scope, because it says when adoption ran rather than what it produced. Any other difference adds a failed `compare` entry headed `repeat adoption not deterministic` that names the changed files.

## Troubleshooting

- A runtime mistakenly accepted by `compile.targets` is a boundary violation; add a runtime record or adapter instead of expanding provider configuration.
- A `shimmed` row without a concrete mechanism and caveat overstates support. Supply both or choose a weaker status.
- An adapter that depends on user-global installation, trust, or mutable runtime state must expose that setup and remain isolated from build.
- A runtime invocation mismatch belongs in the adapter and its retained run artifacts; a provider rendering mismatch belongs in the target renderer.
- A capability claim without current evidence remains planned or unsupported rather than becoming an assumption-backed implemented row.

## Evidence and Decisions

- `packages/core/src/feature-registry.ts` owns runtime-support records and statuses.
- `packages/core/src/{runtime-readiness,activation-policy}.ts` derives readiness and activation guidance.
- `apps/skillset/src/{test-runtime-adapter,ad-hoc-test}.ts` owns isolated runtime execution.
- `packages/core/src/__tests__/{feature-registry,runtime-readiness}.test.ts` and `apps/skillset/src/__tests__/ad-hoc-test.test.ts` prove registry and adapter behavior.
- [Cursor Is a First-Class Provider](../../adrs/0002-cursor-is-a-first-class-provider.md) defines why Cursor remains a target rather than a runtime-only shim.
- [Tests and Evals](../../reference/features/tests-and-evals.md) owns the public harness contract.
