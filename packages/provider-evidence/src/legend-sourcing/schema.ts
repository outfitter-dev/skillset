import type { JsonValue } from "./snapshot";

/** The named object fields and string enums shared by provider schemas. */
export const record = (
  value: unknown,
  label: string
): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: expected an object`);
  }
  return value as Record<string, unknown>;
};

export const names = (value: unknown, label: string): string[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((name) => typeof name === "string" && name.trim() !== "") ||
    new Set(value).size !== value.length
  ) {
    throw new Error(`${label}: expected distinct nonempty names`);
  }
  return value.toSorted();
};

export const stringEnum = (value: unknown, label: string): string[] => {
  const schema = record(value, label);
  if (schema.type !== "string") {
    throw new Error(`${label}: expected a string enum`);
  }
  return names(schema.enum, label);
};

export const fieldList = (
  properties: readonly string[],
  required: readonly string[],
  label: string
) => {
  const keys = names(properties, label);
  if (
    new Set(required).size !== required.length ||
    required.some((name) => !keys.includes(name))
  ) {
    throw new Error(`${label}: invalid required fields`);
  }
  return keys.map((name) => ({ name, optional: !required.includes(name) }));
};

export const objectSchema = (
  value: unknown,
  label: string,
  expected: readonly string[]
) => {
  const schema = record(value, label);
  if (schema.type !== "object") {
    throw new Error(`${label}: expected an object schema`);
  }
  const properties = record(schema.properties, `${label}.properties`);
  const required =
    schema.required === undefined
      ? []
      : names(schema.required, `${label}.required`);
  const fields = fieldList(Object.keys(properties), required, label);
  for (const key of expected) {
    if (!Object.hasOwn(properties, key)) {
      throw new Error(`${label}: missing ${key}`);
    }
  }
  return { fields, properties };
};

export type SchemaReferences =
  | { readonly $defs?: Record<string, unknown> }
  | {
      readonly definitions: Record<string, unknown>;
      readonly referenced: Set<string>;
    };

const schemaTypes = new Set([
  "array",
  "string",
  "object",
  "integer",
  "number",
  "boolean",
  "null",
]);

const schemaNode = (value: unknown, refs: SchemaReferences, path: string) => {
  const node = record(value, path);
  if ("type" in node) {
    const types = Array.isArray(node.type)
      ? names(node.type, `${path}.type`)
      : [node.type];
    if (
      types.some((type) => typeof type !== "string" || !schemaTypes.has(type))
    ) {
      throw new Error(`${path}: invalid schema type`);
    }
  }
  if ("$ref" in node) {
    if (typeof node.$ref !== "string") {
      throw new TypeError(`${path}: invalid reference`);
    }
    const name = node.$ref.split("/").at(-1);
    const table = "definitions" in refs ? "definitions" : "$defs";
    const definitions = "definitions" in refs ? refs.definitions : refs.$defs;
    if (
      !name ||
      !definitions ||
      node.$ref !== `#/${table}/${name}` ||
      !Object.hasOwn(definitions, name)
    ) {
      throw new Error(`${path}: unresolved reference ${node.$ref}`);
    }
    if ("definitions" in refs) {
      refs.referenced.add(name);
    }
  } else if (
    !node.type &&
    !Array.isArray(node.oneOf) &&
    !Array.isArray(node.anyOf) &&
    !Array.isArray(node.allOf) &&
    !(
      "definitions" in refs &&
      Object.keys(node).every((key) => key === "title" || key === "description")
    ) &&
    !Object.hasOwn(node, "const")
  ) {
    throw new Error(`${path}: unrecognized schema`);
  }
  return node;
};

// Defaults are JSON data, not schemas. A key named "title" here is literal.
const literalValue = (entry: unknown, path: string): JsonValue => {
  if (
    entry === null ||
    typeof entry === "string" ||
    typeof entry === "boolean" ||
    (typeof entry === "number" && Number.isFinite(entry))
  ) {
    return entry;
  }
  if (Array.isArray(entry)) {
    return entry.map((item) => literalValue(item, path));
  }
  return Object.fromEntries(
    Object.entries(record(entry, path)).map(([key, value]) => [
      key,
      literalValue(value, `${path}.${key}`),
    ])
  );
};

// Keep constraints and references as data. Ignore prose without dropping
// actual properties named "description" in plugin entries.
export const constraints = (
  value: unknown,
  refs: SchemaReferences,
  path: string
): JsonValue => {
  // The app server uses both true and {} for opaque MCP data.
  if (typeof value === "boolean" && "definitions" in refs) {
    return value;
  }
  const node = schemaNode(value, refs, path);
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
          constraints(properties[name], refs, `${label}.${name}`),
        ])
      );
    } else if (key === "enum") {
      shape[key] = stringEnum(node, path);
    } else if (["oneOf", "anyOf", "allOf"].includes(key)) {
      if (!Array.isArray(entry) || !entry.length) {
        throw new Error(`${label}: invalid alternatives`);
      }
      shape[key] = entry.map((item) => constraints(item, refs, label));
    } else if (
      key === "items" ||
      (key === "additionalProperties" && typeof entry !== "boolean")
    ) {
      shape[key] = constraints(entry, refs, label);
    } else if (["required", "type"].includes(key) && Array.isArray(entry)) {
      shape[key] = entry.toSorted();
    } else if (
      typeof entry === "object" &&
      !["default", "const"].includes(key)
    ) {
      throw new TypeError(`${label}: unexpected schema constraint`);
    } else {
      shape[key] = literalValue(entry, label);
    }
  }
  return shape;
};
