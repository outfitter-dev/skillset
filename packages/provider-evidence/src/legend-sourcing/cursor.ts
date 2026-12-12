import { commandNames } from "./commands";
import { objectSchema, record } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact, JsonValue } from "./snapshot";

interface CursorSources {
  readonly plugin: unknown;
  readonly marketplace: unknown;
  readonly help: string;
  readonly marketplaceHelp: string;
}

const schemaNode = (
  value: unknown,
  definitions: Record<string, unknown>,
  path: string
) => {
  const node = record(value, path);
  if (
    "type" in node &&
    ![
      "array",
      "string",
      "object",
      "integer",
      "number",
      "boolean",
      "null",
    ].includes(String(node.type))
  ) {
    throw new Error(`${path}: invalid schema type`);
  }
  if ("$ref" in node) {
    if (typeof node.$ref !== "string") {
      throw new TypeError(`${path}: invalid reference`);
    }
    const name = node.$ref.split("/").at(-1);
    if (
      !name ||
      node.$ref !== `#/$defs/${name}` ||
      !Object.hasOwn(definitions, name)
    ) {
      throw new Error(`${path}: unresolved reference ${node.$ref}`);
    }
  } else if (
    !node.type &&
    !Array.isArray(node.oneOf) &&
    !Object.hasOwn(node, "const")
  ) {
    throw new Error(`${path}: unrecognized schema`);
  }
  return node;
};

// Keep constraints and references as data. Ignore prose without dropping
// actual properties named "description" in plugin entries.
const constraints = (
  value: unknown,
  definitions: Record<string, unknown>,
  path: string
): JsonValue => {
  const node = schemaNode(value, definitions, path);
  const shape: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(node)) {
    if (key === "description" || key === "title") {
      continue;
    }
    const label = `${path}.${key}`;
    if (key === "properties") {
      const { fields, properties } = objectSchema(node, path, []);
      shape[key] = Object.fromEntries(
        fields.map(({ name }) => [
          name,
          constraints(properties[name], definitions, `${label}.${name}`),
        ])
      );
    } else if (key === "oneOf") {
      if (!Array.isArray(entry) || !entry.length) {
        throw new Error(`${label}: invalid alternatives`);
      }
      shape[key] = entry.map((item) => constraints(item, definitions, label));
    } else if (
      key === "items" ||
      (key === "additionalProperties" && typeof entry !== "boolean")
    ) {
      shape[key] = constraints(entry, definitions, label);
    } else if (key === "required" && Array.isArray(entry)) {
      shape[key] = entry.toSorted();
    } else if (
      typeof entry === "string" ||
      typeof entry === "boolean" ||
      typeof entry === "number"
    ) {
      shape[key] = entry;
    } else {
      throw new TypeError(`${label}: unexpected schema constraint`);
    }
  }
  return shape;
};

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
        schema: constraints(properties[name], definitions, name),
      })
    ),
    ...Object.entries(definitions).map(([key, entry]) =>
      fact(`$defs.${key}`, constraints(entry, definitions, key))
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
