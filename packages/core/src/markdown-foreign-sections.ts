// A closing section tag looks like a retired path. Only an exact, local pair
// establishes that it belongs to the other template language. Its body stays
// visible to Skillset (including unresolved references and missing variables).
const opener =
  /^[#^](?<name>[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*)(?:\s[^{}]*)?$/u;

const sectionName = (body: string): string | undefined =>
  body === "#." || body === "^." ? "." : opener.exec(body)?.groups?.name;

interface Section {
  alternate?: number;
  readonly name: string;
  readonly start: number;
}

// Escaped text cannot pair with an active tag. Backslashes are kept verbatim.
const escaped = (content: string, start: number): boolean => {
  let count = 0;
  while (content[start - count - 1] === "\\") {
    count += 1;
  }
  return count % 2 === 1;
};

export const markdownSectionDelimiters = (
  content: string,
  codeRanges: readonly (readonly [number, number])[]
): ReadonlySet<number> => {
  const delimiters = new Set<number>();
  const active: Section[] = [];
  const literal: Section[] = [];
  let range = 0;
  let cursor = 0;
  // Advance past a whole expression at a time. An opener inside an unrelated
  // expression is not a section, and unmatched braces must not rescan the tail.
  while (cursor < content.length) {
    const start = content.indexOf("{{", cursor);
    if (start === -1) {
      break;
    }
    let code = codeRanges[range];
    while (code && code[1] <= start) {
      range += 1;
      code = codeRanges[range];
    }
    if (code && code[0] <= start) {
      [, cursor] = code;
      continue;
    }
    const end = content.indexOf("}}", start + 2);
    if (end === -1) {
      break;
    }
    cursor = end + 2;
    // Strip Handlebars whitespace control only for pairing. No source bytes
    // are rewritten, and a literal example cannot hide an active closer.
    const body = content
      .slice(start + 2, end)
      .replaceAll(/^~|~$/gu, "")
      .trim();
    const sections = escaped(content, start) ? literal : active;
    const name = sectionName(body);
    if (name) {
      sections.push({ name, start });
      continue;
    }
    const section = sections.at(-1);
    if (section && (body === "else" || body === "^")) {
      section.alternate ??= start;
    }
    if (section && body.startsWith("/") && body.slice(1) === section.name) {
      sections.pop();
      delimiters.add(section.start);
      if (section.alternate !== undefined) {
        delimiters.add(section.alternate);
      }
      delimiters.add(start);
    }
  }
  return delimiters;
};
