import { commandNames } from "./commands";
import { constraints, objectSchema, record } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact, JsonValue } from "./snapshot";

interface CursorSources {
  readonly plugin: unknown;
  readonly marketplace: unknown;
  readonly help: string;
  readonly marketplaceHelp: string;
}

const manifestFacts = (
  kind: "plugin" | "marketplace",
  value: unknown
): SourcedFact[] => {
  const root = record(value, kind);
  if (
    root.$id !== `https://cursor.com/schemas/cursor-plugin/${kind}.json` ||
    root.additionalProperties !== false
  ) {
    throw new Error(`Cursor: expected the closed ${kind} schema`);
  }
  const definitions = record(root.$defs, `${kind}.$defs`);
  const expected =
    kind === "plugin"
      ? ["author", "mcpServers", "stringOrStringArray"]
      : ["owner", "pluginEntry"];
  for (const key of [...expected, "semver", "minClientVersions"]) {
    if (!Object.hasOwn(definitions, key)) {
      throw new Error(`Cursor: missing ${kind} definition ${key}`);
    }
  }
  const { fields, properties } = objectSchema(
    root,
    kind,
    kind === "plugin" ? ["name", "skills"] : ["name", "plugins"]
  );
  const fact = (key: string, data: JsonValue): SourcedFact => ({
    key: `${kind}.${key}`,
    source: `${kind}-schema`,
    subject: "plugins",
    value: data,
  });
  return [
    ...fields.map(({ name, optional }) =>
      fact(name, {
        required: !optional,
        schema: constraints(properties[name], { $defs: definitions }, name),
      })
    ),
    ...Object.entries(definitions).map(([key, entry]) =>
      fact(`$defs.${key}`, constraints(entry, { $defs: definitions }, key))
    ),
  ];
};

/** CLI help lists commands. It does not describe hook payloads or the
 * worktree runtime. Those sources remain documentation-only. */
export const extractCursorFacts = ({
  plugin,
  marketplace,
  help,
  marketplaceHelp,
}: CursorSources) =>
  sortFacts([
    ...manifestFacts("plugin", plugin),
    ...manifestFacts("marketplace", marketplace),
    {
      key: "commands",
      source: "cli-help",
      subject: "cli",
      value: commandNames(help, "Commands:"),
    },
    {
      key: "marketplace.commands",
      source: "marketplace-help",
      subject: "cli",
      value: commandNames(marketplaceHelp, "Commands:"),
    },
  ]);
