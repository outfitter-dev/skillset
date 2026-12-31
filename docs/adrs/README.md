# Architecture Decision Records

ADRs document the significant design decisions behind Skillset: choices that, if reversed, would change the source contract, target rendering model, compiler promises, or authoring workflow. They capture the context, the decision, the consequences, and the alternatives considered.

## Conventions

- Numbered ADRs live at `docs/adrs/NNNN-slug.md`.
- Draft ADRs live at `docs/adrs/drafts/YYYYMMDD-slug.md`.
- New ADRs should start from [template.md](template.md).
- Owners use `['[galligan](https://github.com/galligan)']` until a decision changes repository ownership metadata.
- Use `bun scripts/adr.ts check` before handoff and `bun scripts/adr.ts map` after ADR lifecycle changes.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0000](0000-source-first-loadouts.md) | Source-First Loadouts | Accepted |
| [0001](0001-root-compile-policy.md) | Root Compile Policy | Accepted |
| [0002](0002-cursor-is-a-first-class-provider.md) | Cursor Is a First-Class Provider | Accepted |
| [0003](0003-lossy-and-unsupported-output-policy.md) | Lossy and Unsupported Output Policy | Accepted |
| [0004](0004-core-library-boundary.md) | Core Library and CLI Boundary | Accepted |
| [0005](0005-feature-reference-and-schema-registry.md) | Feature Reference and Schema Registry | Accepted |
| [0006](0006-agent-source-model.md) | Agent / Subagent Source Model | Accepted |
| [0007](0007-source-manifest-listing-metadata.md) | Source Manifest Listing Metadata | Accepted |
| [0008](0008-unified-source-layout.md) | Unified Source Layout | Superseded |
| [0009](0009-skillset-workspace-layout.md) | Skillset Workspace Layout | Accepted |
| [0010](0010-named-partials.md) | Named Partials | Superseded |
| [0011](0011-source-test-selection-shape.md) | Source Test Selection Shape | Accepted |
| [0012](0012-fixtures-tests-dogfooding-and-evals.md) | Fixtures, Tests, Dogfooding, and Evals | Accepted |
| [0013](0013-changelog-and-versioning.md) | Changelog and Version Bump Workflow | Superseded |
| [0014](0014-source-change-release-provenance.md) | Source Change, Release, and Dependency Provenance | Accepted |
| [0015](0015-reason-only-change-ledger-derived-state.md) | Reason-Only Change Ledger and Derived State | Accepted |
| [0016](0016-change-release-edge-decisions.md) | Change and Release Edge Decisions | Accepted |
| [0017](0017-lowering-outcomes-and-loss-ledger.md) | Lowering Outcomes and Loss Ledger | Superseded |
| [0018](0018-render-results.md) | Render Results | Accepted |
| [0019](0019-deterministic-projection-and-adapter-conformance.md) | Deterministic Projection and Adapter Conformance | Accepted |
| [0020](0020-portable-skill-tools-policy.md) | Portable Skill Tools Policy | Accepted |
| [0021](0021-post-tools-policy-boundary.md) | Post-Tools Policy Boundary | Accepted |
| [0022](0022-workflow-oriented-cli.md) | Workflow-Oriented CLI With A Flat Loop And Explicit Domains | Accepted |
| [0023](0023-versioned-structured-output-for-cli-automation.md) | Versioned Structured Output For CLI Automation | Accepted |
| [0024](0024-one-action-repo-adoption.md) | One-Action Repo Adoption | Accepted |
| [0025](0025-baseline-record-evidence-bridges.md) | Baseline Records Are Evidence Bridges | Accepted |
| [0026](0026-yaml-formatting-and-bun-native-apis.md) | YAML Formatting and Bun Native APIs | Accepted |
| [0027](0027-runtime-activation-readiness-is-observational.md) | Runtime Activation Readiness Is Observational | Accepted |
| [0028](0028-open-standards-are-the-portability-floor.md) | Open Standards Are the Default Portability Floor | Accepted |
| [0029](0029-global-cli-native-distribution.md) | Global CLI and Native Distribution | Accepted |
| [0030](0030-chatgpt-product-bundles-and-standards-only-builds.md) | ChatGPT Product Bundles and Standards-Only Builds | Accepted |
| [0031](0031-agent-instructions-opt-out-owns-shared-agents-md.md) | Agent Instructions Opt-Out Owns Shared AGENTS.md | Superseded |
| [0032](0032-standards-compilation-is-inherent.md) | Standards Compilation Is Inherent | Accepted |
| [0033](0033-workspace-authoring-model.md) | Workspace Authoring Model | Accepted |
| [0034](0034-exact-shared-references.md) | Exact Shared References | Accepted |
| [0035](0035-rule-scope-and-provenanced-instruction-sections.md) | Rule Scope and Provenanced Instruction Sections | Accepted |
| [0036](0036-plugin-skills-belong-to-the-standard-package.md) | Plugin Skills Belong to the Standard Package | Accepted |
| [0037](0037-one-shared-plugin-package-per-plugin.md) | One Shared Plugin Package per Plugin | Accepted |
| [0038](0038-change-ledger-append-order.md) | Change Ledger Append Order Is Authoritative | Accepted |
| [0039](0039-rules-name-authored-guidance-source.md) | Rules Name Authored Guidance Source | Accepted |
| [0040](0040-path-references-resolve-and-rename-together.md) | Source References Resolve And Rename Together | Accepted |
| [0041](0041-portable-skill-eval-source-contract.md) | Portable Skill Eval Source Contract | Accepted |
| [0042](0042-ungraded-cross-provider-eval-runs.md) | Ungraded Cross-Provider Eval Runs | Accepted |
| [0043](0043-global-immutable-operational-reports.md) | Global Immutable Operational Reports | Accepted |
| [0044](0044-machine-scope-lifecycle-commands.md) | Machine-Scope Lifecycle Commands | Accepted |
| [0045](0045-generated-state-merges-as-plain-text.md) | Generated State Merges as Plain Text | Accepted |
| [0046](0046-provider-only-plugin-components-remain-uncovered.md) | Provider-only Plugin Components Remain Uncovered Without Blocking | Accepted |
| [0047](0047-public-registry-ships-data-only.md) | The Public Registry Ships Data Only | Accepted |
| [0048](0048-adoption-is-a-reviewable-migration.md) | Adoption Is a Reviewable Migration | Accepted |
| [0049](0049-claude-per-server-mcp-policy-requires-bound-identity.md) | Claude Per-Server MCP Policy Requires Bound Identity | Accepted |
| [0050](0050-native-root-agents-md-is-authored-rule-source.md) | Native Root AGENTS.md Is Authored Rule Source | Accepted |
| [0051](0051-serve-portable-skill-catalogs-separately-from-compilation.md) | Serve Portable Skill Catalogs Separately From Compilation | Accepted |
