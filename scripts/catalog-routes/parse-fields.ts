import { CatalogRouteError, RESERVED_ANSWERS } from "./contract";

export type Fields = Readonly<Record<string, unknown>>;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export function fail(label: string, message: string): never {
  throw new CatalogRouteError(`catalog-routes: ${label} ${message}`);
}

export function fields(value: unknown, label: string, required: readonly string[], optional: readonly string[] = []): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(label, "must be an object");
  const entries: Fields = Object.fromEntries(Object.entries(value));
  for (const key of required) if (entries[key] === undefined) fail(label, `needs \`${key}\``);
  const unknown = Object.keys(entries).filter((key) => !required.includes(key) && !optional.includes(key));
  if (unknown.length > 0) fail(label, `has unknown ${unknown.map((key) => `\`${key}\``).join(", ")}`);
  return entries;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== "string") fail(label, "must be a string");
  return value;
}

export function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(label, "must be a non-empty string");
  return value;
}

export function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) fail(label, "must be a whole number, zero or more");
  return value;
}

export function list<Item>(value: unknown, label: string, read: (item: unknown, label: string) => Item): readonly Item[] {
  if (!Array.isArray(value)) fail(label, "must be a list");
  return value.map((item, index) => read(item, `${label}[${index}]`));
}

export function unique(values: readonly string[], label: string): void {
  const repeated = values.find((value, index) => values.indexOf(value) !== index);
  if (repeated !== undefined) fail(label, `repeats \`${repeated}\``);
}

export function schema<Name extends string>(value: unknown, expected: Name, label: string): Name {
  if (value !== expected) fail(label, `must have schema \`${expected}\`; an unknown version is never read as this one`);
  return expected;
}

/** Lowercase words joined by hyphens. Any such word is allowed, including the ones `id` reserves. */
export function slug(value: unknown, label: string): string {
  const name = text(value, label);
  if (!ID.test(name)) fail(label, `\`${name}\` must be lowercase words joined by hyphens`);
  return name;
}

/** An id a route choice can name, so it can't be one of the words a choice answers with. */
export function id(value: unknown, label: string): string {
  const name = slug(value, label);
  if (RESERVED_ANSWERS.some((reserved) => reserved === name)) fail(label, `\`${name}\` is an answer word, not an id`);
  return name;
}

export function referencePath(value: unknown, label: string): string {
  const path = text(value, label);
  if (path.startsWith("/") || path.split("/").includes("..")) fail(label, `\`${path}\` must stay inside the skill directory`);
  if (RESERVED_ANSWERS.some((reserved) => reserved === path)) fail(label, `\`${path}\` is an answer word, not a path`);
  return path;
}

/** Read JSON text from a file a person or another tool wrote. */
export function parseJson(content: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(content);
    return value;
  } catch (error) {
    return fail(label, `is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
