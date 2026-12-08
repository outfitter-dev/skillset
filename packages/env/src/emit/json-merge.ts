/**
 * Surgical field-level edits on shared JSON files.
 *
 * Foreign content is preserved BYTE-EXACTLY outside the edited ranges —
 * jsonc-parser computes minimal text edits rather than reserializing. A file
 * that does not parse is non-round-trippable and refuses (fail closed).
 */

import { applyEdits, modify, parse } from "jsonc-parser/lib/esm/main.js";
import type { ParseError } from "jsonc-parser/lib/esm/main.js";

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import {
  deepEqual,
  findDuplicateKey,
  getAtPath,
  removeArrayElement,
  removeObjectProperty,
} from "./json-edit";
import type { JsonOp, JsonValue } from "./types";

const isJsonValue = (value: unknown): value is JsonValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return typeof value === "object" && Object.values(value).every(isJsonValue);
};

const FORMATTING = {
  formattingOptions: { eol: "\n", insertSpaces: true, tabSize: 2 },
};

const updateArray = (
  initial: string,
  path: string,
  op: Extract<JsonOp, { kind: "ensure-entry" | "remove-entry" }>,
  current: unknown
): Result<string> => {
  let text = initial;
  const array = getAtPath(
    isJsonValue(current) ? current : undefined,
    op.keyPath
  );
  if (array !== undefined && !Array.isArray(array)) {
    return err(
      `${path}: expected an array at ${op.keyPath.join(".")}, found ${typeof array} — refusing`
    );
  }
  const entries = Array.isArray(array) ? array : [];
  const managedIndices = entries
    .map((entry, index) => (op.isManaged(entry) ? index : -1))
    .filter((i) => i >= 0);
  if (managedIndices.length > 1) {
    return err(
      `${path}: ${op.keyPath.join(".")} contains ${managedIndices.length} biner-managed ` +
        `entries — ambiguous; remove the duplicates by hand, then re-run`
    );
  }
  const [index] = managedIndices;
  try {
    if (op.kind === "remove-entry") {
      if (index !== undefined) {
        const removed = removeArrayElement(text, op.keyPath, index);
        if (removed === null) {
          throw new Error("could not locate the managed array element");
        }
        text = removed;
      }
    } else if (index === undefined) {
      // Append after the last existing entry.
      const edits = modify(text, [...op.keyPath, entries.length], op.entry, {
        ...FORMATTING,
        isArrayInsertion: true,
      });
      text = applyEdits(text, edits);
    } else if (!deepEqual(entries[index], op.entry)) {
      const edits = modify(text, [...op.keyPath, index], op.entry, FORMATTING);
      text = applyEdits(text, edits);
    }
  } catch (error) {
    return err(
      `${path}: cannot update entry at ${op.keyPath.join(".")} — existing structure ` +
        `conflicts (${error instanceof Error ? error.message : error}); refusing`
    );
  }
  return ok(text);
};

export interface AppliedJsonOps {
  readonly content: string;
  /** True when removing or replacing an unmarked field needs external ownership proof. */
  readonly requiresOwnershipProof: boolean;
}

const replacementNeedsProof = (
  op: Extract<JsonOp, { kind: "set" }>,
  current: unknown
): boolean => {
  const previous = getAtPath(
    isJsonValue(current) ? current : undefined,
    op.keyPath
  );
  return (
    op.requiresOwnershipProof === true &&
    previous !== undefined &&
    JSON.stringify(previous) !== JSON.stringify(op.value)
  );
};

const removeProperty = (
  text: string,
  keyPath: readonly (string | number)[]
): string => {
  const removed = removeObjectProperty(text, keyPath);
  if (removed === null) {
    throw new Error("could not locate the managed object property");
  }
  return removed;
};

/** Apply JSON operations and report whether a destructive op had an effect. */
export const applyJsonOpsDetailed = (
  existing: string | null,
  path: string,
  ops: readonly JsonOp[]
): Result<AppliedJsonOps> => {
  let text = existing ?? "{}\n";
  let requiresOwnershipProof = false;
  const parseErrors: ParseError[] = [];
  let current: unknown = parse(text, parseErrors, {
    allowTrailingComma: true,
  });
  if (parseErrors.length > 0) {
    return err(
      `${path}: existing file is not parseable JSON — biner will not guess at foreign ` +
        `content (fail closed). Fix or remove the file, then re-run.`
    );
  }
  const duplicate = findDuplicateKey(text);
  if (duplicate !== null) {
    return err(
      `${path}: existing file contains a duplicate key ${JSON.stringify(duplicate)} — ` +
        `ambiguous foreign content; biner refuses rather than guess. Deduplicate by hand, then re-run.`
    );
  }

  for (const op of ops) {
    if (op.kind === "set") {
      if (replacementNeedsProof(op, current)) {
        requiresOwnershipProof = true;
      }
      let edits;
      try {
        edits = modify(text, [...op.keyPath], op.value, FORMATTING);
      } catch (error) {
        return err(
          `${path}: cannot set ${op.keyPath.join(".")} — existing structure conflicts ` +
            `(${error instanceof Error ? error.message : error}); refusing`
        );
      }
      text = applyEdits(text, edits);
    } else if (op.kind === "ensure-entry" || op.kind === "remove-entry") {
      const updated = updateArray(text, path, op, current);
      if (!updated.ok) {
        return updated;
      }
      text = updated.value;
    } else {
      const currentValue = getAtPath(
        isJsonValue(current) ? current : undefined,
        op.keyPath
      );
      if (currentValue !== undefined) {
        try {
          text = removeProperty(text, op.keyPath);
          requiresOwnershipProof = true;
        } catch (error) {
          return err(
            `${path}: cannot remove ${op.keyPath.join(".")} — existing structure ` +
              `conflicts (${error instanceof Error ? error.message : error}); refusing`
          );
        }
      }
    }
    // Reparse so subsequent ops see this op's effect.
    const reErrors: ParseError[] = [];
    current = parse(text, reErrors, { allowTrailingComma: true });
    if (reErrors.length > 0) {
      return err(`${path}: internal error — edit produced unparseable JSON`);
    }
  }

  const preserveFinalNewline = existing === null || existing.endsWith("\n");
  if (preserveFinalNewline && !text.endsWith("\n")) {
    text += "\n";
  }
  return ok({ content: text, requiresOwnershipProof });
};

/**
 * Apply field-level ops to a shared JSON file. `existing` is the committed
 * file text, or null when the file does not exist yet.
 */
export const applyJsonOps = (
  existing: string | null,
  path: string,
  ops: readonly JsonOp[]
): Result<string> => {
  const applied = applyJsonOpsDetailed(existing, path, ops);
  return applied.ok ? ok(applied.value.content) : applied;
};
