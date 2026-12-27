/* eslint-disable func-style, no-use-before-define -- The comparison reads top down: outputs, pairs, then the difference a person is shown. */
/* eslint-disable unicorn/import-style -- Named path helpers keep output paths concise. */

import { dirname, posix } from "node:path";

import { Parser } from "commonmark";

import type { WorkspaceObservation } from "./lint-facts";
import { isPathInside } from "./path";
import { localDestination } from "./rendered-markdown-links";
import { rewriteMarkdownLinkTargets } from "./rule-links";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import { labelOf, pairOutputs, renderedOutputs, type RenderedOutput } from "./source-refactor-outputs";
import type { SourceRefactorComparison, SourceRefactorLinkRewrite, SourceRefactorMapping, SourceRefactorRefusal } from "./source-refactor-types";
import { display } from "./source-rename-paths";

const NEWLINE = /\r\n|\r|\n/u;
const LINK = "\0";

export interface RenderedSides {
  /** Undefined when the changed source did not render. */
  readonly after: WorkspaceObservation | undefined;
  readonly before: WorkspaceObservation;
}

/** The skill that holds the moved files on each side, and the directory its files are read from. */
function homes(endpoints: RefactorEndpoints): Readonly<Record<"after" | "before", { readonly directory: string; readonly unit: string }>> {
  const host = { directory: dirname(endpoints.host.sourcePath), unit: endpoints.hostSelector };
  const skill = { directory: endpoints.skillDir, unit: endpoints.skillSelector };
  return endpoints.operation === "fold" ? { after: host, before: skill } : { after: skill, before: host };
}

export interface RenderedComparison {
  readonly compared: readonly SourceRefactorComparison[];
  readonly refusals: readonly SourceRefactorRefusal[];
  readonly tasks: readonly string[];
}

/**
 * Compare each moved file as it is rendered before the change with the same
 * file as it is rendered after, output by output. A Markdown document may
 * differ only in a link destination that the plan lists as rewritten, in a
 * destination or a rendered path reference that still names the same file
 * (one that reads the same is checked too, because its base has moved),
 * and, for an entry, in the header it gets or loses, the blank lines under it
 * and whitespace at its end. Any other file is compared byte for
 * byte. A difference is refused with the line it is on. A pair that cannot be
 * formed is a task, and only the pairs that were formed are reported.
 */
export function compareRenderedDocuments(
  rootPath: string,
  endpoints: RefactorEndpoints,
  sides: RenderedSides,
  linkRewrites: readonly SourceRefactorLinkRewrite[]
): RenderedComparison {
  const home = homes(endpoints);
  const shown = (path: string): string => display(rootPath, path);
  const changed = sides.after;
  if (changed === undefined) {
    return { compared: [], refusals: [], tasks: [`the rendered text of the ${endpoints.files.length} moved file(s) was not compared before and after, because the changed source did not render`] };
  }
  const compared: SourceRefactorComparison[] = [];
  const refusals: SourceRefactorRefusal[] = [];
  const tasks: string[] = [];
  const files = endpoints.files.map((file) => ({
    ...file,
    after: renderedOutputs(changed, home.after.unit, home.after.directory, file.to),
    before: renderedOutputs(sides.before, home.before.unit, home.before.directory, file.from),
  }));
  const rendered = (observation: WorkspaceObservation, path: string): Uint8Array | undefined =>
    observation.described.state === "observed" ? observation.described.value.files.get(path)?.content : undefined;
  /**
   * Whether a path named before and a path named after are the same file for
   * one pair of outputs: a file the plan moves, at the place it lands, or a
   * file the two skills hold at the same place with the same bytes, as a
   * shared resource is.
   */
  const sameFile = (old: RenderedOutput, next: RenderedOutput) => (named: string, landed: string): boolean => {
    const moved = files.some((file) =>
      file.before.some((output) => output.skillDirectory === old.skillDirectory && output.path === named) &&
      file.after.some((output) => output.skillDirectory === next.skillDirectory && output.path === landed)
    );
    if (moved) return true;
    if (!isPathInside(old.skillDirectory, named) || posix.join(next.skillDirectory, posix.relative(old.skillDirectory, named)) !== landed) return false;
    const [bytes, others] = [rendered(sides.before, named), rendered(changed, landed)];
    return bytes !== undefined && others !== undefined && Buffer.compare(bytes, others) === 0;
  };

  /** The rendered files a path names before the change: the file itself, or those under a directory. */
  const named = (path: string): readonly string[] => {
    if (rendered(sides.before, path) !== undefined || sides.before.described.state !== "observed") return [path];
    return [...sides.before.described.value.files.keys()].filter((file) => isPathInside(path, file));
  };

  for (const { after, before, from, role, to } of files) {
    for (const { next, old, readers } of pairOutputs(before, after)) {
      const label = labelOf(readers, (old ?? next)?.projectUse === true);
      // A file no output holds on either side is not rendered, so the move changes no rendered text of it.
      if (old?.text === undefined && next?.text === undefined) continue;
      if (old?.text === undefined || next?.text === undefined) {
        const [side, one] = old?.text === undefined ? (["after", next] as const) : (["before", old] as const);
        tasks.push(`${shown(from)} is rendered for ${label} only ${side} the change${one === undefined ? "" : `, as ${one.path}`}, so its rendered text there was not compared with anything`);
        continue;
      }
      compared.push({ after: next.path, before: old.path, from: shown(from), targets: label });
      const difference = from.endsWith(".md")
        ? markdownDifference({ ...old, text: old.text }, { ...next, text: next.text }, role, { linkRewrites, named, rendered: (path) => rendered(sides.before, path) !== undefined, sameFile: sameFile(old, next), to: shown(to) })
        : (Buffer.compare(old.content ?? new Uint8Array(), next.content ?? new Uint8Array()) === 0 ? undefined : "its bytes differ");
      if (difference !== undefined) {
        refusals.push({
          code: "rendered-text",
          message: `${shown(from)} would not render for ${label} as it does today: comparing ${old.path} with ${next.path}, ${difference}. The plan shows no change that accounts for it, so a write would change text an agent reads without saying so. Write the text out where it is authored, in the file or in a partial it includes, first`,
        });
      }
    }
  }
  return { compared, refusals, tasks: [...new Set(tasks)] };
}

interface Allowed {
  readonly linkRewrites: readonly SourceRefactorLinkRewrite[];
  /** The files a path names before the change. */
  readonly named: (path: string) => readonly string[];
  /** Whether a path is a rendered file before the change. */
  readonly rendered: (path: string) => boolean;
  readonly sameFile: (named: string, landed: string) => boolean;
  /** The moved document's path after the plan, as `linkRewrites` names it. */
  readonly to: string;
}

type Rendered = RenderedOutput & { readonly text: string };

/** The first way two renders of one document differ, or nothing when they read the same. */
function markdownDifference(before: Rendered, after: Rendered, role: SourceRefactorMapping["role"], allowed: Allowed): string | undefined {
  // An entry's header is its frontmatter, which a fold drops and an extract writes, with the blank lines under it.
  const entry = role === "entry";
  if (!entry && before.head !== after.head) return "the header of the document differs";
  // The build ends an entry with one line ending, and a fold moves the body without the blank lines above it.
  const text = (body: string): string => (entry ? body.replace(/^(?:\r\n|\r|\n)+/u, "").trimEnd() : body);
  const [old, next] = [linkFree(text(before.text)), linkFree(text(after.text))];
  if (old.text !== next.text) {
    const [left, right] = [old.text.split(NEWLINE), next.text.split(NEWLINE)];
    const [oldLines, nextLines] = [text(before.text).split(NEWLINE), text(after.text).split(NEWLINE)];
    const index = left.findIndex((line, at) => line !== right[at]);
    const line = index === -1 ? left.length : index;
    return `line ${line + 1} of the body reads ${excerpt(oldLines[line])} before and ${excerpt(nextLines[line])} after`;
  }
  const at = old.targets.findIndex((target, index) => !sameTarget(target, next.targets[index] ?? "", before.path, after.path, allowed));
  if (at !== -1) return `the path ${JSON.stringify(old.targets[at])} becomes ${JSON.stringify(next.targets[at])}, which is neither a link rewrite the plan lists nor the same file after the move`;
  return movedBase(before, after, text, allowed);
}

/**
 * A path that reads the same on both sides may still name another file,
 * because the document it is in has moved. Links are read with the parser the
 * build uses, so one in angle brackets counts and text that only looks like
 * one does not. A path reference counts when it names a rendered file.
 */
function movedBase(before: Rendered, after: Rendered, text: (body: string) => string, allowed: Allowed): string | undefined {
  const links = destinations(text(before.text));
  const landed = destinations(text(after.text));
  if (links.length !== landed.length) return "the document holds another number of links";
  const references = [...text(before.text).matchAll(REFERENCE)]
    .flatMap(([, path]) => (path !== undefined && allowed.rendered(posix.join(posix.dirname(before.path), path)) ? [path] : []));
  const kept = new Set([...text(after.text).matchAll(REFERENCE)].map(([, path]) => path));
  const same = [...links.filter((link, index) => link === landed[index]), ...references.filter((path) => kept.has(path))];
  const other = same.find((path) => localDestination(path) !== undefined && !sameFiles(path, path, before.path, after.path, allowed));
  return other === undefined ? undefined : `the path ${JSON.stringify(other)} reads the same but names another file from where the document lands`;
}

/** The destination of each link and image the Markdown parser reads, in order. */
function destinations(body: string): readonly string[] {
  const found: string[] = [];
  const walker = new Parser().parse(body).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (event.entering && (event.node.type === "link" || event.node.type === "image")) found.push(event.node.destination ?? "");
  }
  return found;
}

/** A path reference as the build renders one: `@` and a path from the document to the file. An address or a handle matches too, and is the same on both sides. */
const REFERENCE = /(?<![\w@])@([\w./-]*[\w-])/gu;

/**
 * The text with each link destination and each rendered path reference taken
 * out, and what was taken out in order. The match is lexical and the same on
 * both sides: the link rewriter's for a destination, `REFERENCE` for a path.
 */
function linkFree(body: string): { readonly targets: readonly string[]; readonly text: string } {
  const targets: string[] = [];
  const keep = (target: string): string => {
    targets.push(target);
    return LINK;
  };
  const text = rewriteMarkdownLinkTargets(body, keep).replaceAll(REFERENCE, (_, path: string) => `@${keep(path)}`);
  return { targets, text };
}

function sameTarget(old: string, next: string, oldPath: string, nextPath: string, allowed: Allowed): boolean {
  if (old === next || allowed.linkRewrites.some((rewrite) => rewrite.path === allowed.to && rewrite.from === old && rewrite.to === next)) return true;
  // A target may write a destination its own way. It is the same link when it still names the same rendered file.
  return suffixOf(old) === suffixOf(next) && sameFiles(old, next, oldPath, nextPath, allowed);
}

/** Whether two local paths name the same rendered file, or directories where every file of the first is in the second. */
function sameFiles(old: string, next: string, oldPath: string, nextPath: string, allowed: Allowed): boolean {
  const [oldLocal, nextLocal] = [localDestination(old), localDestination(next)];
  if (oldLocal === undefined || nextLocal === undefined) return false;
  const from = posix.join(posix.dirname(oldPath), oldLocal);
  const landed = posix.join(posix.dirname(nextPath), nextLocal);
  const files = allowed.named(from);
  return files.length > 0 && files.every((file) => allowed.sameFile(file, posix.join(landed, posix.relative(from, file))));
}

const suffixOf = (target: string): string => {
  const index = target.search(/[?#]/u);
  return index === -1 ? "" : target.slice(index);
};

function excerpt(line: string | undefined): string {
  if (line === undefined) return "nothing, because the text ends";
  return JSON.stringify(line.length > 80 ? `${line.slice(0, 77)}...` : line);
}
