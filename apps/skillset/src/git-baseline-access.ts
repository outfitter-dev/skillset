import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { MISSING_PATH_ENOENT_OR_ENOTDIR, pathExists } from "@skillset/core/internal/fs-existence";
import { accessOf } from "@skillset/core/internal/lint-access";
import { observeWorkspace } from "@skillset/core/internal/lint-facts";
import { withoutPrefix } from "@skillset/core/internal/lint-operation";
import { isPathInside, logicalDiagnosticPath } from "@skillset/core/internal/path";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type { BuildGraph } from "@skillset/core/internal/types";
import type { LintAccessByUnit } from "@skillset/lint";
import type { LintObservation } from "@skillset/schema";

import { findBaseline, git } from "./git-changes";

/**
 * What each unit could do where `HEAD` left `since`. The files of that commit
 * are written to a temporary directory and rendered there, so the comparison
 * covers inherited settings and shared text. The repository, its index, and
 * its working tree stay as they are.
 */
export async function readBaselineAccess(
  graph: BuildGraph,
  since: string
): Promise<LintObservation<LintAccessByUnit>> {
  const baseline = await findBaseline(graph.rootPath, since);
  if (baseline.state !== "observed") return baseline;
  const top = (await git(graph.rootPath, ["rev-parse", "--show-toplevel"]))?.replace(/\r?\n$/u, "");
  if (top === undefined) return unavailable("Git could not find the top of the repository");
  const directory = await mkdtemp(join(tmpdir(), "skillset-baseline-")).then((created) => realpath(created)).catch(() => undefined);
  if (directory === undefined) return unavailable("a temporary directory for the baseline can't be created");
  try {
    const files = join(directory, "files");
    await mkdir(files);
    const special = await checkOut(top, baseline.value, directory, files);
    if (special === undefined) return unavailable(`Git could not write out the files at ${JSON.stringify(since)}`);
    const workspace = join(files, relative(await realpath(top), await realpath(graph.rootPath)));
    // The workspace itself can be new.
    const config = logicalDiagnosticPath(graph.rootPath, graph.rootConfigPath);
    const source = logicalDiagnosticPath(graph.rootPath, graph.sourceRootPath);
    const existed = await Promise.all([config, source].map((path) =>
      pathExists(join(workspace, path), { missing: MISSING_PATH_ENOENT_OR_ENOTDIR, probe: "lstat" })
    ));
    if (!existed.includes(true)) {
      return { state: "observed", value: new Map() };
    }
    return await accessIn(workspace, files, special, since);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

async function accessIn(
  workspace: string,
  files: string,
  special: readonly string[],
  since: string
): Promise<LintObservation<LintAccessByUnit>> {
  try {
    const graph = await loadBuildGraph(workspace);
    // A link can lead out of the copy, and a submodule is empty in it. Either would hide what was there.
    const inputs = [graph.rootConfigPath, graph.rootManifestPath, ...graph.externalInputPaths];
    const hidden = special.find((path) => {
      const link = join(files, path);
      return isPathInside(graph.sourceRootPath, link, { allowEqual: true }) ||
        inputs.some((input) => isPathInside(link, input, { allowEqual: true }));
    });
    if (hidden !== undefined) return unavailable(`${hidden} at ${JSON.stringify(since)} is a symbolic link or a submodule`);
    const access = accessOf(graph, await observeWorkspace(graph));
    return access.state === "observed" ? access : unavailable(describe(access.reason, workspace, since));
  } catch (error) {
    return unavailable(describe(error instanceof Error ? error.message : String(error), workspace, since));
  }
}

/**
 * Write a commit's files under `files`, and list its symbolic links and
 * submodules. Git runs in an empty repository that borrows the objects, so
 * hooks, filters, and other settings of the real one have no part in it.
 */
async function checkOut(
  top: string,
  commit: string,
  directory: string,
  files: string
): Promise<readonly string[] | undefined> {
  const isolated = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const [objects, format] = await Promise.all([
    git(top, ["rev-parse", "--git-path", "objects"]),
    git(top, ["rev-parse", "--show-object-format"]),
  ]);
  if (objects === undefined || format === undefined) return undefined;
  const repository = join(directory, "repository");
  const created = await git(directory, ["init", "--quiet", "--bare", "--template=", `--object-format=${format.trim()}`, repository], isolated);
  if (created === undefined) return undefined;
  const env = {
    ...isolated,
    GIT_DIR: repository,
    // Linting makes no network calls, so objects that were never fetched stay missing.
    GIT_NO_LAZY_FETCH: "1",
    GIT_OBJECT_DIRECTORY: resolve(top, objects.replace(/\r?\n$/u, "")),
    GIT_WORK_TREE: files,
  };
  if ((await git(files, ["read-tree", commit], env)) === undefined) return undefined;
  const entries = await git(files, ["ls-files", "--stage", "-z"], env);
  if (entries === undefined) return undefined;
  if ((await git(files, ["checkout-index", "--all"], env)) === undefined) return undefined;
  return entries.split("\0").flatMap((entry) =>
    /^1[26]0000 /u.test(entry) ? [entry.slice(entry.indexOf("\t") + 1)] : []
  );
}

const describe = (reason: string, workspace: string, since: string): string =>
  `the workspace at ${JSON.stringify(since)} can't be compared: ${withoutPrefix(reason.replace(/^skillset: /u, "")).replaceAll(`${workspace}/`, "")}`;

const unavailable = (reason: string) => ({ reason, state: "unavailable" }) as const;
