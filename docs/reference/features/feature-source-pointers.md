---
description: Feature source pointers define conventional discovery and explicit repository paths for MCP and executable plugin features.
---

# Feature Source Pointers

<!-- skillset:generated:start feature-support -->
| Feature | Feature status | claude | codex | cursor |
| --- | --- | --- | --- | --- |
| `plugin-bin` | `implemented` | `pass_through` | `unsupported` | `unsupported` |
| `plugin-mcp` | `implemented` | `native` | `native` | `native` |
<!-- skillset:generated:end feature-support -->

Support vocabulary: [Feature Reference](README.md#support-vocabulary)

Feature source pointers let a feature own repository files outside its [source root](../../glossary.md#source-root) without a generic component bucket or symlinks. The pointer lives on the feature key that understands the file, so [target](../../glossary.md#target) support and diagnostics remain feature-specific.

The implemented feature-key adapters are `mcp` and `bin`. Other plugin companion surfaces can still use [provider-native](../../glossary.md#provider-native) pass-through paths, but they do not accept `*.source` pointer syntax unless their adapter owns that feature.

## Authoring

Feature keys support boolean and object forms:

```yaml
mcp: true
mcp: false
mcp:
  source: repo:packages/docs-mcp/mcp.json

bin:
  source: repo:tools/docs-cli/bin
```

`true` means require the conventional local file or directory for that feature. `false` disables conventional discovery even when the conventional path exists. Object form configures an explicit source pointer. The `repo:` scheme points inside the content repository and must not traverse outside it.

## Support Table

| Feature key | Claude | Codex | Cursor | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `mcp` | `.mcp.json` + `mcpServers` | `mcp.json` + `mcpServers` | `.cursor-plugin/mcp.json` + `mcpServers` | `implemented` | Conventional `<source-root>/plugins/<plugin>/.mcp.json` is auto-discovered. `mcp.source` can point at a repo-owned JSON file. |
| `bin` | plugin-root `bin/` | `unsupported` | `unsupported` | `target_native` / `implemented` for Claude | Conventional `<source-root>/plugins/<plugin>/bin/` is auto-discovered. `bin.source` can point at a repo-owned directory. Codex and Cursor record the executable component as uncovered without blocking supported output. |
| `apps` | n/a | `.app.json` + `extensions.com.openai.apps` | `planned` / no output | `target_native` / `implemented pass-through`, `planned` pointer adapter | `.app.json` is copied as a native companion path today. `apps.source` is not supported. |
| `hooks` | `hooks/hooks.json` | `hooks/hooks.json` | `.cursor-plugin/hooks.json` | `target_native` / `implemented`, `planned` pointer adapter | Existing canonical path behavior continues. Plugin-root `hooks.json` and `hooks.source` are not supported. |
| generic `components.*` | n/a | n/a | n/a | `unsupported` | Rejected shape because ownership and target semantics become vague. |

## Target Rendering

Feature pointers are resolved by the feature adapter that knows the target schema and output path. A pointer does not bypass validation, provenance, or unsupported-target checks. Conventional discovery is warning-free when it finds expected files, and disabled or unsupported features are visible through missing output, lock provenance, or fail-loud diagnostics.

Pass-through companion source such as Codex `.app.json` and plugin `hooks/hooks.json` is implemented through native path renderers, not through feature-key pointer adapters. Cursor adapts the latter to `.cursor-plugin/hooks.json`. Authors should place those files in their conventional source paths until a future issue explicitly adds `apps.source` or `hooks.source`.

Claude plugin-root `bin/` is a documented target-native component added to the Bash tool `PATH` while the plugin is enabled. It is copied into Claude plugin output and recorded as a `plugin-feature` lock entry, but it does not add a manifest field. Plugin-root `settings.json` is target-native too, but live settings suggestion and mutation remain future-only.

## Diagnostics

- Reject `repo:` pointers that escape the repository root.
- Reject pointers whose feature key is unknown.
- Reject `mcp` sources that are not files and `bin` sources that are not directories.
- Validate known structured files after preprocessing.
- Report conventional discovery in list/explain/lock provenance so auto-enabled files do not feel magical.
- Record provider-only component omissions explicitly in render results and locks. Invalid carried content and unsafe paths still fail.

## Provenance

Locks record the feature key, source pointer when present, target support status, discovered convention or explicit pointer, generated path, source hash, output hash, and target state. `skillset list` and `skillset explain` show whether a generated plugin feature came from convention or an explicit source pointer.

## Evidence

Contract tests cover every accepted form, repository containment, conventional discovery, structured validation, unsupported targets, output collisions, and lock/list/explain provenance.
