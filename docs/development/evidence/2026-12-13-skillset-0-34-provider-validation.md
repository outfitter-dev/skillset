---
description: Records the validator versions, generated plugin checks and remaining upstream differences reviewed for Skillset 0.34.0.
---

# Provider validation for Skillset 0.34.0

On December 13, 2026, we checked the generated Skillset 0.1.1 plugin and catalogs at [f6807e7d](https://github.com/outfitter-dev/skillset/commit/f6807e7da41c240e35bf32da668282e16f6f7b3e) and the disposable shared skill from [the lock compatibility test](https://github.com/outfitter-dev/skillset/blob/e7fcc1e77d52dcf4ccbcd08f564bbfd347a6b2db/scripts/__tests__/v6-lock-compatibility.test.ts). These checks cover authoring and read-only discovery. They do not establish marketplace eligibility, installation, activation or hook execution.

## Hosted validation

[Provider Validation on Linux](https://github.com/outfitter-dev/skillset/actions/runs/49116233484/job/151087024239) passed on [bb006c3a](https://github.com/outfitter-dev/skillset/commit/bb006c3ae1389290cb6ffe228926ee4aee901a39). The [validation registry](../../reference/provider-validation.md) records the exact downloads, checksums, dependencies and limitations. The run checked 22 generated skills, the Claude plugin and marketplace, the Codex marketplace and the Cursor plugin catalog. The two new pins kept their prior successful receipts until the run finished.

| Lane | Release decision | Evidence |
| --- | --- | --- |
| Cursor | Adopt [67f6abcb](https://github.com/cursor/plugins/commit/67f6abcbeaa4b549c30f7fd7074424b3f747dcab). | The [updated validator](https://github.com/cursor/plugins/commit/182f2ce414e83224915c190d2f63239c1608d0a5) checks version agreement across the manifests it finds. Both Cursor schemas and the dependency set stayed the same. The hosted check retains the missing-name case and requires the specific mismatch diagnostic for versions 1.0.0 and 1.0.1. |
| Agent Skills | Adopt [83021e2b](https://github.com/agentskills/agentskills/commit/83021e2be457a9b6679148719c1f6074f0ad975e). | The [upstream diff](https://github.com/agentskills/agentskills/compare/69ef37e9424c0a7ea9dd2293b559e43ec8176379...83021e2be457a9b6679148719c1f6074f0ad975e) left the specification, reference validator and frozen dependency lock unchanged. The adopted standards profile stays at its reviewed revision. |
| Claude | Keep 2.1.269. | [Marketplace parser evidence](../claude-marketplace-evidence.md#static-parser-qualification) binds individual rules to byte ranges in this Linux archive. We verified its integrity and reproduced the member and window hashes. A newer CLI passing the plugin check cannot establish those predicates. |
| Codex | Keep the paired 0.154.0 validator and consumer. | Upstream [removed the bundled plugin creator](https://github.com/openai/codex/commit/9db8162d658100bbf0a5a151996f9c3396ff1791). The [0.177.4 release](https://github.com/openai/codex/releases/tag/rust-v0.177.4) has neither of the two Python files this lane requires. |

## Additional consumer checks

- Claude Code 2.1.346 passed `plugin validate --strict` for the shipped plugin and marketplace. The deliberately unsupported `demo--x` fixture passed ordinary validation with warnings. Strict validation rejected its name even with an author supplied. Claude.ai marketplace sync requires a kebab-case name. The [v6 lock](../../reference/features/plugins.md#provenance) records file ownership and cannot make an unsupported name portable.
- The updated Cursor validator accepted the shipped package with all three manifests at 0.1.1 and the shared fixture with a temporary Cursor catalog and no root standard manifest. Changing only the shipped root manifest to 0.1.2 in a disposable copy reproduced the mismatch diagnostic.
- `skills-ref validate` accepted all four shipped plugin skills and the shared review skill.
- Codex 0.177.4 listed `skillset@skillset` at 0.1.1 using an isolated home and a temporary local marketplace override. The plugin remained uninstalled and disabled.

## Rolling schema differences

The [maintenance checks](../features/feature-registry.md#provider-evidence-refresh) compare against moving sources. Six of ten snapshots differed. We reviewed them separately from the hosted checks and retained the adopted contracts. No reviewed output required a migration.

| Source | Disposition |
| --- | --- |
| Claude keybindings, plugin manifest and settings | The updates change actions, add `userConfig` options and expand settings and hooks. The settings schema still omits several documented events, including `PreSkillShellCommand`. Keep the event-specific evidence. |
| Codex configuration and hooks | The rolling sources describe additional settings and hook shapes. These do not expand the supported fields in this release. |
| Codex hook event inputs | All 24 [released event schemas](https://github.com/openai/codex/tree/50c90d2e9294930c2a5ee77eb106498f1e2a096e/codex-rs/hooks/schema/generated) matched the adopted hashes. The rolling source added optional `workspace_roots` to PreToolUse, PostToolUse, Stop and SubagentStop. That field is absent from 0.177.4. |

A preview of the schema updater also omitted the existing Cursor semver, variables and marketplace metadata exports from `schema-snapshots.ts`. Preserve those contracts when refreshing snapshots. The live comparisons can still report drift for the retained schemas and the two older hosted tools. Use the hosted receipt to determine which versions actually passed.
