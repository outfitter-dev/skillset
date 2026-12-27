/**
 * Repeat-adoption determinism for the external fixture lane.
 *
 * Adopting the same pinned clone twice must produce the same adopted source
 * (`skillset.yaml` and `.skillset/`, outside its cache) and the same isolated
 * build. The only declared normalization is the event time that the change
 * state records for each scope (`scopes.<scope>.updatedAt` in
 * `.skillset/changes/state.json`): it is when adoption ran, not what it
 * produced. Every other byte must match.
 */

import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

import { compareStrings } from "../../packages/core/src/path";

/** Path of the change state whose per-scope event times are normalized. */
export const CHANGE_STATE_PATH = ".skillset/changes/state.json";

const SOURCE_FILES = ["skillset.yaml"];
const SOURCE_DIRECTORY = ".skillset";
const SOURCE_EXCLUDED_PREFIXES = [".skillset/cache/"];
const GENERATED_PREFIX = "generated/";
const NORMALIZED_TIME = "<event time>";

/** Normalized content digest per path; generated files carry a `generated/` prefix. */
export type AdoptionSnapshot = ReadonlyMap<string, string>;

export interface RepeatComparison {
  readonly changed: readonly string[];
  readonly firstOnly: readonly string[];
  readonly secondOnly: readonly string[];
}

/**
 * Reads the adopted source under `clonePath` and the isolated build under
 * `generatedRootPath` into a snapshot of normalized digests.
 */
export async function snapshotAdoption(
  clonePath: string,
  generatedRootPath: string
): Promise<AdoptionSnapshot> {
  const snapshot = new Map<string, string>();
  for (const path of SOURCE_FILES) {
    const digest = await digestPath(clonePath, path);
    if (digest !== undefined) {snapshot.set(path, digest);}
  }
  for (const path of await listFiles(clonePath, SOURCE_DIRECTORY)) {
    if (SOURCE_EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix))) {continue;}
    const digest = await digestPath(clonePath, path);
    if (digest !== undefined) {snapshot.set(path, digest);}
  }
  for (const path of await listFiles(generatedRootPath, "")) {
    const digest = await digestPath(generatedRootPath, path);
    if (digest !== undefined) {snapshot.set(`${GENERATED_PREFIX}${path}`, digest);}
  }
  return snapshot;
}

/** Compares two snapshots; every list is sorted. */
export function compareAdoptionSnapshots(
  first: AdoptionSnapshot,
  second: AdoptionSnapshot
): RepeatComparison {
  const changed: string[] = [];
  const firstOnly: string[] = [];
  for (const [path, digest] of first) {
    const other = second.get(path);
    if (other === undefined) {firstOnly.push(path);}
    else if (other !== digest) {changed.push(path);}
  }
  const secondOnly = [...second.keys()].filter((path) => !first.has(path));
  return {
    changed: changed.toSorted(compareStrings),
    firstOnly: firstOnly.toSorted(compareStrings),
    secondOnly: secondOnly.toSorted(compareStrings),
  };
}

/** True when two adoptions of the same clone matched after normalization. */
export function isRepeatIdentical(comparison: RepeatComparison): boolean {
  return (
    comparison.changed.length === 0 &&
    comparison.firstOnly.length === 0 &&
    comparison.secondOnly.length === 0
  );
}

/** Normalizes the change state's per-scope event times; other content is returned unchanged. */
export function normalizeChangeState(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isRecord(parsed) || !isRecord(parsed.scopes)) {return text;}
  const scopes: Record<string, unknown> = Object.create(null);
  for (const [scope, value] of Object.entries(parsed.scopes)) {
    scopes[scope] =
      isRecord(value) && typeof value.updatedAt === "string"
        ? { ...value, updatedAt: NORMALIZED_TIME }
        : value;
  }
  return JSON.stringify({ ...parsed, scopes });
}

async function digestPath(root: string, path: string): Promise<string | undefined> {
  const absolutePath = join(root, path);
  let info;
  try {
    info = await lstat(absolutePath);
  } catch {
    return undefined;
  }
  const hash = createHash("sha256");
  if (info.isSymbolicLink()) {
    hash.update(`symlink\0${await readlink(absolutePath)}`);
    return hash.digest("hex");
  }
  if (!info.isFile()) {return undefined;}
  hash.update(`mode\0${(info.mode & 0o111) === 0 ? "0644" : "0755"}\0`);
  const bytes = await readFile(absolutePath);
  hash.update(path === CHANGE_STATE_PATH ? normalizeChangeState(bytes.toString("utf8")) : bytes);
  return hash.digest("hex");
}

async function listFiles(root: string, directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, directory), { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) {files.push(...(await listFiles(root, path)));}
    else {files.push(path);}
  }
  return files.toSorted(compareStrings);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
