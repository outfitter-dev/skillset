/**
 * Classifies the files a round trip reports as `different`, so a report can
 * tell a harmless rewrite from a change to what a file says. The classes are
 * report-only evidence: none of them passes or fails a fixture.
 *
 * - `mode-only`: the bytes match and only the file mode changed.
 * - `formatting`: the text matches once line endings and trailing spaces are
 *   normalized, or a JSON file parses to the same value with keys in any order.
 * - `frontmatter-only`: a Markdown file's body matches after that
 *   normalization, so only its YAML frontmatter changed.
 * - `content`: anything else, which a reviewer still has to explain.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { compareStrings } from "../../packages/core/src/path";

export type DifferenceClass = "content" | "formatting" | "frontmatter-only" | "mode-only";

export interface ClassifiedDifference {
  readonly class: DifferenceClass;
  readonly path: string;
}

export const DIFFERENCE_CLASSES: readonly DifferenceClass[] = [
  "mode-only",
  "formatting",
  "frontmatter-only",
  "content",
];

const MARKDOWN_EXTENSIONS = [".md", ".mdx", ".markdown"];
const FRONTMATTER = /^---\n(?:[^\n]*\n)*?---(?:\n|$)/u;

/** Classify each different path; paths keep their input order. */
export async function classifyDifferences(
  originalRoot: string,
  generatedRoot: string,
  paths: readonly string[]
): Promise<readonly ClassifiedDifference[]> {
  const classified: ClassifiedDifference[] = [];
  for (const path of paths) {
    classified.push({ class: await classifyDifference(join(originalRoot, path), join(generatedRoot, path), path), path });
  }
  return classified;
}

async function classifyDifference(originalPath: string, generatedPath: string, path: string): Promise<DifferenceClass> {
  const [originalStat, generatedStat] = await Promise.all([lstat(originalPath), lstat(generatedPath)]);
  if (!originalStat.isFile() || !generatedStat.isFile()) return "content";
  const [original, generated] = await Promise.all([readFile(originalPath), readFile(generatedPath)]);
  return classifyContent(path, original, generated);
}

/** Classify two versions of one file by content alone. */
export function classifyContent(path: string, original: Uint8Array, generated: Uint8Array): DifferenceClass {
  if (Buffer.from(original).equals(Buffer.from(generated))) return "mode-only";
  const before = decodeUtf8(original);
  const after = decodeUtf8(generated);
  if (before === undefined || after === undefined) return "content";
  const left = normalizeText(before);
  const right = normalizeText(after);
  if (left === right) return "formatting";
  const lower = path.toLowerCase();
  if (lower.endsWith(".json") && sameJson(before, after)) return "formatting";
  if (MARKDOWN_EXTENSIONS.some((extension) => lower.endsWith(extension)) && markdownBody(left) === markdownBody(right)) {
    return "frontmatter-only";
  }
  return "content";
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** LF line endings, no trailing spaces or tabs, exactly one final newline. */
function normalizeText(text: string): string {
  const lines = text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").split("\n").map((line) => line.replace(/[ \t]+$/u, ""));
  return `${lines.join("\n").replace(/\n+$/u, "")}\n`;
}

/** The body after any leading frontmatter block, with leading blank lines dropped. */
function markdownBody(normalized: string): string {
  return normalized.replace(FRONTMATTER, "").replace(/^\n+/u, "");
}

function sameJson(before: string, after: string): boolean {
  try {
    return canonicalJson(JSON.parse(before)) === canonicalJson(JSON.parse(after));
  } catch {
    return false;
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  // A null-prototype accumulator keeps an own `__proto__` key; on `{}` the assignment would call the prototype setter and drop it.
  const sorted: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value).sort(compareStrings)) {
    sorted[key] = sortKeys(Reflect.get(value, key));
  }
  return sorted;
}

/** Count classified differences by class, every class present, in report order. */
export function countDifferenceClasses(differences: readonly ClassifiedDifference[]): Readonly<Record<DifferenceClass, number>> {
  const counts: Record<DifferenceClass, number> = { content: 0, formatting: 0, "frontmatter-only": 0, "mode-only": 0 };
  for (const difference of differences) counts[difference.class] += 1;
  return counts;
}
