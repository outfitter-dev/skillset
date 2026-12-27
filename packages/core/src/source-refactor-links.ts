/* eslint-disable func-style, no-use-before-define -- Links are rewritten first and then read back the way the build reads them. */
/* eslint-disable unicorn/import-style -- Named path helpers keep link resolution concise. */

import { Parser } from "commonmark";
import { dirname, relative, resolve } from "node:path";

import { isPathInside } from "./path";
import { localDestination } from "./rendered-markdown-links";
import { encodeLinkPath, isRelativeLinkTarget, rewriteMarkdownLinkTargets } from "./rule-links";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import type { SourceRefactorLinkRewrite, SourceRefactorRefusal } from "./source-refactor-types";
import { display, toPosix } from "./source-rename-paths";

/** A complete frontmatter header, matched as the build matches one before it reads links. */
const HEADER = /^\uFEFF?---\r?\n(?:[^\r\n]*\r?\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;

/** One Markdown document of the plan: where it is, where it goes, and its text. */
export interface RefactorLinkDocument {
  readonly from: string;
  /** False for text that is a body already, such as the part of a `SKILL.md` a fold moves. */
  readonly hasHeader: boolean;
  readonly text: string;
  /** The same as `from` for a document the plan leaves where it is. */
  readonly to: string;
}

export interface RefactorLinks {
  readonly refusals: readonly SourceRefactorRefusal[];
  /** Text with each rewritten destination taken out, so a later scan for plain mentions does not count a link twice. */
  readonly residues: ReadonlyMap<string, string>;
  readonly rewrites: readonly SourceRefactorLinkRewrite[];
  /** Rewritten text by the path the document is read from. Only documents that changed are listed. */
  readonly texts: ReadonlyMap<string, string>;
}

/**
 * Rewrite Markdown link destinations that resolve exactly to a file the plan
 * moves, in the documents it moves. A destination is rewritten only when the
 * Markdown parser the build uses reads it as a link to that file. Every other
 * link that the move would break is refused by name: the planner does not
 * guess where it should point.
 */
export function planRefactorLinks(
  rootPath: string,
  endpoints: RefactorEndpoints,
  moved: readonly RefactorLinkDocument[],
  staying: readonly RefactorLinkDocument[]
): RefactorLinks {
  const mapped = new Map(endpoints.files.map(({ from, to }) => [from, to]));
  const movedRoot = endpoints.operation === "fold" ? endpoints.skillDir : endpoints.companionRoot;
  const hostDir = dirname(endpoints.host.sourcePath);
  const refusals: SourceRefactorRefusal[] = [];
  const residues = new Map<string, string>();
  const rewrites: SourceRefactorLinkRewrite[] = [];
  const texts = new Map<string, string>();
  const resources = sharedResources(endpoints);
  /** Where a linked file is after the plan: a file the plan moves, or the destination's own copy of a resource both skills declare. */
  const landing = (resolved: string): string | undefined => mapped.get(resolved) ?? resources.landing(resolved);
  const refuse = (message: string): void => {
    refusals.push({ code: "link", message });
  };

  for (const { from, hasHeader, text, to } of moved) {
    const head = hasHeader ? (HEADER.exec(text)?.[0] ?? "") : "";
    const body = text.slice(head.length);
    const shown = display(rootPath, from);
    const before = destinations(body);
    const linked = new Set(before.flatMap((raw) => {
      const local = localDestination(raw);
      return local === undefined ? [] : [resolve(dirname(from), local)];
    }));
    const next = (target: string): string | undefined => {
      if (!isRelativeLinkTarget(target)) return undefined;
      const [path, suffix] = splitSuffix(target);
      const local = localDestination(path);
      if (local === undefined) return undefined;
      const resolved = resolve(dirname(from), local);
      const destination = landing(resolved);
      if (destination === undefined || !linked.has(resolved)) return undefined;
      const plain = encodeLinkPath(toPosix(relative(dirname(to), destination)));
      // A destination written with `./` keeps it, so an extract gives back what a fold was given.
      const rewritten = `${path.startsWith("./") && !plain.startsWith(".") ? "./" : ""}${plain}${suffix}`;
      return rewritten === target ? undefined : rewritten;
    };
    const verified = verifiedLinks(body, next);
    const rewrittenBody = verified.rewrite((target, rewritten) => {
      rewrites.push({ from: target, path: display(rootPath, to), to: rewritten });
      return rewritten;
    });
    residues.set(from, verified.rewrite(() => ""));
    if (rewrittenBody !== body) texts.set(from, `${head}${rewrittenBody}`);

    const after = destinations(rewrittenBody);
    for (const [index, raw] of before.entries()) {
      const local = localDestination(raw);
      if (local === undefined) continue;
      const resolved = resolve(dirname(from), local);
      const destination = landing(resolved);
      const undeclared = destination === undefined ? resources.undeclared(resolved) : undefined;
      if (undeclared !== undefined) {
        refuse(`${shown} links to ${JSON.stringify(raw)}, a resource ${endpoints.skillSelector} declares at ${undeclared}; ${endpoints.hostSelector} does not declare the same file at the same place, so the link would name nothing after the fold. Declare the resource on the destination, or remove the link first`);
      } else if (destination !== undefined) {
        const landed = localDestination(after[index] ?? "");
        if (landed === undefined || resolve(dirname(to), landed) !== destination) {
          refuse(`${shown} links to ${JSON.stringify(raw)}, a file the plan moves, in a form the planner does not rewrite; write it as a plain inline link or remove it first`);
        }
      } else if (isPathInside(movedRoot, resolved, { allowEqual: true })) {
        if ([...mapped.keys()].some((file) => isPathInside(resolved, file))) {
          refuse(`${shown} links to the directory ${JSON.stringify(raw)}, and the plan moves its files one by one; link to a file in it or remove the link first`);
        }
      } else if (endpoints.operation === "extract" && isPathInside(hostDir, resolved, { allowEqual: true })) {
        refuse(`${shown} links to ${JSON.stringify(raw)}, which stays in ${endpoints.hostSelector}; a skill cannot link into another skill, so remove the link or copy the file first`);
      }
    }
  }

  for (const { from, hasHeader, text } of staying) {
    const body = text.slice(hasHeader ? (HEADER.exec(text)?.[0] ?? "").length : 0);
    for (const raw of destinations(body)) {
      const local = localDestination(raw);
      const destination = local === undefined ? undefined : mapped.get(resolve(dirname(from), local));
      if (destination !== undefined) {
        refuse(`${display(rootPath, from)} links to ${JSON.stringify(raw)}, which the plan moves to ${display(rootPath, destination)}; a skill cannot link into another skill, so remove the link first`);
      }
    }
  }
  return { refusals, residues, rewrites, texts };
}

/**
 * A fold moves no resource: a declared resource is rendered into each skill
 * that declares it. A link to one is a link to the folded skill's rendered
 * copy, so it is mapped to the destination's copy when the destination
 * declares the same file at the same place, and is `undeclared` otherwise.
 */
function sharedResources({ host, operation, skill, skillDir }: RefactorEndpoints): {
  readonly landing: (resolved: string) => string | undefined;
  readonly undeclared: (resolved: string) => string | undefined;
} {
  const declared = operation === "fold" ? (skill?.resources ?? []) : [];
  const held = new Set(host.resources.map(({ kind, sourcePath, targetPath }) => `${kind}\0${sourcePath}\0${targetPath}`));
  const find = (resolved: string) => declared.find(({ kind, targetPath }) => {
    const rendered = resolve(skillDir, targetPath);
    return rendered === resolved || (kind === "directory" && isPathInside(rendered, resolved));
  });
  const shared = (resource: (typeof declared)[number]): boolean => held.has(`${resource.kind}\0${resource.sourcePath}\0${resource.targetPath}`);
  return {
    landing: (resolved) => {
      const resource = find(resolved);
      return resource === undefined || !shared(resource) ? undefined : resolve(dirname(host.sourcePath), relative(skillDir, resolved));
    },
    undeclared: (resolved) => {
      const resource = find(resolved);
      return resource === undefined || shared(resource) ? undefined : resource.targetPath;
    },
  };
}

/**
 * The link rewriter finds destinations by pattern, outside code. Text it
 * matches is not always a link: an escaped bracket, an HTML comment and an
 * HTML block hold the same characters. Each match is therefore tried alone
 * with a probe destination, and only a match the Markdown parser then reads
 * as a link, an image or a reference definition is rewritten. The rest is
 * left as written.
 */
function verifiedLinks(body: string, next: (target: string) => string | undefined): {
  readonly rewrite: (replacement: (target: string, rewritten: string) => string) => string;
} {
  let probe = "skillsetrefactorprobe";
  while (body.includes(probe)) probe = `x${probe}`;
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
  const isLink = Array.from({ length: matches }, (_, wanted) => readAsLink(each((index) => (index === wanted ? probe : undefined)), probe));
  return { rewrite: (replacement) => each((index, target, rewritten) => (isLink[index] === true ? replacement(target, rewritten) : undefined)) };
}

/**
 * Whether the parser reads `probe` as a destination: of a link or an image,
 * or of a reference definition, which it takes out of the document whether or
 * not a link uses it. Anywhere else the probe is left in a node's text.
 */
function readAsLink(body: string, probe: string): boolean {
  let literal = false;
  const walker = new Parser().parse(body).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering) continue;
    if ((event.node.type === "link" || event.node.type === "image") && event.node.destination === probe) return true;
    literal ||= event.node.literal?.includes(probe) === true;
  }
  return !literal;
}

/** Link and image destinations in document order, as the build's Markdown parser reads them. */
function destinations(body: string): readonly string[] {
  const found: string[] = [];
  const walker = new Parser().parse(body).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (event.entering && (event.node.type === "link" || event.node.type === "image")) found.push(event.node.destination ?? "");
  }
  return found;
}

function splitSuffix(target: string): readonly [path: string, suffix: string] {
  const index = target.search(/[?#]/u);
  return index === -1 ? [target, ""] : [target.slice(0, index), target.slice(index)];
}
