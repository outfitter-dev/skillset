import { parseToml as parse } from "../toml";

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import { CODEX_ENV_PATH, parseError } from "./codex-path";

const canonicalTomlValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalTomlValue);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalTomlValue(child)])
    );
  }
  return value;
};

const stripComment = (rawValue: string): string => {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let end = rawValue.length;
  for (let index = 0; index < rawValue.length; index += 1) {
    const character = rawValue[index];
    if (quote === '"' && escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && character === "\\") {
      escaped = true;
      continue;
    }
    if (quote !== null && character === quote) {
      quote = null;
      continue;
    }
    if (quote === null && (character === '"' || character === "'")) {
      quote = character;
      continue;
    }
    if (quote === null && character === "#") {
      end = index;
      break;
    }
  }
  return rawValue.slice(0, end).trim();
};

type TomlScalarKind = "integer" | "other" | "string";

const topLevelTomlScalarKind = (
  source: string,
  key: "name" | "version"
): TomlScalarKind | null => {
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed.startsWith("[")) {
      return null;
    }
    const assignment = /^(?<key>[A-Za-z0-9_-]+)\s*=\s*(?<value>.*)$/u.exec(
      trimmed
    );
    if (assignment?.groups?.["key"] !== key) {
      continue;
    }
    const rawValue = assignment.groups?.["value"] ?? "";
    const token = stripComment(rawValue);
    if (
      (token.startsWith('"') && token.endsWith('"')) ||
      (token.startsWith("'") && token.endsWith("'"))
    ) {
      return "string";
    }
    if (/^[+-]?(?:0|[1-9](?:_?\d)*)$/u.test(token)) {
      return "integer";
    }
    return "other";
  }
  return null;
};

/**
 * Prove the adoption round-trip is lossless: the carried bytes must parse
 * to the same canonical value as the original, and managed top-level
 * scalars must keep their TOML source type.
 */
export const proveEnvironmentRoundTrip = (
  original: string,
  carried: string
): Result<null> => {
  // Source-type checks read the TOML text directly, so they stay stable
  // across parser behavior changes (e.g. how bare inf/nan are represented);
  // run them before the parser-dependent canonical comparison.
  for (const key of ["version", "name"] satisfies readonly (
    | "version"
    | "name"
  )[]) {
    const beforeKind = topLevelTomlScalarKind(original, key);
    const afterKind = topLevelTomlScalarKind(carried, key);
    if (beforeKind !== afterKind) {
      return err(
        `adoption round-trip changes the TOML source type of managed ${key} ` +
          `(${beforeKind ?? "missing"} -> ${afterKind ?? "missing"}) — refusing without writing.`
      );
    }
  }
  let before: Record<string, unknown>;
  let after: Record<string, unknown>;
  try {
    before = parse(original);
    after = parse(carried);
  } catch (error) {
    return err(parseError("parse TOML during round-trip", error));
  }
  if (
    JSON.stringify(canonicalTomlValue(before)) !==
    JSON.stringify(canonicalTomlValue(after))
  ) {
    return err(
      `adoption round-trip is NOT lossless for ${CODEX_ENV_PATH} — refusing without writing.`
    );
  }
  return ok(null);
};
