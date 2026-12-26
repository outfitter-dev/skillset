import { expect, test } from "bun:test";

import { getProviderSchemaSnapshot } from "../../schema-snapshots";
import { extractClaudeFacts } from "../claude";
import { extractCodexFacts } from "../codex";
import { diffSnapshots } from "../snapshot";
import type { SourcedFact } from "../snapshot";
import {
  expectSourcedFacts,
  fixture,
  legend,
  providers,
} from "./source-fixtures";

type Provider = "claude" | "codex";
const hooks = JSON.parse(await legend("hooks")) as {
  providers: Record<Provider, { events: Record<string, unknown> }>;
};
const payloads = JSON.parse(await legend("payloads")) as {
  fields: Record<
    string,
    { providers: Record<Provider, { nativeFields: string[] }> }
  >;
};

const checkHookFacts = (
  provider: Provider,
  facts: SourcedFact[],
  alsoDeclared: string[]
) => {
  expectSourcedFacts(provider, facts);
  const events = facts
    .filter(({ key }) => key.startsWith("event."))
    .map(({ key }) => key.slice(6));
  // An SDK declaration can also have independent CLI evidence.
  const expected = new Set([
    ...Object.keys(hooks.providers[provider].events),
    ...alsoDeclared,
  ]);
  expect(events).toEqual([...expected].toSorted());
  const payload = (event: string) =>
    facts.find(({ key }) => key === `payload.${event}`)?.value;
  const fields = new Set<string>();
  for (const event of [
    ...events,
    ...(provider === "claude" ? ["common"] : []),
  ]) {
    const value = payload(event);
    expect(Array.isArray(value)).toBe(true);
    for (const { name } of value as { name: string }[]) {
      fields.add(name);
    }
  }
  // A nested native field is inventoried under its top-level key.
  const mapped = Object.values(payloads.fields).flatMap((field) =>
    field.providers[provider].nativeFields.map((native) =>
      typeof native === "string" ? native : native[0]
    )
  );
  expect(mapped.filter((field) => !fields.has(field))).toEqual([]);
};

const sdkVersion = "0.3.337";
const sdk = await fixture(`claude-agent-sdk-${sdkVersion}.d.ts.txt`);
const tools = await fixture("claude-code-tools-2.1.337.d.ts.txt");
const claudeSnapshot = (declarations: string) => ({
  facts: extractClaudeFacts(declarations, tools),
  provider: "claude",
  release: { version: sdkVersion },
});

test("Claude SDK declarations have their own immutable package version", () => {
  const sdkSource = providers
    .find(({ id }) => id === "claude")
    ?.sources.find(({ id }) => id === "agent-sdk-types");
  expect(sdkSource?.locator).toBe(
    `npm:@anthropic-ai/claude-agent-sdk@${sdkVersion}/sdk.d.ts`
  );
});

test("Claude SDK events and payloads retain all five additions independently of CLI evidence", () => {
  const facts = extractClaudeFacts(sdk, tools);
  checkHookFacts("claude", facts, [
    "DirectoryAdded",
    "Interrupt",
    "PostModelSwitch",
    "PreModelSwitch",
    "PreSkillShellCommand",
  ]);
  const value = (key: string) =>
    facts.find((entry) => entry.key === key)?.value;
  expect(value("payload.PreModelSwitch")).toContainEqual({
    name: "to_model",
    optional: false,
    type: "string",
  });
  expect(value("payload.common")).toContainEqual({
    name: "prompt_id",
    optional: true,
    type: "string",
  });
  expect(value("input.Bash")).toContainEqual({
    name: "command",
    optional: false,
    type: "string",
  });
  expect(value("input.Grep")).toContainEqual({
    name: "-n",
    optional: true,
    type: "boolean",
  });
  expect(value("input.TaskList")).toEqual([]);
  expect(value("input.Mcp")).toContainEqual({
    name: "[k: string]",
    optional: false,
    type: "unknown",
  });
  expect(value("AgentDefinition")).toContainEqual({
    name: "prompt",
    optional: false,
    type: "string",
  });
  expect(
    facts.filter(({ source }) => source === "sdk-tools-types")
  ).toHaveLength(5);
  expect(value("input.ToolOutputSchemas")).toBeUndefined();
  expect(extractClaudeFacts(sdk.replaceAll("\n", "\r\n"), tools)).toEqual(
    facts
  );
  expect(
    extractClaudeFacts(
      sdk,
      tools.replace('tool: "Bash"', '/** prose */ tool: "Bash"')
    )
  ).toEqual(facts);
});

test("Claude SDK facts retain reachable local declarations and their transitive changes", () => {
  const before = claudeSnapshot(sdk);
  expect(
    before.facts.find(
      ({ key, subject }) =>
        key === "declaration.ExitReason" && subject === "hooks"
    )?.value
  ).toEqual([expect.stringContaining("'prompt_input_exit'")]);
  expect(
    before.facts.find(
      ({ key, subject }) =>
        key === "declaration.AgentMcpServerSpec" && subject === "agents"
    )
  ).toBeDefined();

  const changed = claudeSnapshot(
    sdk.replace(
      "'prompt_input_exit' | 'other'",
      "'prompt_input_exit' | 'closed'"
    )
  );
  expect(diffSnapshots(before, changed).changed).toEqual([
    expect.objectContaining({
      key: "declaration.ExitReason",
      subject: "hooks",
    }),
  ]);

  const transitive = sdk
    .replace("reason: ExitReason", "reason: SessionExitReason")
    .replace(
      "export declare type ExitReason =",
      "export declare type SessionExitReason = ExitReason;\nexport declare type ExitReason ="
    );
  const transitiveFacts = claudeSnapshot(transitive).facts;
  expect(
    transitiveFacts.find(({ key }) => key === "declaration.SessionExitReason")
  ).toBeDefined();
  expect(
    transitiveFacts.find(({ key }) => key === "declaration.ExitReason")
  ).toBeDefined();

  const aliasedTools = tools
    .replace("command: string", "command: CommandText")
    .replace(
      "export interface BashInput",
      "export type CommandText = string;\nexport interface BashInput"
    );
  expect(
    extractClaudeFacts(sdk, aliasedTools).find(
      ({ key, subject }) =>
        key === "declaration.CommandText" && subject === "cli"
    )
  ).toBeDefined();
});

test("Claude declaration reachability is recursion safe and distinguishes external references", () => {
  const recursive = sdk
    .replace("reason: ExitReason", "reason: RecursiveReason")
    .replace(
      "export declare type ExitReason =",
      "export declare type RecursiveReason = { next?: RecursiveReason };\nexport declare type ExitReason ="
    );
  expect(
    extractClaudeFacts(recursive, tools).filter(
      ({ key }) => key === "declaration.RecursiveReason"
    )
  ).toHaveLength(1);

  const external = `import type { ExternalReason } from "provider";\n${sdk.replace(
    "reason: ExitReason",
    "reason: ExternalReason"
  )}`;
  expect(
    extractClaudeFacts(external, tools).some(
      ({ key }) => key === "declaration.ExternalReason"
    )
  ).toBe(false);
  expect(() =>
    extractClaudeFacts(
      sdk.replace("reason: ExitReason", "reason: MissingReason"),
      tools
    )
  ).toThrow("MissingReason");
});

test("Claude resolves referenced declarations in their own scope", () => {
  const scoped = `export type Promise = "local";
export type Detail = { result: Promise };
export type Envelope<Promise> = { payload: Detail; value: Promise };
${sdk.replace("reason: ExitReason", "reason: Envelope<ExitReason>")}`;
  const { facts } = claudeSnapshot(scoped);
  expect(facts.filter(({ key }) => key === "declaration.Promise")).toHaveLength(
    1
  );
});

test("Claude refuses partial declarations, inconsistent discriminants and invalid syntax", () => {
  for (const incomplete of [
    sdk.replace("const HOOK_EVENTS", "const OLD_EVENTS"),
    sdk.replace("type SessionEndHookInput", "type RenamedHookInput"),
    sdk.replace(
      "hook_event_name: 'SessionEnd'",
      "hook_event_name: 'SessionStart'"
    ),
    sdk.replace(
      "hook_event_name: 'SessionEnd'",
      "hook_event_name?: 'SessionEnd'"
    ),
    sdk.replace("type BaseHookInput", "type RenamedBase"),
    sdk.replace("SessionEndHookInput |", "ChangedHookInput |"),
    sdk.replace("session_id: string;", "session_id: ;"),
  ]) {
    expect(() => extractClaudeFacts(incomplete, tools)).toThrow();
  }
  expect(() =>
    extractClaudeFacts(
      sdk,
      tools.replace("interface BashInput", "interface ShellInput")
    )
  ).toThrow("BashInput");
  expect(() =>
    extractClaudeFacts(sdk, tools.replace("BashInput |", "string |"))
  ).toThrow();
});

const server = await fixture("codex-app-server-0.174.0.json");
const features = await fixture("codex-features-0.174.0.txt");
const summary = getProviderSchemaSnapshot("codex-hook-event-schemas")?.summary;
if (!summary || !("entries" in summary)) {
  throw new Error("missing Codex hook schemas");
}
const inputs = summary.entries;

test("Codex joins CLI events with the pinned command payloads and keeps stage separate from enabled", () => {
  const facts = extractCodexFacts(JSON.parse(server), features, inputs);
  checkHookFacts("codex", facts, []);
  const fact = (key: string) => facts.find((entry) => entry.key === key);
  expect(fact("event.SessionEnd")).toMatchObject({
    source: "app-server-schema",
    value: "sessionEnd",
  });
  expect(fact("payload.SessionEnd")?.value).toContainEqual({
    name: "reason",
    optional: false,
  });
  expect(fact("payload.PreModelRequest")?.value).toEqual(
    fact("payload.PostModelRequest")?.value
  );
  expect(fact("payload.PostModelRequest")?.value).toContainEqual({
    name: "request_id",
    optional: false,
  });
  expect(fact("values.HookTrustStatus")?.value).toContain("modified");
  expect(fact("agent_message_board")?.value).toEqual({
    enabled: false,
    stage: "under development",
  });
  expect(fact("worktrees")).toMatchObject({
    source: "features-list",
    value: { enabled: true, stage: "removed" },
  });
  expect(fact("Config")?.subject).toBe("settings");
  expect(fact("PluginDetail")?.subject).toBe("plugins");
  expect(fact("McpServerStatus")?.subject).toBe("mcp");
  expect(
    extractCodexFacts(
      JSON.parse(server),
      features.trim().split("\n").toReversed().join("\r\n"),
      inputs.toReversed()
    )
  ).toEqual(facts);
});

test("Codex diffs each HookMetadata handler independently of variant order", () => {
  const schema = JSON.parse(server);
  const variants = schema.definitions.HookMetadata.oneOf;
  const snapshot = () => ({
    facts: extractCodexFacts(schema, features, inputs),
    provider: "codex",
    release: { version: "0.174.0" },
  });
  const before = snapshot();
  const handler = (type: string) =>
    before.facts.find(({ key }) => key === `HookMetadata.${type}`)?.value;
  expect(handler("command")).toEqual({
    properties: {
      async: { default: false, type: "boolean" },
      command: { type: "string" },
      handlerType: { enum: ["command"], type: "string" },
    },
    required: ["command", "handlerType"],
    type: "object",
  });
  expect(handler("mcpTool")).toEqual({
    properties: {
      handlerType: { enum: ["mcpTool"], type: "string" },
      server: { type: "string" },
      tool: { type: "string" },
    },
    required: ["handlerType", "server", "tool"],
    type: "object",
  });
  const [command] = variants;
  schema.definitions.HookMetadata.oneOf = variants.toReversed();
  command.required = command.required.toReversed();
  expect(snapshot()).toEqual(before);
  command.required.push("async");
  const diff = diffSnapshots(before, snapshot());
  expect(diff.changed.map(({ key }) => key)).toEqual(["HookMetadata.command"]);
  expect(diff.changed[0]?.after).toMatchObject({
    properties: { async: { default: false, type: "boolean" } },
    required: ["async", "command", "handlerType"],
  });
});

test("Codex diffs a HookMetadata handler when only a property default changes", () => {
  const schema = JSON.parse(server);
  const snapshot = () => ({
    facts: extractCodexFacts(schema, features, inputs),
    provider: "codex",
    release: { version: "0.174.0" },
  });
  const before = snapshot();
  schema.definitions.HookMetadata.oneOf[0].properties.async.default = true;
  const diff = diffSnapshots(before, snapshot());
  expect(diff.changed.map(({ key }) => key)).toEqual(["HookMetadata.command"]);
  expect(diff.changed[0]?.after).toMatchObject({
    properties: { async: { default: true, type: "boolean" } },
    required: ["command", "handlerType"],
  });
});

test("Codex preserves constraints across settings, plugins, hooks and MCP", () => {
  const schema = JSON.parse(server);
  const { Config, PluginDetail, HookMetadata, McpServerStatus } =
    schema.definitions;
  const snapshot = () => ({
    facts: extractCodexFacts(schema, features, inputs),
    provider: "codex",
    release: { version: "fixture" },
  });
  const before = snapshot();
  Config.properties.model.type.reverse();
  Config.properties.model.description = "Only the prose changed";
  expect(snapshot()).toEqual(before);
  Config.properties.model.type = "string";
  PluginDetail.properties.hooks.items = { type: "string" };
  HookMetadata.properties.enabled.type = "integer";
  McpServerStatus.properties.tools.additionalProperties = false;
  expect(
    diffSnapshots(before, snapshot()).changed.map(({ key }) => key)
  ).toEqual(["HookMetadata", "McpServerStatus", "PluginDetail", "Config"]);
  const fields = snapshot();
  Config.additionalProperties = false;
  expect(
    diffSnapshots(fields, snapshot()).changed.map(({ key }) => key)
  ).toEqual(["Config"]);
});

test("Codex follows local definitions, fails on dangling references and avoids cycles", () => {
  const schema = JSON.parse(server);
  const { Tool, Config } = schema.definitions;
  const snapshot = () => ({
    facts: extractCodexFacts(schema, features, inputs),
    provider: "codex",
    release: { version: "fixture" },
  });
  const before = snapshot();
  Tool.properties.name.minLength = 1;
  Tool.properties.parent = { $ref: "#/definitions/Tool" };
  const { changed } = diffSnapshots(before, snapshot());
  expect(changed.map(({ key }) => key)).toEqual(["definitions.Tool"]);
  Config.properties.model = { $ref: "#/definitions/Missing" };
  expect(snapshot).toThrow("Missing");
  Config.properties.model = { $ref: "#/$defs/Tool" };
  expect(snapshot).toThrow("Tool");
  Config.properties.model = { type: ["null", "typo"] };
  expect(snapshot).toThrow("type");
});

test("Codex refuses incomplete or ambiguous handler discriminators", () => {
  const schema = JSON.parse(server);
  const metadata = schema.definitions.HookMetadata;
  const variants = metadata.oneOf;
  const [command] = variants;
  const read = () => extractCodexFacts(schema, features, inputs);
  metadata.oneOf = undefined;
  expect(read).toThrow("HookMetadata");
  metadata.oneOf = variants.slice(1);
  expect(read).toThrow("HookMetadata");
  metadata.oneOf = [variants[1], ...variants.slice(1)];
  expect(read).toThrow("HookMetadata");
  metadata.oneOf = variants;
  command.properties.handlerType.enum = ["future"];
  expect(read).toThrow("HookMetadata");
  command.properties.handlerType.enum = ["command", "prompt"];
  expect(read).toThrow("HookMetadata");
  command.properties.handlerType.enum = ["command"];
  command.required = ["command"];
  expect(read).toThrow("HookMetadata");
});

test("Codex never turns missing schema inputs, malformed feature rows or duplicates into a partial snapshot", () => {
  for (const invalid of [
    "",
    "abc stable maybe",
    "a unknown true",
    "name stable true extra",
    features + features,
  ]) {
    expect(() =>
      extractCodexFacts(JSON.parse(server), invalid, inputs)
    ).toThrow();
  }
  const absent = inputs.filter(({ name }) => !name.startsWith("session-end."));
  expect(() => extractCodexFacts(JSON.parse(server), features, absent)).toThrow(
    "SessionEnd"
  );
  const changed = JSON.parse(server);
  changed.definitions.HookEventName.enum.push("newEvent");
  expect(() => extractCodexFacts(changed, features, inputs)).toThrow(
    "NewEvent"
  );
  expect(() => extractCodexFacts({}, features, inputs)).toThrow();
  expect(() =>
    extractCodexFacts(
      JSON.parse(server.replace('"HookSource":', '"OldSource":')),
      features,
      inputs
    )
  ).toThrow("HookSource");
});
