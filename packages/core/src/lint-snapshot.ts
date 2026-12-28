import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gitReadOnlyEnv } from "./git-env";
import { withoutPrefix } from "./lint-operation";
import { isPathInside } from "./path";

/** Why a snapshot can't be read. `missing` means that it isn't here at all. */
export class LintSnapshotError extends Error {
  constructor(message: string, readonly state: "missing" | "unusable" = "missing") {
    super(message);
  }
}

/** A commit's tree of the workspace, by the ids that Git already has. */
export interface LintRevision {
  readonly commit: string;
  /** The workspace in its repository, with a slash after it, or nothing when it is the root. */
  readonly prefix: string;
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
  readonly kind: "directory" | "executable" | "file" | "link";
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
  return { commit, prefix, tree };
}

/** Copy a revision out of the object database. The checkout and the index are neither read nor changed. */
export async function withLintRevision<Result>(
  rootPath: string,
  { commit, prefix, tree }: LintRevision,
  use: (copy: LintSnapshotCopy) => Promise<Result>
): Promise<Result> {
  const { blobs, omitted } = await listTree(rootPath, ["-r", tree]);
  // Git reads the ignore files of every directory above the workspace too, and not one that is a link.
  const above = prefix.split("/").slice(0, -1).map((_name, index, names) => [...names.slice(0, index), ".gitignore"].join("/"));
  const ignores = above.length === 0 ? [] : (await listTree(rootPath, [commit, "--", ...above])).blobs.filter(({ kind }) => kind !== "link");
  const contents = await readBlobs(rootPath, [...new Set([...blobs, ...ignores].map(({ id }) => id))]);
  const read = ({ id, kind, path: file }: Blob): Entry => {
    const bytes = contents.get(id);
    if (bytes === undefined) throw new LintSnapshotError(`this clone does not have ${file} of the revision, and nothing was fetched`);
    return { bytes, kind, path: file };
  };
  return withCopy({ entries: blobs.map(read), ignores: ignores.map(read), omitted, prefix }, use);
}

interface Blob {
  readonly id: string;
  readonly kind: Entry["kind"];
  readonly path: string;
}

async function listTree(rootPath: string, args: readonly string[]): Promise<{ readonly blobs: readonly Blob[]; readonly omitted: readonly string[] }> {
  const listed = await git(rootPath, ["ls-tree", "-z", "--full-tree", ...args]);
  if (listed.code !== 0) throw new LintSnapshotError("this clone does not have the files of the revision, and nothing was fetched");
  const blobs: Blob[] = [];
  const omitted: string[] = [];
  for (const record of listed.stdout.toString("utf8").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const [mode = "", type, id = ""] = record.slice(0, tab).split(" ");
    const file = record.slice(tab + 1);
    if (type === "blob") blobs.push({ id, kind: mode === "120000" ? "link" : mode === "100755" ? "executable" : "file", path: file });
    else omitted.push(file);
  }
  return { blobs, omitted };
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
    const inside = (await readdir(path.join(real, at), { withFileTypes: true })).filter(({ name }) => name !== ".git" && name !== "node_modules");
    // A rule can depend on a directory that has nothing in it. Any other one is there with its files.
    if (inside.length === 0 && at !== "") entries.push({ bytes: Buffer.alloc(0), kind: "directory", path: at });
    for (const entry of inside) {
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
  return withCopy({ entries, ignores: [], omitted, prefix: "" }, use);
}

interface Snapshot {
  readonly entries: readonly Entry[];
  /** The ignore files above the workspace, from the root of its repository. */
  readonly ignores: readonly Entry[];
  readonly omitted: readonly string[];
  readonly prefix: string;
}

async function withCopy<Result>(
  { entries: given, ignores, omitted: leftOut, prefix }: Snapshot,
  use: (copy: LintSnapshotCopy) => Promise<Result>
): Promise<Result> {
  const entries = given.toSorted((left, right) => left.path < right.path ? -1 : 1);
  const strange = entries.find(({ path: file }) => !isSnapshotPath(file));
  if (strange !== undefined) throw new LintSnapshotError(`${JSON.stringify(strange.path)} is not a path that a snapshot can have here`, "unusable");
  const repository = await realpath(await mkdtemp(path.join(tmpdir(), "skillset-lint-snapshot-")));
  const rootPath = path.join(repository, prefix);
  try {
    await startRepository(repository);
    // Every directory first and every link last, so that nothing is made through a link.
    for (const { kind, path: file } of entries) {
      await placed(file, () => mkdir(path.join(rootPath, kind === "directory" ? file : path.dirname(file)), { recursive: true }));
    }
    await mkdir(rootPath, { recursive: true });
    for (const { bytes, path: file } of ignores) await writeFile(path.join(repository, file), bytes, { flag: "wx" });
    const links = entries.filter(({ kind }) => kind === "link");
    for (const { bytes, kind, path: file } of entries) {
      if (kind === "link" || kind === "directory") continue;
      const target = path.join(rootPath, file);
      await placed(file, () => writeFile(target, bytes, { flag: "wx" }));
      if (kind === "executable") await chmod(target, 0o755);
    }
    for (const { bytes, path: file } of links) await placed(file, () => symlink(bytes.toString("utf8"), path.join(rootPath, file)));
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
    return await use({ digest: digestOf([...ignores.map((ignore) => ({ ...ignore, path: `/${ignore.path}` })), ...entries], leftOut), omitted: omitted.toSorted(), rootPath });
  } finally {
    await rm(repository, { force: true, recursive: true });
  }
}

const WINDOWS_NAME = /[\u0000-\u001F"*:<>?\\|]|[ .]$|^(?:aux|con|nul|prn|(?:com|lpt)\d)(?:\.|$)/iu;

/**
 * Whether a path of a snapshot is one inside its copy on this system. Git
 * refuses the others when it makes a commit, or when Windows checks one out,
 * and an object database can hold them anyway.
 */
export const isSnapshotPath = (file: string, platform: NodeJS.Platform = process.platform): boolean =>
  file.split("/").every((name) => !["", ".", ".."].includes(name) && name.toLowerCase() !== ".git" && !(platform === "win32" && WINDOWS_NAME.test(name)));

/** Two names that this system takes for one can't both be here. */
async function placed(file: string, place: () => Promise<unknown>): Promise<void> {
  try {
    await place();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && ["EEXIST", "EISDIR", "ENOTDIR"].includes(String(error.code)))) throw error;
    throw new LintSnapshotError(`${JSON.stringify(file)} has the same place as another file of the snapshot`, "unusable");
  }
}

/**
 * Make the copy a repository, so that a render that asks Git what is ignored
 * is told by the snapshot's own files, and not by the checkout or this user's
 * excludes. Without Git, nothing is ignored, as in any other workspace.
 */
async function startRepository(repository: string): Promise<void> {
  const started = await git(repository, ["init", "--quiet", "--template="]).catch(() => undefined);
  if (started?.code === 0) await appendFile(path.join(repository, ".git", "config"), "[core]\n\texcludesFile =\n");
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
