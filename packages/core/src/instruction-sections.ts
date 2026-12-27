/** One tagged rule section of a generated `AGENTS.md`, as `render-rules.ts` writes it. */
export interface InstructionSection {
  readonly appliesTo: string;
  readonly body: string;
  /** Text between the previous section, or the front page, and this one. */
  readonly leading: string;
  readonly source: string;
  readonly tagName: string;
}

export interface InstructionSections {
  /** Everything before the first section. */
  readonly frontPage: string;
  readonly sections: readonly InstructionSection[];
  /** Everything after the last section. */
  readonly trailing: string;
}

const OPENING_TAG = /^<([a-z_][a-z0-9_]*)$/u;
const SOURCE_ATTRIBUTE = /^ {2}source="([^"]*)"$/u;
const APPLIES_TO_ATTRIBUTE = /^ {2}applies_to="([^"]*)" >$/u;

/**
 * Split a generated `AGENTS.md` at its canonical section tags.
 *
 * A section starts only at the exact three-line opening tag and ends at the
 * first line holding its own closing tag, which the renderer keeps out of rule
 * bodies. An opening tag that was edited, or that lost its closing tag, is not
 * a section: its lines stay in the surrounding text so a caller can see that
 * something outside the sections changed. `isRuleSource` and the fence check
 * keep an example tag in authored prose from being read as a section.
 */
export function parseInstructionSections(
  text: string,
  isRuleSource: (source: string) => boolean = () => true
): InstructionSections {
  const lines = text.replaceAll(/\r\n?/gu, "\n").split("\n");
  const sections: InstructionSection[] = [];
  let frontPage = "";
  let outsideStart = 0;
  let index = 0;
  while (index < lines.length) {
    const fenceEnd = closingFence(lines, index);
    if (fenceEnd !== undefined) {
      index = fenceEnd + 1;
      continue;
    }
    const opening = readOpeningTag(lines, index);
    const end = opening === undefined || !isRuleSource(opening.source)
      ? -1
      : lines.indexOf(`</${opening.tagName}>`, index + 3);
    if (opening === undefined || end === -1) {
      index += 1;
      continue;
    }
    const outside = lines.slice(outsideStart, index).join("\n");
    if (sections.length === 0) frontPage = outside;
    sections.push({
      ...opening,
      body: trimBlankEdges(lines.slice(index + 3, end).join("\n")),
      leading: sections.length === 0 ? "" : trimBlankEdges(outside),
    });
    index = end + 1;
    outsideStart = index;
  }
  const rest = lines.slice(outsideStart).join("\n");
  return sections.length === 0
    ? { frontPage: rest, sections, trailing: "" }
    : { frontPage, sections, trailing: trimBlankEdges(rest) };
}

/** The trimming the rule renderer applies to an authored body. */
export function trimBlankEdges(text: string): string {
  return text.replaceAll(/\r\n?/gu, "\n").replace(/^\n+/u, "").trimEnd();
}

/** The line that closes the code fence opening at `index`, or `undefined` when none does. */
function closingFence(lines: readonly string[], index: number): number | undefined {
  const fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u.exec(lines[index] ?? "")?.[1];
  if (fence === undefined) return undefined;
  const end = lines.findIndex((line, candidate) => {
    const closing = candidate > index ? /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1] : undefined;
    return closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length;
  });
  return end === -1 ? undefined : end;
}

function readOpeningTag(
  lines: readonly string[],
  index: number
): Pick<InstructionSection, "appliesTo" | "source" | "tagName"> | undefined {
  const tagName = OPENING_TAG.exec(lines[index] ?? "")?.[1];
  const source = SOURCE_ATTRIBUTE.exec(lines[index + 1] ?? "")?.[1];
  const appliesTo = APPLIES_TO_ATTRIBUTE.exec(lines[index + 2] ?? "")?.[1];
  if (tagName === undefined || source === undefined || appliesTo === undefined) return undefined;
  return { appliesTo: unescapeXmlAttribute(appliesTo), source: unescapeXmlAttribute(source), tagName };
}

/** The inverse of the renderer's attribute escaping; `&amp;` goes last. */
function unescapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}
