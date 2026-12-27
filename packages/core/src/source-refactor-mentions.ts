/* eslint-disable func-style, no-use-before-define -- Mentions are collected per document in a stable order so the plan is deterministic. */
/* eslint-disable unicorn/import-style -- Named path helpers keep mention paths concise. */

import { dirname, join, relative } from "node:path";

import { compareStrings, isPathInside } from "./path";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import type { RefactorEntry, SourceText } from "./source-refactor-entry";
import { display, toPosix } from "./source-rename-paths";

/** A text document and what is left of it once rewritten link destinations are taken out. */
export interface MentionDocument {
  readonly from: string;
  readonly text: string;
}

interface Mention {
  /** How the task ends, after the document and the mention are named. */
  readonly effect: string;
  readonly isDirectory: boolean;
  readonly text: string;
}

const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** `dir/` that is not the tail of a longer path, or `cd dir`. A bare word that equals a directory name is prose and is not matched. */
const directoryPattern = (directory: string): RegExp =>
  new RegExp(String.raw`(?<![\w./-])(?:\./)?${escaped(directory)}/|\bcd[ \t]+(?:\./)?${escaped(directory)}(?![\w./-])`, "gu");

/** `file` as a document in `directory` would write it, or nothing when that path climbs out of `directory`. */
function seenFrom(directory: string, file: string): string | undefined {
  return isPathInside(directory, file) ? toPosix(relative(directory, file)) : undefined;
}

/** Each directory between `root` and a file below it, deepest last. */
function directoriesBetween(root: string, file: string): readonly string[] {
  const found: string[] = [];
  for (let directory = dirname(file); directory !== root && directory.length > root.length; directory = dirname(directory)) found.push(directory);
  return found;
}

/**
 * Plain mentions of a file or a directory on the other side of the move. They
 * are prose, so the plan lists them and rewrites none: the moved documents
 * naming a file by its old path or a file that stays behind, and, for an
 * extract, the documents that stay naming a file that leaves.
 */
export function mentionTasks(
  rootPath: string,
  endpoints: RefactorEndpoints,
  moved: readonly MentionDocument[],
  staying: readonly MentionDocument[],
  stayingFiles: readonly string[]
): readonly string[] {
  const hostDir = dirname(endpoints.host.sourcePath);
  const referencesDir = dirname(endpoints.playbookPath);
  const movedRoot = endpoints.operation === "fold" ? endpoints.skillDir : endpoints.companionRoot;
  const destinationRoot = endpoints.operation === "fold" ? endpoints.companionRoot : endpoints.skillDir;
  const frames = endpoints.operation === "fold" ? [endpoints.skillDir] : [hostDir, referencesDir];
  const movedDirectories = [...new Set(endpoints.files.flatMap(({ from, role }) =>
    role === "companion" ? [...directoriesBetween(movedRoot, from), ...(endpoints.operation === "extract" ? [movedRoot] : [])] : []
  ))];

  const mentionsFrom = (directories: readonly string[], withStaying: boolean): readonly Mention[] => {
    const mentions = new Map<string, Mention>();
    const add = (text: string | undefined, isDirectory: boolean, effect: string): void => {
      if (text !== undefined && !mentions.has(text)) mentions.set(text, { effect, isDirectory, text });
    };
    for (const directory of directories) {
      for (const { from, to } of endpoints.files) add(seenFrom(directory, from), false, `which the plan moves to ${display(rootPath, to)}; update the mention by hand`);
      for (const moving of movedDirectories) {
        const landing = display(rootPath, `${destinationRoot}/${toPosix(relative(movedRoot, moving))}`).replace(/\/$/u, "");
        add(seenFrom(directory, moving), true, `which the plan moves to ${landing}/; update the mention by hand`);
      }
      if (!withStaying) continue;
      for (const file of stayingFiles) {
        if (file !== endpoints.host.sourcePath) add(seenFrom(directory, file), false, `which stays in ${endpoints.hostSelector}; the extracted skill does not carry it, so update the mention or copy the file by hand`);
      }
      // A declared resource is rendered into the host and is no file of its directory, so it is named by where it lands.
      for (const { kind, targetPath } of endpoints.host.resources) {
        add(seenFrom(directory, join(hostDir, targetPath)), kind === "directory", `which ${endpoints.hostSelector} gets from its resources; the extracted skill declares none, so declare the resource on it or update the mention by hand`);
      }
    }
    // The host's entry is named only by the path that climbs to it. A bare `SKILL.md` is as likely the new skill's own.
    if (withStaying) add(toPosix(relative(referencesDir, endpoints.host.sourcePath)), false, `which is the entry of ${endpoints.hostSelector} and stays; the extracted skill cannot reach it, so update the mention by hand`);
    // The longest path is looked for first and taken out, so a path is not also counted as its own tail or its own directory.
    return [...mentions.values()].toSorted((left, right) =>
      Number(left.isDirectory) - Number(right.isDirectory) || right.text.length - left.text.length || compareStrings(left.text, right.text)
    );
  };

  const tasks = new Set<string>();
  const scan = ({ from, text }: MentionDocument, mentions: readonly Mention[]): void => {
    let rest = text;
    for (const { effect, isDirectory, text: mention } of mentions) {
      const found = isDirectory ? directoryPattern(mention).test(rest) : rest.includes(mention);
      if (!found) continue;
      tasks.add(`${display(rootPath, from)} mentions ${isDirectory ? `the directory ${mention}/` : mention}, ${effect}`);
      rest = isDirectory ? rest.replaceAll(directoryPattern(mention), " ") : rest.replaceAll(mention, " ");
    }
  };
  for (const document of moved) scan(document, mentionsFrom(frames, endpoints.operation === "extract"));
  for (const document of staying) scan(document, mentionsFrom([...new Set([hostDir, dirname(document.from)])], false));
  return [...tasks];
}

/** What a fold drops with the frontmatter. */
export function droppedTasks(rootPath: string, endpoints: RefactorEndpoints, entry: RefactorEntry): readonly string[] {
  if (endpoints.operation !== "fold" || endpoints.skill === undefined) return [];
  const dropped = Object.keys(endpoints.skill.frontmatter).filter((key) => key !== "name" && key !== "description").toSorted(compareStrings);
  return [
    ...(dropped.length === 0 ? [] : [`frontmatter of ${endpoints.skillSelector} has no place in a reference file and is dropped: ${dropped.join(", ")}`]),
    ...(entry.comments.length === 0 ? [] : [
      `${entry.comments.length} comment(s) in the frontmatter of ${display(rootPath, endpoints.skill.sourcePath)} are dropped with it: ${entry.comments.map((comment) => JSON.stringify(comment)).join(", ")}`,
    ]),
  ];
}

/** A file the plan writes again keeps whether it can be executed, and no other permission bit. */
export function modeTasks(rootPath: string, rewritten: readonly { readonly from: string; readonly source: SourceText }[]): readonly string[] {
  return rewritten
    .filter(({ source }) => source.bits !== source.mode)
    .map(({ from, source }) =>
      `${display(rootPath, from)} has mode ${source.bits.toString(8).padStart(3, "0")}; the plan rewrites the file and writes it with mode ${source.mode.toString(8)}`
    );
}
