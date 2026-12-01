<!-- Generated capability comparison; do not edit directly. -->

# Provider Capability Comparison Snapshot

Generated from the same crosswalk as `skillset lookup capability`. Read the matching concept and target rows, plus their destination formats when needed. Exact aliases can match more than one concept.

Authority pins identify bundled evidence, not its freshness against the live provider. Destination support and fidelity do not establish installation, activation, enforcement, or runtime effectiveness.

## adaptive-hooks

Reusable hook behavior. Family: hooks. Exact aliases: `hooks`, `hook.json`.

### claude: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: [claude-hooks](#claude-hooks). Support: `transformed`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:6694b8980441eeaa16ed2ee24d54779d90f99a5aa83e88a32a65615e4d1490d1`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: none recorded. Support: `degraded`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:ecc288fa4666d936db9a7c0cace6bd17f0fdc5253456b2246d334f7a737eab97`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.
- Limitation: Codex supports plugin-level command hooks, but has no faithful skill-local or project-agent hook destination and narrower event/matcher support.

### cursor: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: [cursor-hooks](#cursor-hooks). Support: `degraded`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:969dd30899045e59694ab7f51dd35b993d9743d311fc969d26462d42c4f6975e`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.
- Limitation: Cursor supports plugin-level command hooks, but has no faithful skill-local or project-agent hook destination and uses provider-native lower-camel event names.

## agent-instructions-standard

Agent Instructions portable baseline. Family: standards. Exact aliases: `agent-instructions`, `AGENTS.md`.

### claude: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: none recorded.
- Destination: none recorded. Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:60010cc879097e7ce0e0280c1eea87d887e4a26c30724f8ef258616bb0d546dd`. Standards: `agent-instructions`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: none recorded.
- Destination: [codex-agents-md](#codex-agents-md). Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:e07fe27a66cc3a081751d7c4d83a80314de380eb9e30ebcb113cff8b0b8f2877`. Standards: `agent-instructions`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: none recorded.
- Destination: [cursor-rules](#cursor-rules). Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:a88b2fb22c6ff554ee2a089f117a5e5842c8e62269593112b75f811d6ee93c36`. Standards: `agent-instructions`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## agent-plugins-standard

Agent Plugins portable baseline. Family: standards. Exact aliases: `agent-plugins`, `agent-plugins-1.0`.

### claude: plugin-assets

- Skillset source: plugin `assets/`. Contracts: none recorded.
- Destination: none recorded. Support: `not_applicable`.
- Realization: 2026-09-21: The Claude plugin snapshot has no assets component; package-root assets are portable presentation, not Claude pass-through.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:08692859631a1ba1d1931cfbed1fbe65c4d2d5e58598b355fa4ae30e0cbef915`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-assets

- Skillset source: plugin `assets/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin asset companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:07db323c244bd3515597202add48c0e7133cd6fc43f347754ced34076b9e7b0c`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-assets

- Skillset source: plugin `assets/`. Contracts: none recorded.
- Destination: none recorded. Support: `planned`.
- Realization: Copies plugin asset companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:e4494e6ad279ea9dbdb2687be250700d7d6605cf9894c95702173ad1eb5b7a72`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.
- Limitation: cursor provider support is not registered for this feature yet.

### claude: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: none recorded.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:5f819284edb6341d252ce12c14ff90aded20065187f5c1a07001884e012a52e6`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: none recorded.
- Destination: none recorded. Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:a5fdf66e084fe2fc9d0e38a520a0925e24bb2b6e2c0f37b2666f452f443c7a89`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: none recorded.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2b0308a27a242f8ca803d1d045cf0ef9e2124c9acfd434b6e18b2871bbbc2618`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:6be9c0518b098c6bfc001f42da3f34246aa0989e8e6be9c0f2487213e9c19350`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Destination: none recorded. Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:5ee8bd4d441acbe95d077c4a24ea38794312ac953c42ff601aea1a8a1d656d76`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:0add073cc514199d41b1b0cb216bf7c4e3fee4634e5132c4bc0a43cc995e55e9`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:6a91a445b87464f9a59393c29bb0addd2adb72b288cf5494ff895ec8245270d9`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:7e4349efb82b6ee5924706b3642fe75c3aaa70f9108e1308f9b7cac72c19bd19`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:88bc46cc77fe9ce59423fd5143abd442449af9d1812f450634df74673bd1785c`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2747884505521f8cc76cb4443c139e1ef68b45aa831ebb3c0a147620f1299462`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:686807d90fe40a608af6c433551410d8a0917da46343df8ec0b42a6a818b3b07`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:83fca2bbfdc953f34cf406a4075235975435a7659441519cfffbf859a6cffd7a`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [claude-skill](#claude-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:e342b47d830e5682c3b7ceea3e8fa2e2e154f00a3d9b246d6b432bd727096265`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [codex-skill](#codex-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:356f7d3efb9eceaeed7ae2d443ee5e05d9dc4476431051c8bf5f85436ac8acfb`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [cursor-skill](#cursor-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:eee39f849747d30d3800c58b812b957b38721b2604f98aa0c16825afeac6eb1d`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-src

- Skillset source: plugin `src/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin source companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:47281d3031a3fc14bd986d6b9d0cca5400794752934ef9d8d8dc0266e2539e70`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-src

- Skillset source: plugin `src/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin source companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:315677ff66b8f65e89bb72194663378580eed930e1c688c6e41fb2f125033217`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-src

- Skillset source: plugin `src/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin source companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:d9f76307183676a17db83a1d8f4b2c3c389eba33da3c2ed5402e55c4653c6da9`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## agent-skills-standard

Agent Skills portable baseline. Family: standards. Exact aliases: `agent-skills`, `SKILL.md`.

### claude: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [claude-skill](#claude-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:1d416a18441fc1255608974f38c65c2b9a60ab096c98acc94017b47f42eafbdf`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [codex-skill](#codex-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:871bf46e45b4293eb8196695d6800ba0d1417e4b0d14c5887d5ecbdf56454984`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: none recorded.
- Destination: [cursor-skill](#cursor-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:45681072c603b4e9ef5f0185dda3fb8bcc504b2ed9e16a4b82dfa7e1ead02b79`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## claude-manifest-identity

Direct Claude manifest identity round trip. Family: plugins. Exact aliases: none recorded.

### claude: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **exact**. Scope: Selected direct Claude manifest name and description strings retain their identity and descriptive metadata meaning through canonical configuration and the actual same-provider manifest, only when all three values are equal and no overriding route participates.
- Authority: `sha256:63a0a441c851d09e6e8f72e40aafd2dc55605ef00d4bbbf848fd3b516febf87a`. Standards: none recorded.
- Limitation: Excludes name remaps, defaults, whitespace changes, listing or native overrides, absent or unselected output, all other fields and providers, and runtime activation or behavior.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: none recorded. Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:25b4c5cf11c020d840f89319b33c28c048c604ed3e7277bfc7c1bea9554970ec`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:7a6178287c4eb9872e7ca4f541809061c07bd0f07509ade3ad7c0a617ea330fe`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## native-hooks

Provider-native hook declarations. Family: hooks. Exact aliases: `hooks/hooks.json`.

### claude: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Destination: [claude-hooks](#claude-hooks). Support: `pass_through`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **provider-only**. Scope: Claude-native plugin hook declarations without explicit marked resource arguments retain Claude event and handler semantics through validated pass-through.
- Authority: `sha256:69cdb29880ac838f610030b9a714229efeb9fa034c35cd909426e1a0f5ac65fd`. Standards: none recorded.
- Limitation: The declaration is provider-native; identically spelled events on other providers do not establish equivalence. Use adaptive hooks for explicitly supported adaptation. Explicit marked command arguments use the separately validated resource-lifting path and are outside this pass-through judgment.

### codex: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:89559f3e2cdef078bda68ae98badca16a299afbd65e9075de0e3933355bc9df5`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Destination: [cursor-hooks](#cursor-hooks). Support: `pass_through`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:b73a3a31afffb0678cad622edc3658d07e537a174d57a88a5645e842b43f8490`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-agents

Plugin-packaged agents. Family: plugins. Exact aliases: `agents/`.

### claude: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [claude-subagent](#claude-subagent). Support: `pass_through`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:d2a2ff084c9f756a3c0d1777e9eafe588257eb53c72dcf2efdd17648c739ccbb`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [codex-plugin](#codex-plugin). Support: `unsupported`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unavailable**. Scope: The pinned Codex plugin contract has no plugin agents component; Skillset cannot faithfully emit plugin-packaged agents there.
- Authority: `sha256:34353dcacac3fe5528d4581dfedd95eabbff76adc9f0b571b6ff3785ec42da93`. Standards: none recorded.
- Limitation: This is a plugin-packaging limitation. It does not mean Codex project agents are unavailable.
- Limitation: Codex plugin documentation does not include a plugin agents component.

### cursor: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [cursor-agent](#cursor-agent). Support: `pass_through`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:7667e86da7369fc8d79a0ec9cc37d5807f6de304b169433d5b2fab9963fd657f`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-manifests

Plugin identity and components. Family: plugins. Exact aliases: `plugins`, `plugin.json`.

### claude: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:85f6bdcf6fc21c39902359905249dfc4bc55b4ad33e38cb38e0f9e13df367e72`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: none recorded. Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:d38bf766898ed2cfd212d4ec6170b0d7d92b8192a8efb8975c4fcb3cb82e57db`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:9e026c54098d26162d6953da41e965aa35bb72cb28a013c683dca18e2d4687af`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-mcp

Plugin MCP servers. Family: mcp. Exact aliases: `mcp`, `mcpServers`, `.mcp.json`, `http_headers`.

### claude: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2099b324be1735fc73d6c5c63fb835f085e10d1c77a585d79c36ff5f0d262aab`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Destination: none recorded. Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:0d673b87d92220a0d80203b47a843f0153183cc0b468445c3e177c88c0e00328`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:4c3d12f78def0a8e3e15bb569c93e78a784dd3d97d542dc5f83e47bf9f38886a`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## project-agents

Project agent instructions. Family: agents. Exact aliases: `subagents`, `developer_instructions`.

### claude: project-agents

- Skillset source: `.skillset/subagents/*.md`. Contracts: `agent-frontmatter`.
- Destination: [claude-subagent](#claude-subagent). Support: `native`.
- Realization: Renders portable project agents to Claude Markdown agents and Codex TOML agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:300e60c784fb5da2863bd35f0956ff091997f8f88ca8fb53289430f50a52ec9c`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: project-agents

- Skillset source: `.skillset/subagents/*.md`. Contracts: `agent-frontmatter`.
- Destination: [codex-subagent](#codex-subagent). Support: `transformed`.
- Realization: Renders portable project agents to Claude Markdown agents and Codex TOML agents.
- Fidelity: **partial**. Scope: Project-agent name, description and instructions receive native TOML fields; shared skill-loading intent is only an instruction preface.
- Authority: `sha256:a478ef5538751a0ec47e226d2a0939cd3ce9487f639ae991cc741c9eb8245c3a`. Standards: none recorded.
- Limitation: The skills preface is advisory, not target-enforced skill metadata. Provider-only fields require explicit provider configuration.

### cursor: project-agents

- Skillset source: `.skillset/subagents/*.md`. Contracts: `agent-frontmatter`.
- Destination: [cursor-agent](#cursor-agent). Support: `native`.
- Realization: Renders portable project agents to Claude Markdown agents and Codex TOML agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:65c28d273cff7ff0bfb450eecb8c69090aa035a10165b2af095276bda6c6d669`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## project-rules

Scoped project instructions. Family: rules. Exact aliases: `rules`, `AGENTS.md`, `CLAUDE.md`, `alwaysApply`.

### claude: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: `rule-frontmatter`.
- Destination: none recorded. Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:581300977a31def73d29ab172116d9c4c1f086fac5fe5aa9cf84bae033995bfe`. Standards: `agent-instructions`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: `rule-frontmatter`.
- Destination: [codex-agents-md](#codex-agents-md). Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **synthesized**. Scope: Generated rules with literal directory scope and no paths narrowing are combined in deterministic source-path order into the directory AGENTS.md.
- Authority: `sha256:f643a3bf141790235688eb6e822345589925b15aca39bded4111b8453aec6c28`. Standards: `agent-instructions`.
- Limitation: This judgment excludes paths narrowing, which is degraded, and wildcard scopes, whose tree expansion and provider glob differences have separate render results. It describes generated files only. Native context limits and AGENTS.override.md shadowing still apply.

### cursor: project-instructions

- Skillset source: `.skillset/rules/**/*.md`. Contracts: `rule-frontmatter`.
- Destination: [cursor-rules](#cursor-rules). Support: `transformed`.
- Realization: Renders project instructions to Claude rules and directory-local Codex AGENTS.md files.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:983bb788feae1de3c1b8392a93b4c700517ac08d08edd5e10c795cbec51ef6f0`. Standards: `agent-instructions`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## skill-invocation

Implicit skill invocation. Family: skills. Exact aliases: `implicit_invocation`, `disable-model-invocation`, `allow_implicit_invocation`.

### claude: skill-invocation-policy

- Skillset source: `skill implicit_invocation frontmatter`. Contracts: `skill-frontmatter`.
- Destination: [claude-skill](#claude-skill). Support: `transformed`.
- Realization: Lowers canonical skill invocation eligibility into provider-native policy.
- Fidelity: **equivalent**. Scope: The resolved implicit_invocation boolean is inverted into disable-model-invocation; false eligibility becomes true disablement and vice versa.
- Authority: `sha256:02549d43004492e4a241c2c35413b3a129c790ce05513c3ec4eda00f8381653a`. Standards: none recorded.
- Limitation: Scope is invocation eligibility only; this does not disable explicit user invocation or prove runtime enforcement. Explicit provider overrides are outside this judgment.

### codex: skill-invocation-policy

- Skillset source: `skill implicit_invocation frontmatter`. Contracts: `skill-frontmatter`.
- Destination: [codex-skill](#codex-skill). Support: `transformed`.
- Realization: Lowers canonical skill invocation eligibility into provider-native policy.
- Fidelity: **exact**. Scope: The resolved implicit_invocation boolean is represented directly as policy.allow_implicit_invocation in agents/openai.yaml.
- Authority: `sha256:14cf3aa7ae27a5f8feae3c23229b4067176b02410172f2afbf6e50452fc216f7`. Standards: none recorded.
- Limitation: Scope is invocation eligibility only, not model compliance or user invocation. Explicit provider overrides are outside this judgment.

### cursor: skill-invocation-policy

- Skillset source: `skill implicit_invocation frontmatter`. Contracts: `skill-frontmatter`.
- Destination: [cursor-skill](#cursor-skill). Support: `transformed`.
- Realization: Lowers canonical skill invocation eligibility into provider-native policy.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:d9c00194aa2a1d8c6df9f28e1ab68c038ec4caf29645679f7bb2810f96284593`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## skills

Reusable skill content. Family: skills. Exact aliases: `skill`, `SKILL.md`.

### claude: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [claude-skill](#claude-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:418adb17ebf977eda0ab2e860add3d8c394cd73e0e6b1c5b205b722564ce1817`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [codex-skill](#codex-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:c2a1193def02afd5a60abceac75fe4fe97d6d91d21c80daba45c2f40a2241d30`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-skills

- Skillset source: `.skillset/plugins/<plugin>/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [cursor-skill](#cursor-skill). Support: `native`.
- Realization: Preserves plugin-scoped skills inside each target plugin boundary.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:996780d480afd0023f44a5f4bb0074d0c00c54abd2b26530cdbc589eba67a00e`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [claude-skill](#claude-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:89b8338dbd4224052af10c741b1545b67562ecaac2b4850fb26fcde8c24ac641`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [codex-skill](#codex-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:f59a9947918736a432c4f560ff22821a9d87091d6b5106389f5a6e24deac7939`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: standalone-skills

- Skillset source: `.skillset/skills/<skill>/SKILL.md`. Contracts: `skill-frontmatter`.
- Destination: [cursor-skill](#cursor-skill). Support: `native`.
- Realization: Projects standalone repo skills into configured target skill roots.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:d4d2551b2304a3f1c4a25efc5a609f0b7cd3a9f8e78267015ef8fcd96104061a`. Standards: `agent-skills`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## tools-policy

Skill-local tool policy. Family: mcp. Exact aliases: `allowed-tools`, `disallowed-tools`, `.skillset.tools.yaml`.

### claude: tools-policy

- Skillset source: `skill tools frontmatter`. Contracts: `skill-frontmatter`.
- Destination: none recorded. Support: `transformed`.
- Realization: Portable keys lower to allowed-tools / disallowed-tools preapproval and denial rules; native overlay strings pass through verbatim.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:f89917dd79c7a1c8127c325ef5b583ae6cefb7b20143c251bb4028cc9d0069a9`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: tools-policy

- Skillset source: `skill tools frontmatter`. Contracts: `skill-frontmatter`.
- Destination: none recorded. Support: `metadata_only`.
- Realization: Recorded as .skillset.tools.yaml metadata; no proven skill-local enforcement surface.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:9540da91cce3397ea952839b65845667c8961913cb714c9c534e6e2d058f786c`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: tools-policy

- Skillset source: `skill tools frontmatter`. Contracts: `skill-frontmatter`.
- Destination: none recorded. Support: `metadata_only`.
- Realization: Recorded as .skillset.tools.yaml metadata; no proven skill-local enforcement surface.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:5c8c61baa7714b739b418e3cdc7f7c30657f1eed5b03258b06ddc6f7230f040e`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## Provider Destination Formats

### claude-hooks

Claude Hook Destination Format

```json
{
  "filePattern": "hooks/hooks.json",
  "handlerFields": [
    "type",
    "command",
    "prompt",
    "agent",
    "timeout",
    "async",
    "args"
  ],
  "rootFields": [
    "description",
    "hooks"
  ],
  "shape": "event-map",
  "supportedHandlerTypes": [
    "agent",
    "command",
    "http",
    "mcp_tool",
    "prompt"
  ]
}
```

- Source: <https://code.claude.com/docs/en/hooks>

### claude-plugin

Claude Plugin Destination Format

```json
{
  "components": [
    {
      "defaultPath": "skills/",
      "kind": "skills",
      "manifestField": "skills",
      "status": "native"
    },
    {
      "defaultPath": "commands/",
      "kind": "commands",
      "manifestField": "commands",
      "status": "native"
    },
    {
      "defaultPath": "agents/",
      "kind": "agents",
      "manifestField": "agents",
      "status": "native"
    },
    {
      "defaultPath": "hooks/hooks.json",
      "kind": "hooks",
      "manifestField": "hooks",
      "status": "native"
    },
    {
      "defaultPath": ".mcp.json",
      "kind": "mcp",
      "manifestField": "mcpServers",
      "status": "native"
    },
    {
      "defaultPath": ".lsp.json",
      "kind": "lsp",
      "manifestField": "lspServers",
      "status": "native"
    },
    {
      "defaultPath": "monitors/monitors.json",
      "kind": "monitors",
      "manifestField": "experimental.monitors",
      "status": "native"
    },
    {
      "defaultPath": "output-styles/",
      "kind": "output-styles",
      "manifestField": "outputStyles",
      "status": "native"
    },
    {
      "defaultPath": "themes/",
      "kind": "themes",
      "manifestField": "experimental.themes",
      "status": "native"
    },
    {
      "defaultPath": "bin/",
      "kind": "bin",
      "manifestField": null,
      "status": "native"
    },
    {
      "defaultPath": "settings.json",
      "kind": "settings",
      "manifestField": null,
      "status": "native"
    }
  ],
  "manifest": {
    "path": ".claude-plugin/plugin.json",
    "requiredFields": [
      "name",
      "description"
    ],
    "optionalFields": [
      "version",
      "author",
      "displayName",
      "homepage",
      "repository",
      "license"
    ],
    "unknownFields": "warn"
  },
  "pathRules": {
    "componentDirectoriesAtPluginRoot": true,
    "metadataDirectory": ".claude-plugin/"
  }
}
```

- Source: <https://code.claude.com/docs/en/plugins>
- Source: <https://code.claude.com/docs/en/plugins-reference#metadata-fields>
- Source: <https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.142.tgz>
- Source: <https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.143.tgz>

### claude-skill

Claude Skill Destination Format

```json
{
  "directoryPattern": ".claude/skills/<skill-name>/",
  "frontmatter": {
    "optionalFields": [
      "allowed-tools",
      "arguments",
      "context",
      "description",
      "disable-model-invocation",
      "name",
      "user-invocable"
    ],
    "recommendedFields": [
      "description"
    ]
  },
  "requiredFiles": [
    "SKILL.md"
  ],
  "serialization": "markdown-with-yaml-frontmatter",
  "supportingDirectories": [
    "examples/",
    "references/",
    "scripts/"
  ]
}
```

- Source: <https://code.claude.com/docs/en/skills>

### claude-subagent

Claude Subagent Destination Format

```json
{
  "filePattern": ".claude/agents/*.md",
  "frontmatter": {
    "optionalFields": [
      "background",
      "color",
      "disallowedTools",
      "effort",
      "hooks",
      "initialPrompt",
      "isolation",
      "maxTurns",
      "mcpServers",
      "memory",
      "model",
      "permissionMode",
      "tools"
    ],
    "requiredFields": [
      "name",
      "description"
    ]
  },
  "serialization": "markdown-with-yaml-frontmatter"
}
```

- Source: <https://code.claude.com/docs/en/sub-agents>

### codex-agents-md

Codex Project Instructions Destination Format

```json
{
  "discoveryOrder": [
    "AGENTS.override.md",
    "AGENTS.md",
    "project_doc_fallback_filenames"
  ],
  "filePattern": "AGENTS.md",
  "mergeOrder": "root-to-current-working-directory",
  "projectDocMaxBytesDefault": 32768,
  "serialization": "markdown"
}
```

- Source: <https://developers.openai.com/codex/guides/agents-md>

### codex-plugin

Codex Plugin Destination Format

```json
{
  "components": [
    {
      "defaultPath": "skills/",
      "kind": "skills",
      "manifestField": "skills",
      "status": "native"
    },
    {
      "defaultPath": ".app.json",
      "kind": "apps",
      "manifestField": "apps",
      "status": "native"
    },
    {
      "defaultPath": ".mcp.json",
      "kind": "mcp",
      "manifestField": "mcpServers",
      "status": "native"
    },
    {
      "defaultPath": "hooks/hooks.json",
      "kind": "hooks",
      "manifestField": "hooks",
      "status": "native"
    },
    {
      "defaultPath": "assets/",
      "kind": "assets",
      "manifestField": null,
      "status": "native"
    },
    {
      "defaultPath": "agents/",
      "kind": "agents",
      "manifestField": null,
      "status": "unsupported"
    },
    {
      "defaultPath": "bin/",
      "kind": "bin",
      "manifestField": null,
      "status": "unsupported"
    }
  ],
  "manifest": {
    "interfaceFields": [
      "brandColor",
      "capabilities",
      "category",
      "composerIcon",
      "defaultPrompt",
      "developerName",
      "displayName",
      "logo",
      "logoDark",
      "longDescription",
      "privacyPolicyURL",
      "privacyPolicyUrl",
      "screenshots",
      "shortDescription",
      "termsOfServiceURL",
      "termsOfServiceUrl",
      "websiteURL",
      "websiteUrl"
    ],
    "authorFields": [
      "name",
      "email",
      "url"
    ],
    "path": ".codex-plugin/plugin.json",
    "requiredFields": [
      "name"
    ],
    "optionalFields": [
      "apps",
      "author",
      "description",
      "homepage",
      "hooks",
      "interface",
      "keywords",
      "license",
      "mcpServers",
      "repository",
      "skills",
      "version"
    ]
  },
  "pathRules": {
    "componentDirectoriesAtPluginRoot": true,
    "manifestPathsStartWith": "./",
    "metadataDirectory": ".codex-plugin/"
  }
}
```

- Source: <https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/core-plugins/src/manifest.rs>
- Source: <https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/core-plugins/src/loader.rs>
- Source: <https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/core-plugins/src/loader_tests.rs>
- Source: <https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/skills/src/assets/samples/plugin-creator/scripts/validate_plugin.py>
- Source: <https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/skills/src/assets/samples/plugin-creator/references/plugin-json-spec.md>

### codex-skill

Codex Skill Destination Format

```json
{
  "directoryPattern": ".agents/skills/<skill-name>/",
  "frontmatter": {
    "requiredFields": [
      "name",
      "description"
    ]
  },
  "requiredFiles": [
    "SKILL.md"
  ],
  "serialization": "markdown-with-yaml-frontmatter",
  "supportingDirectories": [
    "agents/",
    "assets/",
    "references/",
    "scripts/"
  ]
}
```

- Source: <https://developers.openai.com/codex/skills>

### codex-subagent

Codex Custom Agent Destination Format

```json
{
  "filePattern": ".codex/agents/*.toml",
  "requiredFields": [
    "name",
    "description",
    "developer_instructions"
  ],
  "optionalFields": [
    "mcp_servers",
    "model",
    "model_reasoning_effort",
    "nickname_candidates",
    "sandbox_mode",
    "skills.config"
  ],
  "serialization": "toml"
}
```

- Source: <https://developers.openai.com/codex/subagents>

### cursor-agent

Cursor Agent Destination Format

```json
{
  "filePattern": ".cursor/agents/*.md",
  "frontmatter": {
    "optionalFields": [
      "is_background",
      "model",
      "readonly",
      "skills"
    ],
    "requiredFields": [
      "name",
      "description"
    ]
  },
  "serialization": "markdown-with-yaml-frontmatter"
}
```

- Source: <https://cursor.com/docs/subagents>
- Source: <https://cursor.com/docs/reference/plugins>
- Source: <https://github.com/cursor/plugins>

### cursor-hooks

Cursor Hook Destination Format

```json
{
  "canonicalEventNames": "skillset-pascal-case",
  "nativeEventNames": "cursor-lower-camel",
  "filePattern": "hooks/hooks.json",
  "handlerFields": [
    "type",
    "command",
    "prompt",
    "timeout",
    "loop_limit",
    "failClosed",
    "matcher",
    "model"
  ],
  "rootFields": [
    "version",
    "hooks"
  ],
  "shape": "versioned-flat-event-map",
  "supportedHandlerTypes": [
    "command",
    "prompt"
  ]
}
```

- Source: <https://cursor.com/docs/hooks>
- Source: <https://cursor.com/docs/reference/third-party-hooks>
- Source: <https://github.com/cursor/plugins/blob/e87eaecc7bd3a06160035b5bc1a76d8cd695273a/ralph-loop/hooks/hooks.json>

### cursor-plugin

Cursor Plugin Destination Format

```json
{
  "components": [
    {
      "defaultPath": "skills/",
      "kind": "skills",
      "manifestField": "skills",
      "status": "native"
    },
    {
      "defaultPath": "rules/",
      "kind": "rules",
      "manifestField": "rules",
      "status": "native"
    },
    {
      "defaultPath": "agents/",
      "kind": "agents",
      "manifestField": "agents",
      "status": "native"
    },
    {
      "defaultPath": "commands/",
      "kind": "commands",
      "manifestField": "commands",
      "status": "native"
    },
    {
      "defaultPath": "hooks/hooks.json",
      "kind": "hooks",
      "manifestField": "hooks",
      "status": "native"
    },
    {
      "defaultPath": "mcp.json",
      "kind": "mcp",
      "manifestField": "mcpServers",
      "status": "native"
    },
    {
      "defaultPath": "assets/",
      "kind": "assets",
      "manifestField": null,
      "status": "native"
    },
    {
      "defaultPath": "scripts/",
      "kind": "scripts",
      "manifestField": null,
      "status": "native"
    },
    {
      "defaultPath": "bin/",
      "kind": "bin",
      "manifestField": null,
      "status": "unsupported"
    }
  ],
  "manifest": {
    "authorFields": [
      "name",
      "email"
    ],
    "path": ".cursor-plugin/plugin.json",
    "requiredFields": [
      "name"
    ],
    "optionalFields": [
      "agents",
      "author",
      "category",
      "commands",
      "description",
      "displayName",
      "hooks",
      "homepage",
      "keywords",
      "license",
      "logo",
      "mcpServers",
      "minClientVersions",
      "publisher",
      "repository",
      "rules",
      "skills",
      "tags",
      "variables",
      "version"
    ]
  },
  "pathRules": {
    "componentDirectoriesAtPluginRoot": true,
    "metadataDirectory": ".cursor-plugin/"
  }
}
```

- Source: <https://github.com/cursor/plugins/blob/2a8044425c7bddf429c3bdedf3ab61e791d34d65/schemas/plugin.schema.json>

### cursor-rules

Cursor Rules Destination Format

```json
{
  "filePattern": ".cursor/rules/*.mdc",
  "frontmatter": {
    "optionalFields": [
      "alwaysApply",
      "globs"
    ],
    "requiredFields": [
      "description"
    ]
  },
  "serialization": "markdown-with-yaml-frontmatter"
}
```

- Source: <https://cursor.com/docs/rules>

### cursor-skill

Cursor Skill Destination Format

```json
{
  "directoryPattern": ".cursor/skills/<skill-name>/",
  "frontmatter": {
    "optionalFields": [
      "disable-model-invocation"
    ],
    "requiredFields": [
      "name",
      "description"
    ]
  },
  "requiredFiles": [
    "SKILL.md"
  ],
  "serialization": "markdown-with-yaml-frontmatter",
  "supportingDirectories": [
    "assets/",
    "references/",
    "scripts/"
  ]
}
```

- Source: <https://cursor.com/docs/skills#frontmatter-fields>
- Source: <https://cursor.com/docs/plugins>
- Source: <https://github.com/cursor/plugins>
