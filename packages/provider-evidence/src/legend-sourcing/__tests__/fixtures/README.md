# Legend reader inputs

The four readers below take release data as arguments. Tests use reduced copies of those inputs. Keep the full captures local and refresh fixtures deliberately when [recorded versions](../../recorded-versions.json) change. The [providers legend](../../../../../../docs/reference/legend/v1/providers.json) identifies each source and what it can establish.

## Claude Code

From the npm tarballs for `@anthropic-ai/claude-agent-sdk@0.3.337` and `@anthropic-ai/claude-code@2.1.337`, parse `sdk.d.ts` and `sdk-tools.d.ts` with TypeScript. Retain `HOOK_EVENTS`, `HookEvent`, `HookInput` and the hook input declarations, `AgentDefinition` and all local types reachable from these fields, including `ExitReason`. For the tool sample keep `BashInput`, `ExitPlanModeInput`, `GrepInput`, `McpInput` and `TaskListInput` in the union, along with its output-union reference. Print without comments. Pass the complete declarations to the reader when measuring a release. Membership in the SDK tuple alone does not establish CLI support.

The complete `sdk.d.ts` has SHA-256 `2efad5954766518f193898de2071fe54a632619954544f8b443fd4b5e08ea389`. `legend:watch` tracks the CLI version. Check for SDK releases separately and update the SDK source locator, fixture and version assertion together.

## Codex

Run `codex app-server generate-json-schema --out <dir>` and `codex features list` with a clean signed-out home on `0.174.0`. Keep the four hook enums and representative fields of `HookMetadata`, `PluginDetail`, `Config` and `McpServerStatus` from `codex_app_server_protocol.v2.schemas.json`, including each required field. Follow local references until all resolve. For referenced objects with required fields, retain just those fields. Strip title and description annotations. Sample feature rows across stages and include a dotted name. Command payloads use the separate `codex-hook-event-schemas` snapshot from [the pinned repository](https://github.com/openai/codex/tree/6056f5980426da1a38a57067a34f2115b4ac249a). The two model request events share one input contract.

## Cursor

Use [the two plugin schemas](https://github.com/cursor/plugins/tree/2a8044425c7bddf429c3bdedf3ab61e791d34d65/schemas) with string-valued title and description annotations removed. Keep command names and aliases from the final `Commands:` sections of signed-out `cursor-agent --help` and `cursor-agent plugin marketplace --help` on `2026.12.04-3564be9`. The command lists do not specify hook payloads. The worktree documentation redirects to Grok Build. Neither is a runtime contract for Cursor.

## T3 Code

Keep the `SUBCOMMANDS` names from signed-out `t3 --help` on `0.1.15`. The policy templates command concerns administrator policy. For project settings use [the live project schema](https://t3.codes/schema/t3.json) captured on 2026-12-12 with SHA-256 `aaabec6c173d0d16532e0b27fe4b4f0721061d3abeeceaf802e4af81cba4302b` before removing string-valued title and description annotations. Keep the exported `projectScriptRuntimeEnv` function from [projectScripts.ts](https://github.com/pingdotgg/t3code/blob/4a68c84103da3859d8b363a009216590b1b795ed/packages/shared/src/projectScripts.ts). The project schema can change independently of the CLI release.
