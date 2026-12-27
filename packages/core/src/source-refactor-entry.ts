/* eslint-disable func-style, no-use-before-define -- The entry is read in the order its checks are reported. */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";

import { recognizeTransforms } from "@skillset/transforms";
import { Lexer } from "yaml";

import { normalizeGeneratedFileMode } from "./generated-file-mode";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type { SourceRefactorInput, SourceRefactorKind } from "./source-refactor-types";
import { display } from "./source-rename-paths";
import type { GeneratedFileMode, JsonRecord } from "./types";
import { parseMarkdown } from "./yaml";

const NEWLINE = /(\r\n|\r|\n)/u;
const SCALAR = "\u001F";
/** Line endings in `text`. A split on a captured ending gives each line and each ending in turn. */
const lineEndings = (text: string): number => (text.split(NEWLINE).length - 1) / 2;

/** One source file as it is on disk. `text` is exact only when `valid` is true. */
export interface SourceText {
  /** Permission bits as they are on disk. */
  readonly bits: number;
  /** The mode the build would give the file: executable or not. */
  readonly mode: GeneratedFileMode;
  readonly sha256: string;
  readonly text: string;
  /** Whether the bytes are UTF-8, so that writing `text` back gives the same bytes. */
  readonly valid: boolean;
}

export async function readSourceText(path: string): Promise<SourceText> {
  const bytes = await readFile(path);
  const bits = (await lstat(path)).mode & 0o777;
  return {
    bits,
    mode: normalizeGeneratedFileMode(bits),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    text: bytes.toString("utf8"),
    valid: isUtf8(bytes),
  };
}

export const inputOf = (rootPath: string, path: string, { bits, sha256 }: SourceText): SourceRefactorInput => ({
  mode: bits.toString(8).padStart(3, "0"),
  path: display(rootPath, path),
  sha256,
});

/** The `SKILL.md` a fold takes apart, or the playbook an extract turns into one. */
export interface RefactorEntry {
  /** Comments in the frontmatter a fold drops, each as written. */
  readonly comments: readonly string[];
  /** The one-based line of the file where `playbook` starts. */
  readonly firstLine: number;
  readonly frontmatter: JsonRecord;
  /** The text that moves, sliced from the file with its line endings as written. */
  readonly playbook: string;
  readonly source: SourceText;
}

/**
 * Read the entry without changing a byte of what moves. A file that is not
 * UTF-8 cannot be written back as it was, and a byte order mark hides the
 * frontmatter from the build, so neither has a plan.
 */
export async function readRefactorEntry(rootPath: string, path: string, operation: SourceRefactorKind): Promise<RefactorEntry> {
  const shown = display(rootPath, path);
  const source = await readSourceText(path);
  if (!source.valid) {
    throw new SourceRefactorPlanError(`${shown} is not valid UTF-8, so its text cannot be moved as written; save it as UTF-8 first`);
  }
  if (source.text.startsWith("\uFEFF")) {
    throw new SourceRefactorPlanError(`${shown} starts with a byte order mark, which keeps the build from reading its frontmatter; remove the mark first`);
  }
  if (operation === "extract") {
    if (source.text.startsWith("---")) {
      throw new SourceRefactorPlanError(`${shown} has frontmatter of its own, so it is ambiguous which fields the skill should take; remove it first`);
    }
    return { comments: [], firstLine: 1, frontmatter: {}, playbook: source.text, source };
  }
  const { frontmatter } = parseMarkdown(source.text, path);
  const block = frontmatterBlock(source.text);
  const body = source.text.slice(block.end);
  const playbook = body.replace(/^(?:\r\n|\r|\n)+/u, "");
  return {
    comments: yamlComments(block.yaml),
    firstLine: lineEndings(source.text.slice(0, source.text.length - playbook.length)) + 1,
    frontmatter,
    playbook,
    source,
  };
}

/** Where the frontmatter ends, found the way `parseMarkdown` finds it but on the text as written. */
function frontmatterBlock(source: string): { readonly end: number; readonly yaml: string } {
  // Even entries are lines and odd entries are the line endings between them.
  const parts = source.split(NEWLINE);
  if (parts[0] !== "---") return { end: 0, yaml: "" };
  const opening = 3 + (parts[1]?.length ?? 0);
  let offset = 0;
  for (let index = 0; index < parts.length; index += 2) {
    const line = parts[index] ?? "";
    const ending = parts[index + 1] ?? "";
    if (index > 0 && line === "---") return { end: offset + line.length + ending.length, yaml: source.slice(opening, offset) };
    offset += line.length + ending.length;
  }
  return { end: 0, yaml: "" };
}

/** Comment tokens from the YAML lexer. A `#` inside a scalar is part of that scalar's token and is not listed. */
function yamlComments(yaml: string): readonly string[] {
  const comments: string[] = [];
  let previous = "";
  for (const token of new Lexer().lex(yaml)) {
    if (token.startsWith("#") && previous !== SCALAR) comments.push(token.trimEnd());
    previous = token;
  }
  return comments;
}

/** A construct a target expands only in a skill's own `SKILL.md`, with the line of the file it is on. */
export interface SkillOnlySyntax {
  readonly line: number;
  readonly text: string;
}

/**
 * Argument, environment and command placeholders, found by the recognizers
 * the import report already uses. They are lexical: a match is evidence that
 * the text changes meaning when it stops or starts being an entry, not proof
 * of what its author meant.
 */
export function skillOnlySyntax({ firstLine, playbook }: Pick<RefactorEntry, "firstLine" | "playbook">): readonly SkillOnlySyntax[] {
  return recognizeTransforms(playbook, "claude")
    .filter(({ intent }) => intent.startsWith("dynamic."))
    .map(({ index, text }) => ({ line: firstLine + lineEndings(playbook.slice(0, index)), text }));
}

/**
 * A command placeholder the recognizer does not classify because it is not at
 * the start of a line. Whether a target runs it there is not established, so
 * it is listed for a person and never refused or rewritten.
 */
export function unclassifiedCommandText(entry: Pick<RefactorEntry, "firstLine" | "playbook">): readonly SkillOnlySyntax[] {
  const classified = new Set(recognizeTransforms(entry.playbook, "claude").map(({ index }) => index));
  return [...entry.playbook.matchAll(/!`[^`\n]+`/gu)]
    .filter(({ index }) => !classified.has(index))
    .map(({ 0: text, index }) => ({ line: entry.firstLine + lineEndings(entry.playbook.slice(0, index)), text }));
}
