import { Parser, type Node } from "commonmark";
import type { LintHeading } from "@skillset/schema";

/**
 * The headings of a Markdown document, as the parser reads them. Only a
 * heading of the document itself counts: one inside a code block is text, and
 * one inside a quote or a list item belongs to what it quotes or lists.
 * `firstLine` is the file line of the text's first line.
 */
export function markdownHeadings(markdown: string, firstLine = 1): readonly LintHeading[] {
  const headings: LintHeading[] = [];
  for (let node = new Parser().parse(markdown).firstChild; node !== null; node = node.next) {
    if (node.type !== "heading") continue;
    headings.push({ level: node.level, line: node.sourcepos[0][0] + firstLine - 1, text: textOf(node).trim() });
  }
  return headings;
}

/** The text a reader sees: literal text and inline code, without emphasis or link markup. */
function textOf(heading: Node): string {
  let text = "";
  const walker = heading.walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering) continue;
    if (event.node.type === "text" || event.node.type === "code") text += event.node.literal ?? "";
    else if (event.node.type === "softbreak" || event.node.type === "linebreak") text += " ";
  }
  return text;
}
