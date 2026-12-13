<!-- Generated capability comparison; do not edit directly. -->

# Provider Capability Comparison Snapshot

Paths for manifests, MCP and native plugin hooks are relative to the package root. Provider defaults come from the pinned plugin formats, including the legacy Codex layout. Compiler output identifies the shared package path when Skillset renders that component. Verbatim provider files can keep their native paths.

Generated from the same crosswalk as `skillset lookup capability`. Read the matching concept and target rows, plus their destination formats when needed. Exact aliases can match more than one concept.

Authority pins identify bundled evidence, not its freshness against the live provider. Destination support and fidelity do not establish installation, activation, enforcement, or runtime effectiveness.

## adaptive-hooks

Reusable hook behavior. Family: hooks. Exact aliases: `hooks`, `hook.json`.

### claude: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: [claude-hooks](#claude-hooks). Support: `transformed`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:ff41ee12e1c20bfb24e3f8e9916d122cb80abf9d72ed5e13194fa21ae6f36a1e`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: none recorded. Support: `degraded`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:c21e93f50446c5beee68309a35eef92d1ea7d1a8f99dc46427b7b5e1771c16b2`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.
- Limitation: Codex supports plugin-level command hooks, but has no faithful skill-local or project-agent hook destination and narrower event/matcher support.

### cursor: adaptive-hooks

- Skillset source: `hooks/<name>.json or hooks/<name>/hook.json adaptive hook units`. Contracts: `adaptive-hook`.
- Destination: [cursor-hooks](#cursor-hooks). Support: `degraded`.
- Realization: Defines reusable adaptive hook units and renders supported plugin and Claude frontmatter hook destinations with explicit unsupported-destination results.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:49ba4b2f056ae6f0482e20ccec1a4f27340ee9586e78a5f71e7e0d76d578b798`. Standards: none recorded.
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
- Provider default: `./.claude-plugin/plugin.json`. Compiler output: `./.claude-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:397dbdb7f89f83629e1d9cf6416e1d172bfc761866603f02092332642e81fe96`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: none recorded.
- Support: `native`.
- Provider default: `./.codex-plugin/plugin.json`. Compiler output: `./plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:5d891273e41ed5de9b01047ff6020500a19e272f67756af70c7b6674c9c6e6da`. Standards: `agent-plugins-1.0`.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: none recorded.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Provider default: `./.cursor-plugin/plugin.json`. Compiler output: `./.cursor-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:38ac041d13f3edc9596016b1d1cc1023dad1328256733d175236020dc8371b91`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Provider default: `./.mcp.json`. Compiler output: `./.mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:46f97b415d4a4a779eb048586c1f98dcf453975d50ad94966f4ccfad04682740`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Support: `native`.
- Provider default: `./.mcp.json`. Compiler output: `./mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2efc5b80519d0cddb43989322e8fadecc69983c85c6dc4b0f835d73747660ef4`. Standards: `agent-plugins-1.0`.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: none recorded.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Provider default: `./mcp.json`. Compiler output: `./.cursor-plugin/mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2925c0bb692d8148add5795925684fad34e7d8e7009f69817f890c6ab0d06e04`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:aac75ab09eaf8f6ed25bcf396c7208a0f4f9c3440012911618037d644d770ca8`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:a0731d589e65a0650e994d94abb5015eea49dbdee526e431f92ad0c31358a0b9`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-readme

- Skillset source: plugin `README.md`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin README companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:9efa37e32e6e03e5bf959796e639577b0fb2aa3066324b5a2740f5dbbbbe6f45`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### claude: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:b3bdab396325f02cdc90c46b5646b22b1a0a78550014cd7655af2e0197e5e80c`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:142309a69038c204f06c3bfdca62f98936547bcb70ae25019eb8b520da0b5d24`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-scripts

- Skillset source: plugin `scripts/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin script companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:5be05b9258abb94f5e1b563018013a4dbc2e0e0c572504f369eb7f18e18b5b1b`. Standards: `agent-plugins-1.0`.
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
- Authority: `sha256:2f8d4024ac6d3191c86194229bdd7669bdc04c31db0d0dd0f45d4b19f66cd704`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-src

- Skillset source: plugin `src/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin source companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:903c6240d2bb9d05034e18987888051bec6ac82f8c77e46c0ed81338c97782d7`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-src

- Skillset source: plugin `src/`. Contracts: none recorded.
- Destination: none recorded. Support: `pass_through`.
- Realization: Copies plugin source companions into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:c7a16f4e73ba4ea6e01064715a01e5f8c28d8fcad275e2944a09c2d1445ea902`. Standards: `agent-plugins-1.0`.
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
- Provider default: `./.claude-plugin/plugin.json`. Compiler output: `./.claude-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **exact**. Scope: Selected direct Claude manifest name and description strings retain their identity and descriptive metadata meaning through canonical configuration and the actual same-provider manifest, only when all three values are equal and no overriding route participates.
- Authority: `sha256:7f69592ab60c6f9b9e443e2da098903fb0f3df84754c8b9318a81b110d1262d4`. Standards: none recorded.
- Limitation: Excludes name remaps, defaults, whitespace changes, listing or native overrides, absent or unselected output, all other fields and providers, and runtime activation or behavior.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Support: `native`.
- Provider default: `./.codex-plugin/plugin.json`. Compiler output: `./plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:a92760f9c902b6d3cc52db193ad29df086a5903a91688dbeda953d7af8784683`. Standards: none recorded.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Provider default: `./.cursor-plugin/plugin.json`. Compiler output: `./.cursor-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:621df25cdd0ee4d6f85c78f2302cbe00ab3209ae88e810e7359d934555d16c06`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## native-hooks

Provider-native hook declarations. Family: hooks. Exact aliases: `hooks/hooks.json`.

### claude: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Destination: [claude-hooks](#claude-hooks). Support: `pass_through`.
- Provider default: `./hooks/hooks.json`. Compiler output: `./hooks/hooks.json`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **provider-only**. Scope: Claude-native plugin hook declarations without explicit marked resource arguments retain Claude event and handler semantics through validated pass-through.
- Authority: `sha256:55285e8ca5692bdf3d9e6deb60fc9ef85a54267760413aa27723953605577ce0`. Standards: none recorded.
- Limitation: The declaration is provider-native; identically spelled events on other providers do not establish equivalence. Use adaptive hooks for explicitly supported adaptation. Explicit marked command arguments use the separately validated resource-lifting path and are outside this pass-through judgment.

### codex: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Support: `pass_through`.
- Provider default: `./hooks/hooks.json`. Compiler output: `./hooks/hooks.json`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:81e01926751ee7268d8974647bd8a9ab4a1cafad96752dedd302d962e591c3dd`. Standards: none recorded.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-hooks

- Skillset source: plugin `hooks/hooks.json`. Contracts: `hook`.
- Destination: [cursor-hooks](#cursor-hooks). Support: `pass_through`.
- Provider default: `./hooks/hooks.json`. Compiler output: `./.cursor-plugin/hooks.json`.
- Realization: Copies plugin hook declarations with registry-backed provider event and handler validation.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:021d39d8e1cc1dd083b2ece54ba173e6a4e39def442c13ea32a4a08a5dfab34e`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-agents

Plugin-packaged agents. Family: plugins. Exact aliases: `agents/`.

### claude: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [claude-subagent](#claude-subagent). Support: `pass_through`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:2616bd13bbe48900dad21f251b757e1b049e42d73170d0b34c543021ab9095d7`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [codex-plugin](#codex-plugin). Support: `unsupported`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unavailable**. Scope: The pinned Codex plugin contract has no plugin agents component; Skillset cannot faithfully emit plugin-packaged agents there.
- Authority: `sha256:a4c274947f58c11537ab4aabcbd309a49c27eff47a0908cc5f2d6b3a84e0ce72`. Standards: none recorded.
- Limitation: This is a plugin-packaging limitation. It does not mean Codex project agents are unavailable.
- Limitation: Codex plugin documentation does not include a plugin agents component.

### cursor: plugin-agents

- Skillset source: plugin `target-native subagents/`. Contracts: `plugin-config`.
- Destination: [cursor-agent](#cursor-agent). Support: `pass_through`.
- Realization: Allows Claude plugin agents as target-native companion files and rejects Codex plugin agents.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:c5bdf2b691ad345e2f6d3da5bac22e8dfc351dfe97489a89ddeab2bb19f48c3d`. Standards: none recorded.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-manifests

Plugin identity and components. Family: plugins. Exact aliases: `plugins`, `plugin.json`.

### claude: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Provider default: `./.claude-plugin/plugin.json`. Compiler output: `./.claude-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:0dc0bc0ba5b4dd22056568fbde80ba0a4ca610b36670b1df87814770e21523fb`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Support: `native`.
- Provider default: `./.codex-plugin/plugin.json`. Compiler output: `./plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:deaa50601160a3b57c5577a06ab6ae8cf95c8f5dbf43e9eb9e3f28855f3cc8d9`. Standards: `agent-plugins-1.0`.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-manifests

- Skillset source: `.skillset/plugins/<plugin>/skillset.yaml`. Contracts: `plugin-config`, `source-metadata`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Provider default: `./.cursor-plugin/plugin.json`. Compiler output: `./.cursor-plugin/plugin.json`.
- Realization: Projects plugin metadata and component wiring into target-native plugin manifests.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:08fd42964191d88ce672215d881392608cbdeb2a2921e7c869f18ea0354c1e5e`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

## plugin-mcp

Plugin MCP servers. Family: mcp. Exact aliases: `mcp`, `mcpServers`, `.mcp.json`, `http_headers`.

### claude: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Destination: [claude-plugin](#claude-plugin). Support: `native`.
- Provider default: `./.mcp.json`. Compiler output: `./.mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:312b323c3607c8cdfcdad60f31e812be02fce926509d08e130f6214e86d03894`. Standards: `agent-plugins-1.0`.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### codex: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Support: `native`.
- Provider default: `./.mcp.json`. Compiler output: `./mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:48c0f7b126bf9e532e318fef140e1b25bd50cd9c98c0fe088c2fe04399c9cb5e`. Standards: `agent-plugins-1.0`.
- Limitation: The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package.
- Limitation: No semantic evidence is recorded.
- Limitation: No semantic fidelity judgment is recorded.

### cursor: plugin-mcp

- Skillset source: plugin `mcp/source pointer or conventional .mcp.json`. Contracts: `plugin-config`.
- Destination: [cursor-plugin](#cursor-plugin). Support: `native`.
- Provider default: `./mcp.json`. Compiler output: `./.cursor-plugin/mcp.json`.
- Realization: Normalizes portable plugin MCP server definitions and renders them into generated provider plugin outputs.
- Fidelity: **unknown**. Scope: No current reviewed semantic scope.
- Authority: `sha256:73614a2c4bb2050520b599b2166f0755857c7bf195603df371c86cd98638e8bd`. Standards: `agent-plugins-1.0`.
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
