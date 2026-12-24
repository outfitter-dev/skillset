import type { LintChangedPath } from "@skillset/core/internal/lint-selection";
import type { LintObservation } from "@skillset/schema";

import { gitReadOnlyEnv } from "./git-env";

/**
 * Every file under `rootPath` that differs from where `HEAD` left `since`:
 * committed, staged, unstaged and untracked. Paths are relative to `rootPath`.
 * `readChangedFilesFromGit` compares commits only, so it cannot see edits that
 * are still in the working tree.
 */
export async function readWorkingChanges(
  rootPath: string,
  since: string
): Promise<LintObservation<readonly LintChangedPath[]>> {
  const unavailable = (reason: string) => ({ reason, state: "unavailable" }) as const;
  if ((await git(rootPath, ["rev-parse", "--is-inside-work-tree"])) === undefined) {
    return unavailable("the workspace is not in a Git working tree");
  }
  const baseline = await git(rootPath, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${since}^{commit}`]);
  if (baseline === undefined) return unavailable(`Git cannot find a commit for ${JSON.stringify(since)}`);
  const mergeBase = await git(rootPath, ["merge-base", "HEAD", baseline.trim()]);
  if (mergeBase === undefined) {
    return unavailable(`HEAD has no merge base with ${JSON.stringify(since)}; a shallow clone may need more history`);
  }
  const [tracked, untracked] = await Promise.all([
    git(rootPath, ["diff", "--name-status", "--no-renames", "--relative", "-z", mergeBase.trim(), "--"]),
    git(rootPath, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (tracked === undefined || untracked === undefined) return unavailable("Git could not list the changed files");

  const changes = new Map<string, LintChangedPath>();
  const fields = tracked.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1] ?? "";
    changes.set(path, { deleted: fields[index] === "D", path });
  }
  // A file removed from the index but still on disk is untracked, not gone.
  for (const path of untracked.split("\0").filter((entry) => entry !== "")) changes.set(path, { deleted: false, path });
  return { state: "observed", value: [...changes.values()] };
}

/** Standard output, or `undefined` when Git fails or is not installed. */
async function git(rootPath: string, args: readonly string[]): Promise<string | undefined> {
  try {
    const child = Bun.spawn(["git", "-C", rootPath, ...args], {
      env: gitReadOnlyEnv(),
      stderr: "ignore",
      stdout: "pipe",
    });
    const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    return exitCode === 0 ? stdout : undefined;
  } catch {
    return undefined;
  }
}
