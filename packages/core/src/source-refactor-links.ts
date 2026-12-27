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
      const destination = mapped.get(resolved);
      if (destination === undefined || !linked.has(resolved)) return undefined;
      const rewritten = `${encodeLinkPath(toPosix(relative(dirname(to), destination)))}${suffix}`;
      return rewritten === target ? undefined : rewritten;
    };
    const rewrittenBody = rewriteMarkdownLinkTargets(body, (target) => {
      const rewritten = next(target);
      if (rewritten !== undefined) rewrites.push({ from: target, path: display(rootPath, to), to: rewritten });
      return rewritten;
    });
    residues.set(from, rewriteMarkdownLinkTargets(body, (target) => (next(target) === undefined ? undefined : "")));
    if (rewrittenBody !== body) texts.set(from, `${head}${rewrittenBody}`);

    const after = destinations(rewrittenBody);
    for (const [index, raw] of before.entries()) {
      const local = localDestination(raw);
      if (local === undefined) continue;
      const resolved = resolve(dirname(from), local);
      const destination = mapped.get(resolved);
      if (destination !== undefined) {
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
