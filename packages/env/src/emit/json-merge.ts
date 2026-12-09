/**
 * Surgical field-level edits on shared JSON files, delegated to
 * `@skillset/writer`'s `editJson`.
 *
 * Foreign content is preserved BYTE-EXACTLY outside the edited ranges —
 * comments, key order, and spacing remain untouched. A file that does not
 * parse or contains duplicate keys refuses (fail closed).
 */

import { editJson, type JsonEdit } from "@skillset/writer";

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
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

export interface AppliedJsonOps {
  readonly content: string;
  /** True when removing or replacing an unmarked field needs external ownership proof. */
  readonly requiresOwnershipProof: boolean;
}

const toWriterEdit = (op: JsonOp): JsonEdit => {
  switch (op.kind) {
    case "set": {
      return { kind: "set", path: op.keyPath, value: op.value };
    }
    case "remove": {
      return { kind: "remove", path: op.keyPath };
    }
    case "ensure-entry": {
      return {
        entry: op.entry,
        isOwned: (element) => isJsonValue(element) && op.isManaged(element),
        kind: "ensure-entry",
        path: op.keyPath,
      };
    }
    case "remove-entry": {
      return {
        isOwned: (element) => isJsonValue(element) && op.isManaged(element),
        kind: "remove-entry",
        path: op.keyPath,
      };
    }
    default: {
      const unhandled: never = op;
      throw new Error(`unknown json op ${JSON.stringify(unhandled)}`);
    }
  }
};

const formatWriterError = (
  path: string,
  error: string,
  op?: JsonOp
): string => {
  if (error === "the file is not valid JSON") {
    return (
      `${path}: existing file is not parseable JSON — biner will not guess at foreign ` +
      `content (fail closed). Fix or remove the file, then re-run.`
    );
  }
  const duplicatePrefix = "the file repeats the key ";
  if (error.startsWith(duplicatePrefix)) {
    const key = error.slice(duplicatePrefix.length);
    return (
      `${path}: existing file contains a duplicate key ${key} — ` +
      `ambiguous foreign content; biner refuses rather than guess. Deduplicate by hand, then re-run.`
    );
  }
  if (op !== undefined && error.includes("owned entries; expected at most one")) {
    const match = /(\d+) owned entries/u.exec(error);
    const count = match?.[1] ?? "multiple";
    return (
      `${path}: ${op.keyPath.join(".")} contains ${count} biner-managed ` +
      `entries — ambiguous; remove the duplicates by hand, then re-run`
    );
  }
  if (op !== undefined && error.startsWith(`cannot ${op.kind} `)) {
    return `${path}: ${error}; refusing`;
  }
  return `${path}: ${error}`;
};

/** Apply JSON operations and report whether a destructive op had an effect. */
export const applyJsonOpsDetailed = (
  existing: string | null,
  path: string,
  ops: readonly JsonOp[]
): Result<AppliedJsonOps> => {
  const initial = editJson(existing, []);
  if (!initial.ok) {
    return err(formatWriterError(path, initial.error));
  }

  let text = initial.text;
  let requiresOwnershipProof = false;

  for (const op of ops) {
    const next = editJson(text, [toWriterEdit(op)]);
    if (!next.ok) {
      return err(formatWriterError(path, next.error, op));
    }
    if (next.text !== text) {
      if (op.kind === "remove") {
        requiresOwnershipProof = true;
      } else if (op.kind === "set" && op.requiresOwnershipProof === true) {
        const probe = editJson(text, [{ kind: "remove", path: op.keyPath }]);
        if (probe.ok && probe.text !== text) {
          requiresOwnershipProof = true;
        }
      }
    }
    text = next.text;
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
