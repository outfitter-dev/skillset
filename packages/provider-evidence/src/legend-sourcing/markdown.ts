/**
 * Reads the tables in a Markdown document written for people. Each table is
 * returned with the headings it sits under, so a reader can ask for "the
 * table under Hook Events" instead of counting lines. Fenced blocks are
 * skipped. Cell text is returned as written, with escaped pipes restored.
 */

export interface MarkdownTable {
  /** The headings the table sits under, outermost first. */
  readonly headings: readonly string[];
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const ESCAPED_PIPE = "\u0000";

const cells = (line: string): string[] | undefined => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return undefined;
  const inner = trimmed
    .replaceAll("\\|", ESCAPED_PIPE)
    .replace(/^\|/, "")
    .replace(/\|$/, "");
  return inner
    .split("|")
    .map((cell) => cell.replaceAll(ESCAPED_PIPE, "|").trim());
};

export const markdownTables = (markdown: string): MarkdownTable[] => {
  const lines = markdown.split(/\r?\n/);
  const tables: MarkdownTable[] = [];
  const path: { level: number; text: string }[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const fenced = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (fenced !== undefined && fenced.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fenced !== undefined) {
      fence = fenced;
      continue;
    }
    const [, marks, text] = HEADING.exec(line) ?? [];
    if (marks !== undefined && text !== undefined) {
      while ((path.at(-1)?.level ?? 0) >= marks.length) path.pop();
      path.push({ level: marks.length, text });
      continue;
    }
    const header = cells(line);
    if (header === undefined || !DIVIDER.test(lines[index + 1] ?? "")) continue;
    const rows: string[][] = [];
    index += 2;
    for (; index < lines.length; index += 1) {
      const row = cells(lines[index] ?? "");
      if (row === undefined) break;
      if (row.length !== header.length) {
        throw new Error(
          `markdown: a table row under "${path.at(-1)?.text ?? ""}" has ${row.length} cells, its header has ${header.length}`
        );
      }
      rows.push(row);
    }
    index -= 1;
    tables.push({ header, headings: path.map(({ text }) => text), rows });
  }
  return tables;
};

/** The text of every code span in a cell, in order. */
export const codeSpans = (cell: string): string[] =>
  [...cell.matchAll(/`([^`]+)`/g)].flatMap(([, text]) =>
    text === undefined ? [] : [text]
  );
