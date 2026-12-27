import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gitReadOnlyEnv } from "./git-env";
import { withoutPrefix } from "./lint-operation";
import { isPathInside, isRelativePathInside } from "./path";

/** Why a snapshot can't be read. `missing` means that it isn't here at all. */
export class LintSnapshotError extends Error {
  constructor(message: string, readonly state: "missing" | "unusable" = "missing") {
    super(message);
  }
}

/** A commit's tree of the workspace, by the ids that Git already has. */
export interface LintRevision {
  readonly commit: string;
  readonly tree: string;
}

/** One disposable copy of a snapshot, there until the callback that got it returns. */
export interface LintSnapshotCopy {
  readonly digest: string;
  readonly omitted: readonly string[];
  readonly rootPath: string;
}

interface Entry {
  /** The target, for a link. */
  readonly bytes: Buffer;
  readonly kind: "executable" | "file" | "link";
  readonly path: string;
}

/** A message about a copy, as one about the snapshot. */
export const withoutCopyPath = (message: string, copyRoot: string): string =>
  withoutPrefix(message).replaceAll(`${copyRoot}${path.sep}`, "").replaceAll(copyRoot, ".");

/** Find a revision in this clone. A branch can move while a replay runs, so everything after this uses the ids. */
export async function resolveLintRevision(rootPath: string, revision: string): Promise<LintRevision> {
  if (revision.startsWith("-")) throw new LintSnapshotError(`${JSON.stringify(revision)} is not a revision`);
  const line = async (...args: readonly string[]): Promise<string | undefined> => {
    const { code, stdout } = await git(rootPath, args);
    return code === 0 ? stdout.toString("utf8").replace(/\n$/u, "") : undefined;
  };
  const prefix = await line("rev-parse", "--show-prefix");
  if (prefix === undefined) throw new LintSnapshotError("the workspace is not in a Git repository");
  const commit = await line("rev-parse", "--verify", "--quiet", `${revision}^{commit}`);
  if (commit === undefined) throw new LintSnapshotError(`${revision} names no commit in this clone; nothing was fetched`);
  const tree = await line("rev-parse", "--verify", "--quiet", `${commit}:${prefix.replace(/\/$/u, "")}`);
  if (tree === undefined) throw new LintSnapshotError(`${commit} does not have ${prefix}, where the workspace is`);
  return { commit, tree };
}

/** Copy a revision out of the object database. The checkout and the index are neither read nor changed. */
export async function withLintRevision<Result>(
  rootPath: string,
  { tree }: LintRevision,
  use: (copy: LintSnapshotCopy) => Promise<Result>
): Promise<Result> {
  const listed = await git(rootPath, ["ls-tree", "-r", "-z", "--full-tree", tree]);
  if (listed.code !== 0) throw new LintSnapshotError("this clone does not have the files of the revision, and nothing was fetched");
  const blobs: { readonly id: string; readonly kind: Entry["kind"]; readonly path: string }[] = [];
  const omitted: string[] = [];
  for (const record of listed.stdout.toString("utf8").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const [mode = "", type, id = ""] = record.slice(0, tab).split(" ");
    const file = record.slice(tab + 1);
    if (type === "blob") blobs.push({ id, kind: mode === "120000" ? "link" : mode === "100755" ? "executable" : "file", path: file });
    else omitted.push(file);
  }
  const contents = await readBlobs(rootPath, [...new Set(blobs.map(({ id }) => id))]);
  return withCopy(blobs.map(({ id, kind, path: file }) => {
    const bytes = contents.get(id);
    if (bytes === undefined) throw new LintSnapshotError(`this clone does not have ${file} of the revision, and nothing was fetched`);
    return { bytes, kind, path: file };
  }), omitted, use);
}

/** Copy a fixture directory of the workspace, without `.git` and `node_modules`. */
export async function withLintFixture<Result>(
  rootPath: string,
  fixture: string,
  use: (copy: LintSnapshotCopy) => Promise<Result>
): Promise<Result> {
  const from = path.join(rootPath, fixture);
  const real = await realpath(from).catch(() => undefined);
  if (real === undefined || !(await lstat(real)).isDirectory()) throw new LintSnapshotError(`${fixture} is not a directory in the workspace`);
  if (!isPathInside(rootPath, real, { allowEqual: true })) throw new LintSnapshotError(`${fixture} leads outside the workspace`, "unusable");
  const entries: Entry[] = [];
  const omitted: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(path.join(real, at), { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const file = path.posix.join(at, entry.name);
      const full = path.join(real, file);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isSymbolicLink()) entries.push({ bytes: Buffer.from(await readlink(full)), kind: "link", path: file });
      else if (entry.isFile()) {
        entries.push({ bytes: await readFile(full), kind: ((await lstat(full)).mode & 0o111) === 0 ? "file" : "executable", path: file });
      } else omitted.push(file);
    }
  };
  await walk("");
  return withCopy(entries, omitted, use);
}

async function withCopy<Result>(
  given: readonly Entry[],
  leftOut: readonly string[],
  use: (copy: LintSnapshotCopy) => Promise<Result>
): Promise<Result> {
  const entries = given.toSorted((left, right) => left.path < right.path ? -1 : 1);
  const rootPath = await realpath(await mkdtemp(path.join(tmpdir(), "skillset-lint-snapshot-")));
  try {
    const placeOf = async (file: string): Promise<string> => {
      // Git refuses such a name when it makes one, and an object database can hold it anyway.
      if (!isRelativePathInside(path.posix.normalize(file), { path: path.posix }) || file.split("/").includes("..")) {
        throw new LintSnapshotError(`${JSON.stringify(file)} is not a path inside the snapshot`, "unusable");
      }
      const target = path.join(rootPath, file);
      await mkdir(path.dirname(target), { recursive: true });
      return target;
    };
    const links = entries.filter(({ kind }) => kind === "link");
    for (const { bytes, kind, path: file } of entries) {
      if (kind === "link") continue;
      const target = await placeOf(file);
      await writeFile(target, bytes, { flag: "wx" });
      if (kind === "executable") await chmod(target, 0o755);
    }
    // After every file, so that no file is written through a link.
    for (const { bytes, path: file } of links) await symlink(bytes.toString("utf8"), await placeOf(file));
    const omitted = [...leftOut];
    for (const { path: file } of links) {
      const place = path.join(rootPath, file);
      // One that leads nowhere inside the snapshot led nowhere in the original too.
      const reached = await realpath(place).catch(async () => path.resolve(path.dirname(place), await readlink(place)));
      if (isPathInside(rootPath, reached, { allowEqual: true })) continue;
      omitted.push(file);
    }
    // Together, because one link can lead out only through another.
    for (const file of omitted) await rm(path.join(rootPath, file), { force: true });
    return await use({ digest: digestOf(entries, leftOut), omitted: omitted.toSorted(), rootPath });
  } finally {
    await rm(rootPath, { force: true, recursive: true });
  }
}

function digestOf(entries: readonly Entry[], omitted: readonly string[]): string {
  const hash = createHash("sha256");
  for (const { bytes, kind, path: file } of entries) {
    hash.update(JSON.stringify([kind, file, createHash("sha256").update(bytes).digest("hex")]));
  }
  return `sha256:${hash.update(JSON.stringify(omitted.toSorted())).digest("hex")}`;
}

/** The raw bytes of each object, with no filter or text conversion that a repository could configure. */
async function readBlobs(rootPath: string, ids: readonly string[]): Promise<ReadonlyMap<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  if (ids.length === 0) return contents;
  const { stdout } = await git(rootPath, ["cat-file", "--batch"], `${ids.join("\n")}\n`);
  let at = 0;
  while (at < stdout.length) {
    const end = stdout.indexOf(10, at);
    if (end === -1) break;
    const [id = "", type, size] = stdout.toString("utf8", at, end).split(" ");
    at = end + 1;
    if (type !== "blob") continue;
    const length = Number(size);
    contents.set(id, stdout.subarray(at, at + length));
    at += length + 1;
  }
  return contents;
}

async function git(cwd: string, args: readonly string[], input = ""): Promise<{ readonly code: number | null; readonly stdout: Buffer }> {
  return await new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-replace-objects", ...args], {
      cwd,
      // A partial clone fetches what it lacks. GIT_NO_LAZY_FETCH stops that, and an older Git obeys GIT_ALLOW_PROTOCOL.
      env: gitReadOnlyEnv({ ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) => reject("code" in error && error.code === "ENOENT"
      ? new LintSnapshotError("Git is needed to read a revision, and it could not be started")
      : error));
    child.on("close", (code) => resolve({ code, stdout: Buffer.concat(chunks) }));
    // Git can end before it reads everything, and its exit code already says so.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
