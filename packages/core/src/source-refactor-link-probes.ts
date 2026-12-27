/* eslint-disable func-style, no-use-before-define -- The fast reading comes first and the reading it must agree with after it. */

import { Parser } from "commonmark";

import { referenceDefinitionTargets, rewriteMarkdownLinkTargets } from "./rule-links";

/** The Markdown parser the build reads links with. A test passes its own to count the parses. */
export type MarkdownParse = (body: string) => ReturnType<Parser["parse"]>;
const parseMarkdownBody: MarkdownParse = (body) => new Parser().parse(body);

export interface VerifiedLinks {
  /** For each match that has a replacement, in the order the link rewriter meets them, whether the parser reads it as a link. */
  readonly links: readonly boolean[];
  /** The body with each match the parser reads as a link replaced by what `replacement` returns. */
  readonly rewrite: (replacement: (target: string, rewritten: string) => string) => string;
}

/**
 * The link rewriter finds destinations by pattern, outside code. Text it
 * matches is not always a link: an escaped bracket, an HTML comment and an
 * HTML block hold the same characters. Only a match the Markdown parser reads
 * as a link, an image or a reference definition is rewritten. The rest is
 * left as written.
 *
 * Each match gets a numbered probe destination and the document is parsed
 * once. A probe replaces the text of a destination, so one probe could change
 * how another match is read. The reading is therefore checked against the
 * document as it will be written: the matches read as links probed beside the
 * others as written, and the others probed beside the links as rewritten. If
 * either check disagrees, every match is tried alone, one parse for each.
 */
export function verifiedLinks(body: string, next: (target: string) => string | undefined, parse: MarkdownParse = parseMarkdownBody): VerifiedLinks {
  let probe = "skillsetrefactorprobe";
  while (body.includes(probe)) probe = `x${probe}`;
  // The closing letter keeps probe 1 from being the start of probe 10.
  const numbered = (index: number): string => `${probe}${index}e`;
  const each = (choose: (index: number, target: string, rewritten: string) => string | undefined): string => {
    let index = 0;
    return rewriteMarkdownLinkTargets(body, (target) => {
      const rewritten = next(target);
      return rewritten === undefined ? undefined : choose(index++, target, rewritten);
    });
  };
  let matches = 0;
  each(() => {
    matches += 1;
    return undefined;
  });
  const all = Array.from({ length: matches }, (_, index) => index);
  const together = (): readonly boolean[] | undefined => {
    const links = readProbes(parse, each(numbered), all.map(numbered));
    if (links.every(Boolean)) return links;
    const beside = readProbes(parse, each((index) => (links[index] === true ? numbered(index) : undefined)), all.map(numbered));
    const rewritten = readProbes(parse, each((index, _, to) => (links[index] === true ? to : numbered(index))), all.map(numbered));
    return all.every((index) => (links[index] === true ? beside[index] === true : rewritten[index] === false)) ? links : undefined;
  };
  const isLink = matches === 0 ? [] : (together() ?? all.map((wanted) => readProbes(parse, each((index) => (index === wanted ? probe : undefined)), [probe])[0] === true));
  return { links: isLink, rewrite: (replacement) => each((index, target, rewritten) => (isLink[index] === true ? replacement(target, rewritten) : undefined)) };
}

/**
 * Whether the parser reads each probe as a destination: of a link or an
 * image, or of a reference definition, which it takes out of the document
 * whether or not a link uses it. Anywhere else a probe is left in a node's
 * text or title, or sits in the title of a definition no link uses.
 */
function readProbes(parse: MarkdownParse, body: string, probes: readonly string[]): readonly boolean[] {
  const destinations = new Set<string>();
  const literals: string[] = [];
  const walker = parse(body).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering) continue;
    const { destination, literal, title, type } = event.node;
    if ((type === "link" || type === "image") && typeof destination === "string") destinations.add(destination);
    for (const text of [literal, title]) if (typeof text === "string") literals.push(text);
  }
  const text = literals.join("\n");
  const defined = new Set(referenceDefinitionTargets(body));
  return probes.map((probe) => destinations.has(probe) || (defined.has(probe) && !text.includes(probe)));
}
