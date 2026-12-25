import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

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

/** Write a commit's files under `files`, and list its symbolic links and submodules. */
async function checkOut(
  top: string,
  commit: string,
  directory: string,
  files: string
): Promise<readonly string[] | undefined> {
  const env = {
    GIT_INDEX_FILE: join(directory, "index"),
    // Linting makes no network calls, so files that were never fetched stay missing.
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_NO_LAZY_FETCH: "1",
  };
  // Git runs the repository's hook after it writes any index, this one included.
  const run = (...args: readonly string[]) => git(top, ["-c", "core.hooksPath=/dev/null", ...args], env);
  if ((await run("read-tree", commit)) === undefined) return undefined;
  const entries = await run("ls-files", "--stage", "-z");
  if (entries === undefined) return undefined;
  if ((await run("checkout-index", "--all", `--prefix=${files}/`)) === undefined) return undefined;
  return entries.split("\0").flatMap((entry) =>
    /^1[26]0000 /u.test(entry) ? [entry.slice(entry.indexOf("\t") + 1)] : []
  );
}

const describe = (reason: string, workspace: string, since: string): string =>
  `the workspace at ${JSON.stringify(since)} can't be compared: ${withoutPrefix(reason.replace(/^skillset: /u, "")).replaceAll(`${workspace}/`, "")}`;

const unavailable = (reason: string) => ({ reason, state: "unavailable" }) as const;
