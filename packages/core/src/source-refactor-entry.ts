/* eslint-disable func-style, no-use-before-define -- The entry is read in the order its checks are reported. */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";

import { recognizeTransforms } from "@skillset/transforms";
import { Parser } from "commonmark";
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
    // Only a line of exactly three dashes opens frontmatter. A longer run is a rule in the text.
    if (/^---(?:\r|\n|$)/u.test(source.text)) {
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

type Entry = Pick<RefactorEntry, "firstLine" | "playbook"> & { readonly frontmatter?: JsonRecord };

const INLINE_COMMAND = /!`[^`\n]+`/gu;
/** A fence line whose info string starts with `!`, wherever it is written. */
const SHELL_FENCE_LINE = /^[ \t>]*(?:[-*+]|\d+[.)])?[ \t>]*(?:`{3,}|~{3,})[ \t]*!/u;
const HIGHER_POSITIONAL = /(?<![\w$])\$(?:[2-9]|[1-9]\d+)\b/gu;
const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** Names the entry declares in `arguments`, which Claude fills in as `$name`. A list or one space-separated string. */
function declaredArguments(frontmatter: JsonRecord | undefined): readonly string[] {
  const declared = frontmatter?.arguments;
  const names = typeof declared === "string" ? declared.split(/\s+/u) : Array.isArray(declared) ? declared : [];
  return [...new Set(names.filter((name): name is string => typeof name === "string" && /^\w+$/u.test(name)))];
}

/** One-based lines of the playbook where the Markdown parser opens a fenced code block whose info string starts with `!`. */
function shellFenceLines(playbook: string): ReadonlySet<number> {
  const lines = new Set<number>();
  const walker = new Parser().parse(playbook).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    const { info, sourcepos, type } = event.node;
    if (event.entering && type === "code_block" && typeof info === "string" && info.startsWith("!")) lines.add(sourcepos[0][0]);
  }
  return lines;
}

/**
 * Text Claude fills in or runs only where it is a skill's own entry: the
 * argument and environment placeholders the import report recognizes, a name
 * the entry declares in `arguments`, a command written as !`...` anywhere in
 * a line, and a fenced block opened with an info string that starts with `!`.
 * The fence is found by the Markdown parser, so a tilde fence, a longer fence
 * and an indented one are found, and a fence line quoted inside another code
 * block is not. The rest is lexical: a match is evidence that the text changes
 * meaning when it stops or starts being an entry, not proof of intent.
 */
export function skillOnlySyntax({ firstLine, frontmatter, playbook }: Entry): readonly SkillOnlySyntax[] {
  const lineAt = (index: number): number => firstLine + lineEndings(playbook.slice(0, index));
  const found = new Map<number, string>();
  for (const { index, intent, text } of recognizeTransforms(playbook, "claude")) {
    if (intent.startsWith("dynamic.")) found.set(index, text);
  }
  for (const { 0: text, index } of playbook.matchAll(INLINE_COMMAND)) found.set(index, text);
  for (const name of declaredArguments(frontmatter)) {
    for (const { 0: text, index } of playbook.matchAll(new RegExp(String.raw`(?<![\w$])\$${escaped(name)}(?!\w)`, "gu"))) found.set(index, text);
  }
  // Even entries are lines and odd entries are the line endings between them.
  const parts = playbook.split(NEWLINE);
  for (const line of shellFenceLines(playbook)) {
    found.set(parts.slice(0, (line - 1) * 2).join("").length, (parts[(line - 1) * 2] ?? "").trim());
  }
  return [...found].toSorted(([left], [right]) => left - right).map(([index, text]) => ({ line: lineAt(index), text }));
}

/** Text a person has to judge, because nothing establishes how a target reads it. */
export interface UnsettledSyntax extends SkillOnlySyntax {
  readonly kind: "fence-mention" | "positional";
}

/**
 * A positional placeholder past the first argument, which is as likely a
 * price, and a shell fence line the Markdown parser reads as the text of
 * another code block. Both are listed for a person and never refused or
 * rewritten.
 */
export function unsettledSyntax({ firstLine, playbook }: Entry): readonly UnsettledSyntax[] {
  const fences = shellFenceLines(playbook);
  const lines = playbook.split(NEWLINE).filter((_, index) => index % 2 === 0);
  return [
    ...[...playbook.matchAll(HIGHER_POSITIONAL)].map(({ 0: text, index }) => ({
      kind: "positional" as const,
      line: firstLine + lineEndings(playbook.slice(0, index)),
      text,
    })),
    ...lines.flatMap((text, index) => (SHELL_FENCE_LINE.test(text) && !fences.has(index + 1) ? [{ kind: "fence-mention" as const, line: firstLine + index, text: text.trim() }] : [])),
  ].toSorted((left, right) => left.line - right.line);
}
