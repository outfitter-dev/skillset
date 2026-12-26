/**
 * Edits keys inside a JSON or JSONC file that other people also edit. Every
 * byte outside the edited ranges is kept: comments, key order, spacing. A file
 * that does not parse, or that repeats a key, is refused rather than guessed at.
 */
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parseTree,
  type Node,
  type ParseError,
} from "jsonc-parser/lib/esm/main.js";

import { appendAfterComment } from "./json-append";
import { findDuplicateKey, removeNode } from "./json-nodes";

export type JsonValue =
  | boolean
  | number
  | string
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonPath = readonly (number | string)[];

export type JsonEdit =
  /** Sets the value at `path`, creating parent objects as needed. */
  | { readonly kind: "set"; readonly path: JsonPath; readonly value: JsonValue }
  /** Removes the property or element at `path`; a missing one is left alone. */
  | { readonly kind: "remove"; readonly path: JsonPath }
  /**
   * Keeps exactly one element of the array at `path` that `isOwned` accepts,
   * equal to `entry`: replaces it, or appends it when there is none.
   */
  | {
      readonly kind: "ensure-entry";
      readonly path: JsonPath;
      readonly entry: JsonValue;
      readonly isOwned: (element: unknown) => boolean;
    }
  /** Removes the one element of the array at `path` that `isOwned` accepts. */
  | {
      readonly kind: "remove-entry";
      readonly path: JsonPath;
      readonly isOwned: (element: unknown) => boolean;
    };

export type EditResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string };

const FORMATTING = {
  formattingOptions: { eol: "\n", insertSpaces: true, tabSize: 2 },
};

/**
 * The plain value of a parsed node. Every key becomes an own property; plain
 * assignment, as in jsonc-parser's `parse`, sets the prototype for `__proto__`.
 */
const nodeValue = (node: Node | undefined): unknown => {
  if (node?.type === "array") return (node.children ?? []).map(nodeValue);
  if (node?.type !== "object") return node?.value;
  const value: object = {};
  for (const property of node.children ?? []) {
    const [key, child] = property.children ?? [];
    Object.defineProperty(value, String(key?.value), {
      configurable: true,
      enumerable: true,
      value: nodeValue(child),
      writable: true,
    });
  }
  return value;
};

const readValue = (text: string): { value: unknown } | { error: string } => {
  const errors: ParseError[] = [];
  const value = nodeValue(parseTree(text, errors, { allowTrailingComma: true }));
  if (errors.length > 0) return { error: "the file is not valid JSON" };
  const duplicate = findDuplicateKey(text);
  if (duplicate !== undefined) {
    return { error: `the file repeats the key ${JSON.stringify(duplicate)}` };
  }
  return { value };
};

const valueAt = (root: unknown, path: JsonPath): unknown => {
  let node = root;
  for (const key of path) {
    if (typeof node !== "object" || node === null) return undefined;
    if (typeof key === "number") {
      node = Array.isArray(node) ? node[key] : undefined;
    } else {
      node = Array.isArray(node)
        ? undefined
        : Object.getOwnPropertyDescriptor(node, key)?.value;
    }
  }
  return node;
};

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const setAt = (text: string, path: JsonPath, value: JsonValue, insert = false): string => {
  const result =
    appendAfterComment(text, path, value) ??
    applyEdits(text, modify(text, [...path], value, { ...FORMATTING, isArrayInsertion: insert }));
  // `modify` moves an index past the end of an array, or into a new array, to
  // the next free slot. A value that did not land at `path` is refused.
  const landed = readValue(result);
  if (!("error" in landed) && !same(valueAt(landed.value, path), value)) {
    throw new Error("the path names an array index beyond the next free slot");
  }
  return result;
};

const removeAt = (text: string, path: JsonPath): string => {
  const root = parseTree(text, [], { allowTrailingComma: true });
  const node = root === undefined ? undefined : findNodeAtLocation(root, [...path]);
  const target = node?.parent?.type === "property" ? node.parent : node;
  const removed = target === undefined ? undefined : removeNode(text, target);
  if (removed === undefined) throw new Error(`cannot find ${path.join(".")}`);
  return removed;
};

const ownedIndex = (array: unknown, edit: { isOwned: (element: unknown) => boolean }): number | undefined => {
  if (array === undefined) return undefined;
  if (!Array.isArray(array)) throw new Error("expected an array");
  const indexes = array.flatMap((element, index) => (edit.isOwned(element) ? [index] : []));
  if (indexes.length > 1) throw new Error(`${indexes.length} owned entries; expected at most one`);
  return indexes[0];
};

const applyOne = (text: string, current: unknown, edit: JsonEdit): string => {
  const existing = valueAt(current, edit.path);
  switch (edit.kind) {
    case "set": {
      return same(existing, edit.value) ? text : setAt(text, edit.path, edit.value);
    }
    case "remove": {
      return existing === undefined ? text : removeAt(text, edit.path);
    }
    case "ensure-entry": {
      const index = ownedIndex(existing, edit);
      if (index === undefined) {
        const length = Array.isArray(existing) ? existing.length : 0;
        return setAt(text, [...edit.path, length], edit.entry, true);
      }
      return same(Array.isArray(existing) ? existing[index] : undefined, edit.entry)
        ? text
        : setAt(text, [...edit.path, index], edit.entry);
    }
    case "remove-entry": {
      const index = ownedIndex(existing, edit);
      return index === undefined ? text : removeAt(text, [...edit.path, index]);
    }
    default: {
      const unhandled: never = edit;
      throw new Error(`unknown edit ${JSON.stringify(unhandled)}`);
    }
  }
};

/**
 * Applies `edits` in order to `text`, or to an empty object when the file does
 * not exist yet (`text` is null). A trailing newline is kept or added.
 */
export const editJson = (text: string | null, edits: readonly JsonEdit[]): EditResult => {
  let result = text ?? "{}\n";
  const initial = readValue(result);
  if ("error" in initial) return { error: initial.error, ok: false };
  let current = initial.value;
  for (const edit of edits) {
    try {
      result = applyOne(result, current, edit);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { error: `cannot ${edit.kind} ${edit.path.join(".")}: ${reason}`, ok: false };
    }
    const next = readValue(result);
    if ("error" in next) return { error: "an edit produced invalid JSON", ok: false };
    current = next.value;
  }
  if ((text === null || text.endsWith("\n")) && !result.endsWith("\n")) result += "\n";
  return { ok: true, text: result };
};
