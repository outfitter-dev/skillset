import type { ProviderSchemaSetEntry } from "../schema-snapshots";
import { fieldList, objectSchema, record, stringEnum } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact } from "./snapshot";

const FEATURE_ROW =
  /^(?<key>[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*)\s+(?<stage>under development|experimental|stable|deprecated|removed)\s+(?<enabled>true|false)$/u;

const featureFacts = (text: string): SourcedFact[] =>
  text
    .trim()
    .split(/\r?\n/u)
    .map((line) => {
      const match = FEATURE_ROW.exec(line.trim())?.groups;
      if (!match?.key || !match.stage) {
        throw new Error(`codex features list: invalid row ${line}`);
      }
      return {
        key: match.key,
        source: "features-list",
        subject: "features",
        value: { enabled: match.enabled === "true", stage: match.stage },
      };
    });

// App-server event names use lower camel case. The command input contract
// ships separately. Both model request phases share one input schema.
const hookFacts = (
  events: string[],
  schemas: readonly ProviderSchemaSetEntry[]
): SourcedFact[] => {
  const inputs = new Map<string, ProviderSchemaSetEntry>();
  for (const entry of schemas) {
    if (!entry.name.endsWith(".command.input.schema.json")) {
      continue;
    }
    if (inputs.has(entry.name)) {
      throw new Error(`codex: duplicate input ${entry.name}`);
    }
    inputs.set(entry.name, entry);
  }
  const used = new Set<string>();
  const facts: SourcedFact[] = [];
  for (const event of events) {
    if (!/^[a-z][a-zA-Z0-9]*$/u.test(event)) {
      throw new Error(`codex: invalid event ${event}`);
    }
    const name = event.charAt(0).toUpperCase() + event.slice(1);
    const stem =
      event === "preModelRequest" || event === "postModelRequest"
        ? "model-request"
        : event.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
    const input = inputs.get(`${stem}.command.input.schema.json`);
    if (!input) {
      throw new Error(`codex: missing command input for ${name}`);
    }
    used.add(input.name);
    facts.push(
      {
        key: `event.${name}`,
        source: "app-server-schema",
        subject: "hooks",
        value: event,
      },
      {
        key: `payload.${name}`,
        source: "repository",
        subject: "hooks",
        value: fieldList(input.properties, input.required, name),
      }
    );
  }
  for (const key of inputs.keys()) {
    if (!used.has(key)) {
      throw new Error(`codex: unmatched command input ${key}`);
    }
  }
  return facts;
};

/** The v2 schema bundle and features list must come from a signed-out CLI.
 * Handler enum membership does not establish that a handler runs. */
export const extractCodexFacts = (
  server: unknown,
  features: string,
  schemas: readonly ProviderSchemaSetEntry[]
) => {
  const definitions = record(
    record(server, "codex").definitions,
    "codex definitions"
  );
  const events = stringEnum(definitions.HookEventName, "HookEventName");
  const facts: SourcedFact[] = [
    ...hookFacts(events, schemas),
    ...featureFacts(features),
  ];
  for (const key of ["HookSource", "HookTrustStatus", "HookHandlerType"]) {
    facts.push({
      key: `values.${key}`,
      source: "app-server-schema",
      subject: "hooks",
      value: stringEnum(definitions[key], key),
    });
  }
  for (const [key, subject, required] of [
    ["HookMetadata", "hooks", ["eventName", "source", "trustStatus"]],
    ["PluginDetail", "plugins", ["hooks", "skills", "mcpServers"]],
    ["Config", "settings", ["model"]],
    ["McpServerStatus", "mcp", ["name", "tools"]],
  ] as const) {
    const { fields } = objectSchema(definitions[key], key, required);
    facts.push({ key, source: "app-server-schema", subject, value: fields });
  }
  return sortFacts(facts);
};
