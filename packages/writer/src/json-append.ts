/**
 * Appends a property or array element after a last item that carries a
 * trailing comment on its line. jsonc-parser's `modify` inserts before that
 * comment, so the comment would end up describing the new item; here the comma
 * goes after the old item and the new item goes on its own line after the
 * comment.
 */
import { findNodeAtLocation, parseTree } from "jsonc-parser/lib/esm/main.js";

import type { JsonPath, JsonValue } from "./json";

const skipBlanks = (text: string, from: number): number => {
  let at = from;
  while (text[at] === " " || text[at] === "\t") at += 1;
  return at;
};

/** End of a comment that starts at `at` and closes on the same line. */
const commentEnd = (text: string, at: number): number | undefined => {
  if (text.startsWith("//", at)) {
    const newline = text.indexOf("\n", at);
    const end = newline === -1 ? text.length : newline;
    return text[end - 1] === "\r" ? end - 1 : end;
  }
  if (text.startsWith("/*", at)) {
    const close = text.indexOf("*/", at + 2);
    const newline = text.indexOf("\n", at);
    if (close !== -1 && (newline === -1 || close < newline)) return close + 2;
  }
  return undefined;
};

/**
 * The text with `value` appended at `path`, or undefined when `path` is not an
 * append after a commented last item (the caller then uses `modify`).
 */
export const appendAfterComment = (
  text: string,
  path: JsonPath,
  value: JsonValue
): string | undefined => {
  const key = path.at(-1);
  const root = parseTree(text, [], { allowTrailingComma: true });
  const container = root === undefined ? undefined : findNodeAtLocation(root, [...path.slice(0, -1)]);
  const last = container?.children?.at(-1);
  if (container === undefined || last === undefined || key === undefined) return undefined;
  const isObject = container.type === "object" && typeof key === "string";
  const isArray = container.type === "array" && key === container.children?.length;
  if (!isObject && !isArray) return undefined;
  if (isObject && container.children?.some((property) => property.children?.[0]?.value === key)) {
    return undefined;
  }
  const end = last.offset + last.length;
  let at = skipBlanks(text, end);
  const hasComma = text[at] === ",";
  if (hasComma) at = skipBlanks(text, at + 1);
  const close = commentEnd(text, at);
  if (close === undefined) return undefined;
  const lineStart = text.lastIndexOf("\n", last.offset - 1) + 1;
  const indent = text.slice(lineStart, last.offset);
  if (!/^[ \t]*$/.test(indent)) return undefined;
  const rendered = JSON.stringify(value, null, 2).replaceAll("\n", `\n${indent}`);
  const item = isObject ? `${JSON.stringify(key)}: ${rendered}` : rendered;
  return `${text.slice(0, end)}${hasComma ? "" : ","}${text.slice(end, close)}\n${indent}${item}${text.slice(close)}`;
};
