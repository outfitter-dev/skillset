import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { gitReadOnlyEnv } from "@skillset/core/internal/git-env";

import { CatalogRouteError } from "./contract";

/** No user, system, or injected setting reaches the scratch repository. */
const ISOLATED = { GIT_CONFIG_COUNT: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_PARAMETERS: "" };

async function git(directory: string, args: readonly string[], extra: Readonly<Record<string, string>> = {}): Promise<string> {
  const child = Bun.spawn(["git", "--no-replace-objects", "-C", directory, ...args], {
    // Every command is offline, so an object a partial clone never fetched is an error, from the first lookup on.
    env: { ...gitReadOnlyEnv(), ...extra, GIT_NO_LAZY_FETCH: "1" },
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new CatalogRouteError(`catalog-routes: git ${args.join(" ")} failed: ${stderr.trim()}`);
  return stdout.trim();
}

export interface CheckedOut {
  readonly commit: string;
  /** The directory that holds the files of the commit. */
  readonly root: string;
  readonly tree: string;
}

/**
 * Write every file of a commit under `scratch`, with the bytes Git stores. Git
 * runs in an empty repository that borrows the objects, so the checkout, its
 * index, and its settings have no part in it. `git archive` is not used,
 * because it leaves out paths marked `export-ignore`.
 */
export async function checkOutCommit(repo: string, rev: string, scratch: string): Promise<CheckedOut> {
  const commit = await git(repo, ["rev-parse", "--verify", `${rev}^{commit}`]);
  const tree = await git(repo, ["rev-parse", "--verify", `${commit}^{tree}`]);
  const objects = await git(repo, ["rev-parse", "--git-path", "objects"]);
  const format = await git(repo, ["rev-parse", "--show-object-format"]);
  const [repository, root] = [path.join(scratch, "repository"), path.join(scratch, "tree")];
  await mkdir(root);
  await git(scratch, ["init", "--quiet", "--bare", "--template=", `--object-format=${format}`, repository], ISOLATED);
  // These attributes win over any the commit holds, so no line ending, keyword or encoding is rewritten.
  await mkdir(path.join(repository, "info"), { recursive: true });
  await writeFile(path.join(repository, "info/attributes"), "* -text -ident -filter -working-tree-encoding\n");
  const env = {
    ...ISOLATED,
    GIT_DIR: repository,
    GIT_OBJECT_DIRECTORY: path.resolve(repo, objects),
    GIT_WORK_TREE: root,
  };
  await git(root, ["read-tree", tree], env);
  await git(root, ["checkout-index", "--all"], env);
  return { commit, root, tree };
}
