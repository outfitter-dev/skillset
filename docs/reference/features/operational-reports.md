---
description: Operational reports are immutable, globally retained Skillset receipts that can be retrieved by UUID or owned store path.
---

# Operational Reports

Operational reports are durable receipts for completed Skillset operations.
Each report has a globally unique UUIDv4 identity and lives in a private,
create-only bundle under the user's XDG state directory:

```text
$XDG_STATE_HOME/skillset/reports/<report-id>/
  report.json
  report.md
```

The report ID is the durable reference. The physical path is a local
convenience, not part of report identity or the structured receipt. Reports are
user-global state rather than [workspace](../../glossary.md#workspace) cache,
[generated output](../../glossary.md#generated-output), or recovery snapshots.
The [workspace layout](../source/workspace-layout.md#operational-storage-and-lifetimes)
compares those lifetimes and ownership boundaries.

## Inspect a Report

Use the full UUID when possible:

```bash
skillset report show 6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d5
skillset report show 6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d5 --json
```

The command also accepts the completed bundle directory or its exact
`report.json` or `report.md` path. A path must remain inside Skillset's report
store. Prefix IDs, traversal, symlinks, staged bundles, arbitrary filenames,
and report-shaped files elsewhere on disk are rejected.

Human output is regenerated from the validated structured receipt. JSON mode
uses the shared `skillset.cli.result@1` envelope with the receipt at
`data.report` and its local bundle path at `data.resolvedPath`; it never emits a
bare report object. Exact command syntax belongs to the generated
[`report` CLI reference](../cli/report.md).

## Bundle Contract

`report.json` is the authoritative closed `skillset.report@1` envelope. It
records:

- the report UUID, kind, and canonical creation time;
- the exact Skillset version that created it;
- an opaque workspace identity and sanitized repository facts when available;
- the canonical producer command and outcome; and
- one closed, kind-specific payload.

The closed union includes an empty `operation` payload plus bounded `adoption`,
`import`, and `external-fixture` payloads. Each typed payload retains only
relative identities, finite vocabularies, counts, hashes, and logical evidence
descriptors appropriate to that operation. New producers require another
explicit closed kind rather than turning the envelope into an arbitrary data
bag. See the generated
[`report` schema](../schemas/0.1.0/report.schema.json) and schema-valid
[`report` example](../examples/report.json) for the exhaustive shape.

Logical identity fields accept colon-free relative paths plus the explicit
`plugin:.` or `plugin:<relative-path>`, `rules:<relative-path>`,
`plugins:<relative-path>`, `skills:<relative-path>`, and
`skill:<source-id>` forms. Receipts recorded before
[ADR-0039](../../adrs/0039-rules-name-authored-guidance-source.md) may also
carry the legacy `instructions:<relative-path>` form for rule candidates;
readers accept it and Skillset no longer writes it. No other colon-bearing
form is valid, so drive-relative paths and URI-like values cannot be mistaken
for retained logical identities.

`external-fixture` receipts use the envelope workspace as the Skillset checkout
and therefore require its sanitized repository identity, exact commit, and dirty
state. Their payload adds only fixture facts and the Bun version; it does not
duplicate envelope-owned Skillset or checkout facts.

`fixture.manifestSha256` identifies the manifest's raw file bytes.
`fixture.manifestEntrySha256` identifies the selected parsed entry after
default-target expansion: SHA-256 is computed over UTF-8 JSON with fixed
`name`, optional `notes`, `ref`, `repo`, and `targets` key ordering, no trailing
newline, and parsed target order preserved.

The fixture pipeline is one fixed phase map, ordered as `acquire`, `init`,
`import`, `lint`, `build`, `purity`, and `compare`. A phase records only its
status and exit class. Repeated work within a phase, including importing more
than one source unit, is aggregated into that single phase outcome; detailed
per-unit evidence remains in the producer-owned cache. Independently safe
invariant phases, especially purity, may still run after an earlier failure;
only phases that were not attempted use `not-run` or `skipped` with the
`not-run` exit class. `pipelinePassed` is true exactly when all seven phases
passed with a successful exit class. This invariant is enforced by both the
runtime validator and the generated JSON Schema, independently of the outer
command result.

`report.md` is a deterministic human projection of `report.json`. Retrieval
rejects a bundle when the JSON is invalid, the directory and receipt IDs differ,
the Markdown no longer matches, or the bundle contains anything other than the
two expected regular files.

## Retention and Privacy

Completed reports are retained until a future explicit pruning contract is
introduced. There is currently no mutable index, `latest` pointer, deletion,
expiry, or garbage-collection command. Immutable means create-only identity and
tamper-detecting retrieval; it is not a claim of cryptographic immutability.

Report producers must pass allowlisted structured facts. The report layer does
not retain raw argv, environment, subprocess streams, provider output, prompts,
arbitrary observed files, or absolute home and workspace paths. It redacts
recognized credential-shaped values and caller-provided sensitive sentinels,
then scans both completed files before publishing the bundle. On POSIX systems,
the store and bundle directories are `0700` and the two files are `0600`.

## Current Producer Boundary

Current adoption, direct import, and external-fixture producers write typed global receipts that `skillset report show` reads. A receipt can record a successful, partial, or failed operation; successful retrieval does not mean the recorded operation passed. There is no generic public command for constructing arbitrary reports.

| Evidence | Current producer and storage | Current reader |
| --- | --- | --- |
| Adoption receipt (`adoption`) | Applying `skillset init --adopt ... --yes`; immutable global report bundle | `skillset report show <id-or-path>` |
| Direct import receipt (`import`) | `skillset import`; immutable global report bundle, including reported partial import failures | `skillset report show <id-or-path>` |
| External-fixture receipt (`external-fixture`) | External fixture runner; immutable global report bundle with bounded phase results and evidence descriptors | `skillset report show <id-or-path>` |
| Detailed external-fixture evidence | Logical `.skillset/cache/fixtures/...` in the repo's XDG cache bucket | Fixture workflow and retained files; separate from the global receipt |
| Deterministic and ad hoc test runs | Logical `.skillset/cache/tests/` in the repo's XDG cache bucket | `skillset test status`, `test tail`, and `test list` |
| Ungraded eval runs | Logical `.skillset/cache/evals/` in the repo's XDG cache bucket | `skillset eval status` and `eval tail` |
| CI readiness Markdown | Caller-selected `skillset check --ci --report <path>` | The caller or CI artifact surface |

Adoption previews and usage failures do not publish operation receipts. Applying adoption and direct import return a receipt reference separately from their workspace write set; the bundle belongs to global state. External receipts summarize the phases actually reached, including acquisition failures, while detailed logs and comparisons retain their own cache lifecycle. A completed bundle is durable evidence of the recorded outcome, not cutover approval or provider-runtime verification.

`skillset report show` does not infer a legacy report kind, wrap an old file on demand, or read arbitrary filesystem content. Earlier adoption/import/fixture cache reports remain legacy evidence; only completed bundles with the validated `skillset.report@1` envelope are global receipts. Typed receipts do not add unimplemented migration or bridge commands, and new producers still need an explicit projection into a supported closed report kind.

Adoption retains every decision about which sources to keep in both JSON and Markdown. A survey with more than 200 skill decisions or more than 200 plugin decisions stops before copying a destination or writing workspace files. The limits apply separately. Existing receipts with longer lists remain readable.

For a skill-decision overage, rerun with fewer skill candidate ids through `--adopt <id>`. That option selects import candidates; it does not exclude managed plugins from the repository survey. Managed-plugin decisions cover every package whose current output ownership points back to authored `.skillset/plugins/` source, even when `--adopt` selects only skills. If that list exceeds 200, create an isolated copy containing at most 200 managed plugin packages, run adoption there, review its authored-source changes, and merge those changes back in batches. Repeat with additional isolated copies rather than deleting source, editing ownership locks, or accepting a truncated report.

## Failure Behavior

Report retrieval uses the shared [CLI exit classes](../cli/README.md#exit-classes).
`1` and `2` follow that vocabulary. `3` and `4` are explicit command-specific
codes; the shared classifier never infers them.

| Condition | Exit | Diagnostic |
| --- | ---: | --- |
| Full UUID is not found | `1` | `report.not_found` |
| Reference is invalid, outside the store, or unsafe | `2` | `report.invalid_reference` |
| Owned bundle is malformed or has been edited | `2` | `report.invalid_bundle` |
| Owned bundle cannot be read | `3` | `report.read_failed` |
| Internal invariant or serialization failure | `4` | Unexpected-failure handling |

Human and JSON modes use the same exit class for the same result. Controlled
JSON failures preserve one finite result envelope and keep stdout machine-pure.

The design and security rationale live in
[Global Immutable Operational Reports ADR](../../adrs/0043-global-immutable-operational-reports.md).

### Import capability candidates

Import and adoption receipts retain `capabilityAssessments` separately from observed `normalizations`. These value-free records identify the retained source location, declared source provider when known, candidate target, matching capability/feature, authority hash, judgment scope, evidence and rejection reason. The comparison covers registered candidate targets; it does not say which targets were selected or which outputs were emitted.

Hook source attribution comes from an explicit import origin or a sole native manifest; fallback comparison targets and mixed manifests do not establish source provenance. Native frontmatter findings and hook-runtime findings also retain these crosswalk facts in their durable evidence. Unknown attribution, an unmapped capability, an absent judgment, stale authority and a scope mismatch are distinct. A canonical invocation judgment cannot authorize an imported provider override, and a declaration pass-through judgment cannot verify an arbitrary hook command. Current imported constructs have no eligible source-to-destination judgment in this integration and retain unknown fidelity. Adding a qualified positive mapping requires a reviewed semantic scope and contract change; structural recognition or a current authority hash alone cannot promote it. Observed metadata or MCP conversion facts remain separate from destination/runtime fidelity.

Immutable receipts allowlist recognized native frontmatter field spellings in these candidate locations and redact unknown field pointers. Local import reports and workspace review findings retain exact locators for resolution. Source-controlled report strings render as passive code, including hostile markup and line breaks.
