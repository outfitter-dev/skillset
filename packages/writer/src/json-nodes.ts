/**
 * Token-level helpers for the JSON editor. Removal deletes only the node and
 * the one separator comma it owns, so comments beside it stay where they are.
 */
import {
  createScanner,
  visit,
  type Node,
} from "jsonc-parser/lib/esm/main.js";

// jsonc-parser declares SyntaxKind as an ambient const enum, which cannot be
// imported under verbatimModuleSyntax.
const COMMA_TOKEN = 5;
const EOF_TOKEN = 17;

/**
 * A repeated key parses without error, but reading takes the last one and
 * editing the first. Either is a guess, so the editor refuses the file.
 */
export const findDuplicateKey = (text: string): string | undefined => {
  const scopes: (Set<string> | undefined)[] = [];
  let duplicate: string | undefined;
  visit(text, {
    onArrayBegin: () => {
      scopes.push(undefined);
    },
    onArrayEnd: () => {
      scopes.pop();
    },
    onObjectBegin: () => {
      scopes.push(new Set());
    },
    onObjectEnd: () => {
      scopes.pop();
    },
    onObjectProperty: (name) => {
      const scope = scopes.at(-1);
      if (scope === undefined) return;
      if (scope.has(name)) duplicate ??= name;
      scope.add(name);
    },
  });
  return duplicate;
};

const commasBetween = (text: string, start: number, end: number): number[] => {
  const offsets: number[] = [];
  const scanner = createScanner(text, false);
  for (let token = scanner.scan(); token !== EOF_TOKEN; token = scanner.scan()) {
    const offset = scanner.getTokenOffset();
    if (offset >= end) break;
    if (offset >= start && token === COMMA_TOKEN) offsets.push(offset);
  }
  return offsets;
};

interface Range {
  readonly offset: number;
  readonly length: number;
}

const without = (text: string, ranges: readonly Range[]): string =>
  ranges
    .toSorted((left, right) => right.offset - left.offset)
    .reduce((result, { length, offset }) => result.slice(0, offset) + result.slice(offset + length), text);

const comma = (offset: number | undefined): Range[] =>
  offset === undefined ? [] : [{ length: 1, offset }];

/** Removes an array element or an object property. */
export const removeNode = (text: string, node: Node): string | undefined => {
  const container = node.parent;
  const siblings = container?.children ?? [];
  const index = siblings.indexOf(node);
  if (container === undefined || index === -1) return undefined;
  const self = { length: node.length, offset: node.offset };
  const end = node.offset + node.length;
  const closing = container.offset + container.length - 1;
  const next = siblings[index + 1];
  if (next !== undefined) {
    const [separator] = commasBetween(text, end, next.offset);
    return separator === undefined ? undefined : without(text, [self, ...comma(separator)]);
  }
  const previous = siblings[index - 1];
  const [trailing] = commasBetween(text, end, closing);
  if (previous === undefined) return without(text, [self, ...comma(trailing)]);
  const separator = commasBetween(text, previous.offset + previous.length, node.offset).at(-1);
  return separator === undefined
    ? undefined
    : without(text, [self, ...comma(separator), ...comma(trailing)]);
};
