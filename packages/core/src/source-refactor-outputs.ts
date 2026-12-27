/* eslint-disable func-style, no-use-before-define -- Outputs are read first and paired after. */
/* eslint-disable unicorn/import-style -- Named path helpers keep output paths concise. */

import { posix, relative } from "node:path";

import type { WorkspaceObservation } from "./lint-facts";
import { compareStrings } from "./path";
import { toPosix } from "./source-rename-paths";
import type { RenderedFile } from "./types";

/** A complete frontmatter header, matched as the build matches one before it reads links. */
const HEADER = /^\uFEFF?---\r?\n(?:[^\r\n]*\r?\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;
const decoder = new TextDecoder();

/** One file a moved source file is rendered to, by one output of the skill that holds it. */
export interface RenderedOutput {
  /** The rendered bytes. Undefined where the output exists and does not hold the file. */
  readonly content?: Uint8Array;
  /** The generated header, which a document keeps and an entry gets or loses. */
  readonly head: string;
  /** The readers of the output, for a person. */
  readonly label: string;
  /** The rendered path, from the workspace root. */
  readonly path: string;
  /** Whether the output is the workspace's own copy of a plugin skill. */
  readonly projectUse: boolean;
  /** Who reads the output: target names, and a standard profile where one is rendered. */
  readonly readers: readonly string[];
  /** The directory the output keeps its skills in. */
  readonly root: string;
  /** The rendered directory of the skill that holds the file. */
  readonly skillDirectory: string;
  /** The rendered text under `head`. Undefined where `content` is. */
  readonly text?: string;
}

export const labelOf = (readers: readonly string[], projectUse: boolean): string => `${readers.join(", ")}${projectUse ? ", as this workspace's own copy" : ""}`;

function bodyOf({ content, markdownBodyOffset }: RenderedFile): readonly [head: string, text: string] {
  const whole = decoder.decode(content);
  const offset = markdownBodyOffset === undefined ? (HEADER.exec(whole)?.[0].length ?? 0) : decoder.decode(content.subarray(0, markdownBodyOffset)).length;
  return [whole.slice(0, offset), whole.slice(offset)];
}

/** Every rendered copy of the source file at `file`, which is read from `directory` by the skill `unit`. */
export function renderedOutputs(observation: WorkspaceObservation | undefined, unit: string, directory: string, file: string): readonly RenderedOutput[] {
  if (observation === undefined || observation.described.state !== "observed") return [];
  const { files, skills } = observation.described.value;
  const inside = toPosix(relative(directory, file));
  return skills
    .filter((item) => item.units.some((owner) => owner.unit.id === unit))
    .map(({ artifact, projectUse }) => {
      const readers = [...new Set(artifact.consumers.map((consumer) => (consumer.phase === "delta" ? consumer.target : consumer.standardProfile)))].toSorted(compareStrings);
      const path = posix.join(posix.dirname(artifact.path), inside);
      const rendered = files.get(path);
      const [head, text] = rendered === undefined ? ["", undefined] : bodyOf(rendered);
      return {
        head,
        label: labelOf(readers, projectUse),
        path,
        projectUse,
        readers,
        root: posix.dirname(posix.dirname(artifact.path)),
        skillDirectory: posix.dirname(artifact.path),
        ...(rendered === undefined || text === undefined ? {} : { content: rendered.content, text }),
      };
    })
    .toSorted((left, right) => compareStrings(left.path, right.path));
}

export interface OutputPair {
  readonly next?: RenderedOutput;
  readonly old?: RenderedOutput;
  /** Who reads both outputs of a pair, or the one output there is. */
  readonly readers: readonly string[];
}

/**
 * The same output before and after: the one that keeps its skills in the same
 * directory, or, for a move between plugins, the one with the same readers. A
 * reader of one side alone, and an output with no counterpart, stands alone.
 */
export function pairOutputs(before: readonly RenderedOutput[], after: readonly RenderedOutput[]): readonly OutputPair[] {
  const left = new Set(after);
  const pairs: OutputPair[] = [];
  const alone = (output: RenderedOutput, side: "next" | "old", readers = output.readers): void => {
    if (readers.length > 0) pairs.push({ [side]: output, readers });
  };
  const take = (old: RenderedOutput, same: (next: RenderedOutput) => boolean): boolean => {
    const found = [...left].filter((next) => next.projectUse === old.projectUse && same(next));
    const [next] = found;
    if (next === undefined || found.length > 1) return false;
    left.delete(next);
    const both = old.readers.filter((reader) => next.readers.includes(reader));
    if (both.length > 0) pairs.push({ next, old, readers: both });
    alone(old, "old", old.readers.filter((reader) => !both.includes(reader)));
    alone(next, "next", next.readers.filter((reader) => !both.includes(reader)));
    return true;
  };
  const unplaced = before.filter((old) => !take(old, (next) => next.root === old.root));
  for (const old of unplaced.filter((one) => !take(one, (next) => next.readers.join() === one.readers.join()))) alone(old, "old");
  for (const next of left) alone(next, "next");
  return pairs;
}
