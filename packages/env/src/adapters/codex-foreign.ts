import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import { CODEX_ENV_PATH } from "../surfaces/codex-environment";
import { parseToml as parse } from "../toml";
import { tomlString } from "./codex-string";

/**
 * Carry foreign content through managed rewrites (OS-626). The desktop app
 * can add `[[actions]]` — or future tables/keys biner's schema does not
 * know — to a file biner owns; a whole-file rewrite would silently drop
 * them, so the shared-file layer re-serializes everything unmanaged,
 * deterministically: foreign top-level scalars (sorted) before the first
 * section, foreign tables (sorted) and arrays-of-tables after the managed
 * sections, `[[actions]]` keys in observed order. Content that cannot be
 * re-serialized confidently (nested tables, non-scalar leaves, foreign keys
 * inside biner-managed [setup]/[cleanup]) refuses rather than guesses.
 * Comments are the exception: the parsed document does not hold them, so a
 * rewrite drops them without a refusal. The package README says so.
 */
const MANAGED_TOP_KEYS = new Set(["version", "name", "setup", "cleanup"]);
const ACTION_KEY_ORDER = ["name", "icon", "command"];

const serializeScalar = (value: unknown): string | null => {
  if (typeof value === "string") {
    if (value === "inf" || value === "nan") {
      // Keep the previous conservative refusal for strings that an older
      // parser could not distinguish from bare TOML numeric tokens.
      return null;
    }
    return tomlString(value);
  }
  if (typeof value === "number") {
    // JavaScript numbers lose the source distinction between integers, floats,
    // exponent notation, infinities, and underflow. Refuse foreign numbers
    // until their original token can be preserved losslessly.
    return null;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return null;
};

const serializeInlineValue = (value: unknown): string | null => {
  const scalar = serializeScalar(value);
  if (scalar !== null) {
    return scalar;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const entry of value) {
      const serialized = serializeScalar(entry);
      if (serialized === null) {
        return null;
      }
      parts.push(serialized);
    }
    return `[${parts.join(", ")}]`;
  }
  return null;
};

const tomlKey = (key: string): string =>
  /^[A-Za-z0-9_-]+$/u.test(key) ? key : tomlString(key);

const isPlainTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const serializeTableBlock = (
  header: string,
  record: Record<string, unknown>,
  keyOrder: readonly string[]
): Result<string> => {
  const keys = [
    ...keyOrder.filter((k) => k in record),
    ...Object.keys(record)
      .filter((k) => !keyOrder.includes(k))
      .toSorted(),
  ];
  const lines = [header];
  for (const key of keys) {
    const serialized = serializeInlineValue(record[key]);
    if (serialized === null) {
      return err(
        `${CODEX_ENV_PATH}: ${header} key ${JSON.stringify(key)} has a value biner cannot ` +
          `re-serialize confidently — refusing to carry it`
      );
    }
    lines.push(`${tomlKey(key)} = ${serialized}`);
  }
  return ok(lines.join("\n"));
};

const validateManagedTables = (
  parsed: Record<string, unknown>
): Result<null> => {
  // Foreign keys inside biner-managed tables are a conflict, not carriable
  // content — the managed sections are regenerated wholesale.
  for (const section of ["setup", "cleanup"]) {
    const table = parsed[section];
    if (isPlainTable(table)) {
      const foreign = Object.keys(table).filter((k) => k !== "script");
      if (foreign.length > 0) {
        return err(
          `${CODEX_ENV_PATH}: [${section}] contains keys biner does not manage ` +
            `(${foreign.join(", ")}) — the section is regenerated from biner.toml; ` +
            `move them out or hand the file back, then re-run`
        );
      }
    }
  }

  return ok(null);
};

/** Canonical compiler-owned keys, excluding every carried foreign key/table. */
export const managedEnvironmentContent = (content: string): Result<string> => {
  let parsed: unknown;
  try {
    parsed = parse(content);
  } catch {
    return err(`${CODEX_ENV_PATH}: existing file is not parseable TOML`);
  }
  if (!isPlainTable(parsed)) {
    return ok("null");
  }
  const managed = validateManagedTables(parsed);
  if (!managed.ok) {
    return managed;
  }
  return ok(
    JSON.stringify(
      ["version", "name", "setup", "cleanup"].map((key) => [
        key,
        Object.hasOwn(parsed, key),
        parsed[key] ?? null,
      ])
    )
  );
};

const combineForeignContent = (
  planned: string,
  scalarLines: readonly string[],
  tableBlocks: readonly string[]
): Result<string> => {
  if (scalarLines.length === 0 && tableBlocks.length === 0) {
    return ok(planned);
  }

  // TOML top-level scalars must precede the first section header, or they
  // would be parsed as keys of that section.
  let head = planned;
  let sections = "";
  const firstSection = planned.search(/^\[/mu);
  if (firstSection >= 0) {
    head = planned.slice(0, firstSection);
    sections = planned.slice(firstSection);
  }
  const parts = [head.trimEnd()];
  if (scalarLines.length > 0) {
    parts.push(scalarLines.join("\n"));
  }
  if (sections.length > 0) {
    parts.push(sections.trimEnd());
  }
  parts.push(...tableBlocks);
  return ok(`${parts.join("\n\n")}\n`);
};

export const mergeForeignEnvironmentContent = (
  existing: string,
  planned: string
): Result<string> => {
  let parsed: unknown;
  try {
    parsed = parse(existing);
  } catch {
    return err(
      `${CODEX_ENV_PATH}: existing file is not parseable TOML — biner cannot prove ` +
        "foreign content is preserved; refusing to rewrite it"
    );
  }
  if (!isPlainTable(parsed)) {
    return ok(planned);
  }

  const managed = validateManagedTables(parsed);
  if (!managed.ok) {
    return managed;
  }

  const scalarLines: string[] = [];
  const tableBlocks: string[] = [];
  for (const key of Object.keys(parsed)
    .filter((k) => !MANAGED_TOP_KEYS.has(k) && k !== "actions")
    .toSorted()) {
    const value = parsed[key];
    const inline = serializeInlineValue(value);
    if (inline !== null) {
      scalarLines.push(`${tomlKey(key)} = ${inline}`);
      continue;
    }
    if (isPlainTable(value)) {
      const block = serializeTableBlock(`[${tomlKey(key)}]`, value, []);
      if (!block.ok) {
        return block;
      }
      tableBlocks.push(block.value);
      continue;
    }
    if (Array.isArray(value) && value.every(isPlainTable)) {
      const blocks: string[] = [];
      for (const entry of value) {
        const block = serializeTableBlock(`[[${tomlKey(key)}]]`, entry, []);
        if (!block.ok) {
          return block;
        }
        blocks.push(block.value);
      }
      tableBlocks.push(blocks.join("\n\n"));
      continue;
    }
    return err(
      `${CODEX_ENV_PATH}: foreign key ${JSON.stringify(key)} has a shape biner cannot ` +
        `re-serialize confidently — refusing to carry it`
    );
  }

  const { actions } = parsed;
  if (actions !== undefined) {
    if (!Array.isArray(actions) || !actions.every(isPlainTable)) {
      return err(
        `${CODEX_ENV_PATH}: existing "actions" is not an array of tables — refusing to carry it`
      );
    }
    const blocks: string[] = [];
    for (const action of actions) {
      const block = serializeTableBlock(
        "[[actions]]",
        action,
        ACTION_KEY_ORDER
      );
      if (!block.ok) {
        return block;
      }
      blocks.push(block.value);
    }
    tableBlocks.push(blocks.join("\n\n"));
  }

  return combineForeignContent(planned, scalarLines, tableBlocks);
};
