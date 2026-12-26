import { escapeTerminalText } from "@skillset/core/internal/workspace-transaction-leftover";

/** One line of text with each control and formatting character spelled out. A line break and the space around it become one space. */
export const printableLine = (value: string): string => escapeTerminalText(value.replaceAll(/\s*[\r\n\u2028\u2029]\s*/gu, " "));

/**
 * A report with every text in it safe to print. A name or a message in a draft
 * or a package is whatever its author wrote, so it could otherwise move the
 * cursor, or pass for a line of the command's own. The JSON output is not
 * changed, because JSON escapes what it carries.
 */
export function printable<Value>(value: Value): Value {
  const visit = (one: unknown): unknown => {
    if (typeof one === "string") return printableLine(one);
    if (Array.isArray(one)) return one.map(visit);
    if (typeof one !== "object" || one === null) return one;
    return Object.fromEntries(Object.entries(one).map(([key, item]) => [key, visit(item)]));
  };
  return visit(value) as Value;
}
