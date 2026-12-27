import { posix } from "node:path";

import { markdownCodeLiteralRanges } from "./markdown-link-context";

/**
 * Where an authored rule's relative links are anchored, and where one
 * rendering of it lands. Both are workspace-relative POSIX directories; `""`
 * and `"."` both mean the repository root.
 */
export interface RuleLinkBase {
  readonly scopeDir: string;
  readonly outputDir: string;
}

// `](destination "optional title")`: matching on `](` also reaches the outer
// target of a link whose text holds an image, as in `[![badge](a.svg)](b.md)`.
// Destinations may hold one level of balanced parentheses, as grouping folders
// like `skills/(maintenance)/` do.
const INLINE_DESTINATION = /\]\(([ \t]*)((?:[^\s()<>]|\([^\s()<>]*\))+)((?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*\))/g;
// `[label]: destination` reference definitions; `[^1]:` footnotes are not links.
const REFERENCE_DEFINITION = /^( {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*)([^\s<>]+)/gm;

/**
 * Rebase relative Markdown link targets in a rule body for one destination.
 *
 * Authors write a rule's relative links as seen from the directory the rule
 * applies to: the repository root for `RULES.md`, `apps/` for
 * `rules/apps/*.md`. That is where its `AGENTS.md` lands, so that projection is
 * unchanged. Every other destination (`.claude/CLAUDE.md`, `.claude/rules/`,
 * `.cursor/rules/`) sits at a different depth and gets the same targets
 * re-expressed relative to itself. Inline links (with or without a title) and
 * reference definitions are rebased; URLs, anchors, absolute paths,
 * angle-bracket targets, template references, and anything inside code are
 * left alone.
 */
export function rebaseRuleLinks(body: string, base: RuleLinkBase): string {
  const scopeDir = normalizeDir(base.scopeDir);
  const outputDir = normalizeDir(base.outputDir);
  if (scopeDir === outputDir) return body;

  return rewriteMarkdownLinkTargets(body, (target) => rebaseTarget(target, scopeDir, outputDir));
}

/**
 * Replace link targets the inline and reference-definition grammar above
 * recognizes, outside code. `rewrite` returns `undefined` to keep a target as
 * written. Nothing else in the body changes.
 */
export function rewriteMarkdownLinkTargets(body: string, rewrite: (target: string) => string | undefined): string {
  const codeRanges = markdownCodeLiteralRanges(body);
  const inCode = (index: number): boolean =>
    codeRanges.some(([start, end]) => index >= start && index < end);

  const inlineRebased = body.replaceAll(
    INLINE_DESTINATION,
    (match, space: string, target: string, rest: string, offset: number) => {
      if (inCode(offset)) return match;
      const rebased = rewrite(target);
      return rebased === undefined ? match : `](${space}${rebased}${rest}`;
    }
  );
  // Inline rebasing shifts offsets, so code ranges are recomputed for the
  // reference-definition pass.
  const definitionRanges = markdownCodeLiteralRanges(inlineRebased);
  return inlineRebased.replaceAll(
    REFERENCE_DEFINITION,
    (match, prefix: string, target: string, offset: number) => {
      if (definitionRanges.some(([start, end]) => offset >= start && offset < end)) return match;
      const rebased = rewrite(target);
      return rebased === undefined ? match : `${prefix}${rebased}`;
    }
  );
}

/** The targets of the reference definitions `rewriteMarkdownLinkTargets` recognizes, code included. */
export function referenceDefinitionTargets(body: string): readonly string[] {
  return [...body.matchAll(REFERENCE_DEFINITION)].flatMap(([, , target]) => (target === undefined ? [] : [target]));
}

function rebaseTarget(target: string, scopeDir: string, outputDir: string): string | undefined {
  if (!isRelativeLinkTarget(target)) return undefined;
  const suffixIndex = target.search(/[?#]/u);
  const path = suffixIndex === -1 ? target : target.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : target.slice(suffixIndex);
  if (path.length === 0) return undefined;
  // The author's path is already a valid destination; only the directory
  // names Skillset adds need encoding.
  const rebased = posix.relative(encodeLinkPath(outputDir), posix.join(encodeLinkPath(scopeDir), path));
  return `${rebased.length === 0 ? "." : rebased}${suffix}`;
}

/**
 * Percent-encode the characters a literal scope or output directory name can
 * hold that would break a bare Markdown destination: `%`, whitespace, `#`,
 * `?`, and parentheses that are not balanced within their segment.
 */
export function encodeLinkPath(directory: string): string {
  return directory
    .split("/")
    .map((segment) => {
      const encoded = segment.replaceAll(/[%\s#?]/gu, (char) => encodeURIComponent(char));
      return hasBalancedParentheses(encoded)
        ? encoded
        : encoded.replaceAll("(", "%28").replaceAll(")", "%29");
    })
    .join("/");
}

function hasBalancedParentheses(segment: string): boolean {
  let depth = 0;
  for (const char of segment) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

export function isRelativeLinkTarget(target: string): boolean {
  if (target.startsWith("#") || target.startsWith("/") || target.startsWith("?")) return false;
  if (target.includes("{{")) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(target);
}

function normalizeDir(directory: string): string {
  const normalized = posix.normalize(directory.replaceAll("\\", "/"));
  return normalized === "." ? "" : normalized.replace(/\/$/u, "");
}
