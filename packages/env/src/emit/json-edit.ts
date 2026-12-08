import {
  createScanner,
  findNodeAtLocation,
  parseTree,
  visit,
} from "jsonc-parser/lib/esm/main.js";
import type { Node } from "jsonc-parser/lib/esm/main.js";

import type { JsonValue } from "./types";

// jsonc-parser exposes SyntaxKind as an ambient const enum, which cannot be
// imported with this repo's verbatimModuleSyntax setting.
const JSONC_COMMA_TOKEN = 5;
const JSONC_EOF_TOKEN = 17;

/**
 * Duplicate keys parse without error but split semantics between read
 * (last occurrence wins) and edit (first occurrence is edited) — a recipe
 * for silent mangling. Any duplicate is ambiguous foreign content: refuse.
 */
export const findDuplicateKey = (text: string): string | null => {
  const stack: (Set<string> | null)[] = [];
  let duplicate: string | null = null;
  visit(text, {
    onArrayBegin: () => {
      stack.push(null);
    },
    onArrayEnd: () => {
      stack.pop();
    },
    onObjectBegin: () => {
      stack.push(new Set());
    },
    onObjectEnd: () => {
      stack.pop();
    },
    onObjectProperty: (name) => {
      const scope = stack.at(-1);
      if (scope instanceof Set) {
        if (scope.has(name) && duplicate === null) {
          duplicate = name;
        }
        scope.add(name);
      }
    },
  });
  return duplicate;
};

export const deepEqual = (a: JsonValue, b: JsonValue): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const getAtPath = (
  root: JsonValue | undefined,
  keyPath: readonly (string | number)[]
): JsonValue | undefined => {
  let node: JsonValue | undefined = root;
  for (const key of keyPath) {
    if (node === undefined || node === null || typeof node !== "object") {
      return undefined;
    }
    if (typeof key === "number") {
      if (!Array.isArray(node)) {
        return undefined;
      }
      node = node[key];
    } else {
      if (Array.isArray(node)) {
        return undefined;
      }
      node = Object.getOwnPropertyDescriptor(node, key)?.value;
    }
  }
  return node;
};

const removeChild = (
  text: string,
  container: Node,
  index: number
): string | null => {
  const entries = container.children ?? [];
  const node = entries[index];
  if (node === undefined) {
    return null;
  }
  const commaTokens = (start: number, end: number): readonly number[] => {
    const offsets: number[] = [];
    const scanner = createScanner(text, false);
    for (
      let token = scanner.scan();
      token !== JSONC_EOF_TOKEN;
      token = scanner.scan()
    ) {
      const offset = scanner.getTokenOffset();
      if (offset >= end) {
        break;
      }
      if (offset >= start && token === JSONC_COMMA_TOKEN) {
        offsets.push(offset);
      }
    }
    return offsets;
  };
  const removeRanges = (
    ranges: readonly { readonly offset: number; readonly length: number }[]
  ): string => {
    let result = text;
    for (const range of [...ranges].toSorted((a, b) => b.offset - a.offset)) {
      result =
        result.slice(0, range.offset) +
        result.slice(range.offset + range.length);
    }
    return result;
  };
  const next = entries[index + 1];
  if (next !== undefined) {
    const commas = commaTokens(node.offset + node.length, next.offset);
    const [comma] = commas;
    if (comma === undefined) {
      return null;
    }
    return removeRanges([
      { length: node.length, offset: node.offset },
      { length: 1, offset: comma },
    ]);
  }
  const previous = entries[index - 1];
  if (previous !== undefined) {
    const commas = commaTokens(previous.offset + previous.length, node.offset);
    const comma = commas.at(-1);
    if (comma === undefined) {
      return null;
    }
    const [trailing] = commaTokens(
      node.offset + node.length,
      container.offset + container.length - 1
    );
    return removeRanges([
      { length: node.length, offset: node.offset },
      { length: 1, offset: comma },
      ...(trailing === undefined
        ? []
        : [
            {
              length: 1,
              offset: trailing,
            },
          ]),
    ]);
  }
  const [trailing] = commaTokens(
    node.offset + node.length,
    container.offset + container.length - 1
  );
  return removeRanges([
    { length: node.length, offset: node.offset },
    ...(trailing === undefined ? [] : [{ length: 1, offset: trailing }]),
  ]);
};

export const removeArrayElement = (
  text: string,
  keyPath: readonly (string | number)[],
  index: number
): string | null => {
  const root = parseTree(text, [], { allowTrailingComma: true });
  const array = root && findNodeAtLocation(root, [...keyPath]);
  return array?.type === "array" ? removeChild(text, array, index) : null;
};

/** Remove only the property and separator tokens, preserving adjacent comments. */
export const removeObjectProperty = (
  text: string,
  keyPath: readonly (string | number)[]
): string | null => {
  const root = parseTree(text, [], { allowTrailingComma: true });
  const property = root && findNodeAtLocation(root, [...keyPath])?.parent;
  const object = property?.parent;
  if (property?.type !== "property" || object?.type !== "object") {
    return null;
  }
  return removeChild(text, object, object.children?.indexOf(property) ?? -1);
};
