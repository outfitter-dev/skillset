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
  for (const { name } of fields) {
    record(properties[name], `${label}.${name}`);
  }
  return { fields, properties };
};
