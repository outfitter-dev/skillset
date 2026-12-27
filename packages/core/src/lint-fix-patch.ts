import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { LintFixCandidate } from "@skillset/schema";

import { gitSafeEnv } from "./git-env";
import { PACKAGE_MANIFESTS } from "./lint-package-files";
import { isRelativePathInside } from "./path";
import type { SourceMutationOperation } from "./source-rename-types";
import type { BuildGraph } from "./types";

const run = promisify(execFile);

/** Why a patch can't be tried. The message is for the person who wrote it. */
export class LintFixPatchError extends Error {}

type Entry = { readonly bytes: Buffer; readonly mode: number } | { readonly link: string } | "other";

/**
 * Apply one patch to a disposable copy of the authored source, and give each
 * file it changes with the operations that make the same change. The copy has
 * no output, release records, cache, or file of the lint policy, so a patch to
 * one of those doesn't apply. `policyPaths` is every file the policy comes from,
 * because a policy may extend one kept beside the source. Git applies the patch, with a configuration that can't change its
 * bytes. Nothing in the workspace is written.
 */
export async function readLintFixPatch(
  graph: BuildGraph,
  patch: string,
  policyPaths: readonly string[]
): Promise<{ readonly files: LintFixCandidate["files"]; readonly operations: readonly SourceMutationOperation[] }> {
  const holding = await realpath(await mkdtemp(path.join(tmpdir(), "skillset-lint-fix-")));
  try {
    const copy = path.join(holding, "source");
    await mkdir(copy);
    await copySource(graph, copy, policyPaths);
    const before = await readTree(copy);
    const patchPath = path.join(holding, "fix.patch");
    await writeFile(patchPath, patch);
    await applyPatch(copy, patchPath, holding);
    return changesOf(graph, before, await readTree(copy), policyPaths);
  } finally {
    await rm(holding, { force: true, recursive: true });
  }
}

const relativeOf = (rootPath: string, given: string): string =>
  path.relative(rootPath, path.resolve(rootPath, given)).replaceAll(path.sep, "/");

const atOrBelow = (file: string, directory: string): boolean => file === directory || file.startsWith(`${directory}/`);

/** The root guidance that a workspace with `nativeAgents` authors in place, outside its source directory. */
const NATIVE_ROOT_RULES = "AGENTS.md";

/** Whether a path is authored source that a fix may change: not output, records, or anything that decides what lint reports. */
function isAuthored(graph: BuildGraph, file: string, policyPaths: readonly string[]): boolean {
  if (file === NATIVE_ROOT_RULES && graph.nativeRootRuleSource !== undefined) return true;
  const source = relativeOf(graph.rootPath, graph.sourceRootPath);
  if (source !== "" && !atOrBelow(file, source)) return false;
  const inSource = source === "" ? file : file.slice(source.length + 1);
  const [first = ""] = inSource.split("/");
  return first !== "cache" && first !== "changes" && first !== ".git"
    && !file.split("/").includes("node_modules")
    && !policyPaths.includes(file)
    && !PACKAGE_MANIFESTS.some((name) => name === path.posix.basename(file))
    && path.posix.basename(file) !== "skillset.lock"
    && relativeOf(graph.rootPath, graph.rootConfigPath) !== file
    && relativeOf(graph.rootPath, graph.rootManifestPath) !== file
    && !graph.outputRoots.some((output) => {
      const directory = relativeOf(graph.rootPath, output);
      // An output root that holds the source, such as the workspace itself, says nothing about a file in the source.
      return directory !== "" && !atOrBelow(source, directory) && atOrBelow(file, directory);
    });
}

async function copySource(graph: BuildGraph, copy: string, policyPaths: readonly string[]): Promise<void> {
  const source = relativeOf(graph.rootPath, graph.sourceRootPath);
  if (source !== "" && !isRelativePathInside(source, { path: path.posix })) throw new LintFixPatchError("the authored source is outside the workspace");
  await cp(graph.sourceRootPath, path.join(copy, source), {
    filter: (from) => from === graph.sourceRootPath || isAuthored(graph, relativeOf(graph.rootPath, from), policyPaths),
    recursive: true,
    // Kept as it is, so that a patch can't reach through a link to a file outside the copy.
    verbatimSymlinks: true,
  });
  if (graph.nativeRootRuleSource !== undefined) await cp(path.join(graph.rootPath, NATIVE_ROOT_RULES), path.join(copy, NATIVE_ROOT_RULES), { force: true, verbatimSymlinks: true });
}

async function applyPatch(copy: string, patchPath: string, ceiling: string): Promise<void> {
  try {
    await run(
      "git",
      ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "apply.ignoreWhitespace=no", "apply", "--whitespace=nowarn", patchPath],
      // Outside any repository Git applies to plain files, and a `.git` above the temporary directory must not count.
      { cwd: copy, env: { ...gitSafeEnv(), GIT_CEILING_DIRECTORIES: ceiling, LC_ALL: "C" } }
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new LintFixPatchError("Git is needed to apply a patch, and it could not be started");
    const said = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    throw new LintFixPatchError(`the patch does not apply to the authored source: ${said.replaceAll(patchPath, "the patch").replaceAll(/^error: /gmu, "") || "Git gave no reason"}`);
  }
}

async function readTree(root: string, at = ""): Promise<ReadonlyMap<string, Entry>> {
  const tree = new Map<string, Entry>();
  for (const entry of await readdir(path.join(root, at), { withFileTypes: true })) {
    const file = path.posix.join(at, entry.name);
    if (entry.isDirectory()) for (const [name, value] of await readTree(root, file)) tree.set(name, value);
    else if (entry.isFile()) tree.set(file, { bytes: await readFile(path.join(root, file)), mode: (await stat(path.join(root, file))).mode & 0o777 });
    else if (entry.isSymbolicLink()) tree.set(file, { link: await readlink(path.join(root, file)) });
    else tree.set(file, "other");
  }
  return tree;
}

const isFile = (entry: Entry): entry is Extract<Entry, { readonly bytes: Buffer }> => entry !== "other" && "bytes" in entry;

function isSame(old: Entry | undefined, now: Entry | undefined): boolean {
  if (old === now) return true;
  if (old === undefined || now === undefined || old === "other" || now === "other") return false;
  if ("link" in old || "link" in now) return "link" in old && "link" in now && old.link === now.link;
  return old.mode === now.mode && old.bytes.equals(now.bytes);
}

function changesOf(graph: BuildGraph, before: ReadonlyMap<string, Entry>, after: ReadonlyMap<string, Entry>, policyPaths: readonly string[]) {
  const files: LintFixCandidate["files"][number][] = [];
  const operations: SourceMutationOperation[] = [];
  for (const file of [...new Set([...before.keys(), ...after.keys()])].toSorted()) {
    const [old, now] = [before.get(file), after.get(file)];
    if (isSame(old, now)) continue;
    if (!isAuthored(graph, file, policyPaths)) throw new LintFixPatchError(`the patch changes ${file}, which is not authored source`);
    if ((old !== undefined && !isFile(old)) || (now !== undefined && !isFile(now))) throw new LintFixPatchError(`the patch changes ${file}, which is not a regular file`);
    files.push({ change: old === undefined ? "added" : now === undefined ? "removed" : "changed", path: file });
    operations.push(now === undefined ? { kind: "delete", path: file } : { content: textOf(file, now.bytes), kind: "update", mode: now.mode, path: file });
  }
  if (files.length === 0) throw new LintFixPatchError("the patch changes nothing");
  return { files, operations };
}

function textOf(file: string, bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    throw new LintFixPatchError(`the patch leaves ${file} with text that is not valid UTF-8`, { cause: error });
  }
}
