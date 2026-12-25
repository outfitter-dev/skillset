import { lstat } from "node:fs/promises";
import { join } from "node:path";

import { loadLintPolicy } from "@skillset/core/internal/lint-policy-files";
import { InputValidationError } from "@skillset/core/internal/input-validation-error";
import { isMissingPathError, MISSING_PATH_ENOENT_OR_ENOTDIR } from "@skillset/core/internal/fs-existence";
import type { LintChangedPath } from "@skillset/core/internal/lint-selection";
import type { ResolvedLintPolicy } from "@skillset/lint";
import { LintPolicyError, type LintObservation } from "@skillset/schema";

import { gitReadOnlyEnv } from "./git-env";

/**
 * Every file under `rootPath` that differs from where `HEAD` left `since`:
 * committed, staged, unstaged and untracked. Paths are relative to `rootPath`.
 * Git has no history for a file it ignores, so an ignored file in one of the
 * `sources` is listed as `ignored`. A repository inside this one is one path
 * that ends in `/`, because Git does not list its files. `readChangedFilesFromGit` compares commits
 * only, so it cannot see edits that are still in the working tree.
 */
export async function readWorkingChanges(
  rootPath: string,
  since: string,
  sources: readonly string[]
): Promise<LintObservation<readonly LintChangedPath[]>> {
  const baseline = await findBaseline(rootPath, since);
  if (baseline.state !== "observed") return baseline;
  // Lint reads the executable bit from disk, so a checkout that tells Git to
  // ignore it must still list a file that lost it. Windows has no such bit.
  const fileMode = process.platform === "win32" ? [] : ["-c", "core.fileMode=true"];
  const list = ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z"];
  const [tracked, untracked, ignored] = await Promise.all([
    // By default `git diff` rewrites the index when a file was touched but not edited.
    git(rootPath, ["-c", "diff.autoRefreshIndex=false", ...fileMode, "diff", "--name-status", "--no-renames", "--ignore-submodules=none", "--relative", "-z", baseline.value, "--"]),
    git(rootPath, list),
    git(rootPath, [...list, "--ignored", "--", ...sources]),
  ]);
  if (tracked === undefined || untracked === undefined || ignored === undefined) return { reason: "Git could not list the changed files", state: "unavailable" };

  const changes = new Map<string, LintChangedPath>();
  const fields = tracked.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1] ?? "";
    const status = fields[index];
    changes.set(path, {
      kind: status === "A" ? "added" : status === "D" ? "deleted" : "modified",
      // Git names a submodule without a slash.
      path: await isDirectory(join(rootPath, path)) ? `${path}/` : path,
    });
  }
  // A file removed from the index but still on disk is untracked or ignored, not gone.
  for (const path of entries(untracked)) changes.set(path, { kind: changes.has(path) ? "modified" : "added", path });
  for (const path of entries(ignored)) changes.set(path, { kind: "ignored", path });
  return { state: "observed", value: [...changes.values()] };
}

/**
 * The lint policy where `HEAD` left `since`, or `undefined` when there was
 * none. A policy that this version cannot read is unavailable, with the reason.
 */
export async function readBaselinePolicy(
  rootPath: string,
  since: string
): Promise<LintObservation<ResolvedLintPolicy | undefined>> {
  const baseline = await findBaseline(rootPath, since);
  if (baseline.state !== "observed") return baseline;
  try {
    return { state: "observed", value: await loadLintPolicy(rootPath, (file) => readCommitted(rootPath, baseline.value, file)) };
  } catch (error) {
    if (!(error instanceof InputValidationError)) throw error;
    return { reason: error.message.replace(/^skillset: /u, ""), state: "unavailable" };
  }
}

/** A policy file as committed. Paths are relative to `rootPath`, which can be below the repository's root. */
async function readCommitted(rootPath: string, commit: string, file: string): Promise<string | undefined> {
  const entry = await git(rootPath, ["--literal-pathspecs", "ls-tree", "-z", commit, "--", file]);
  if (entry === undefined) throw new LintPolicyError(`Git could not look up ${file}`);
  if (entry === "") return undefined;
  const [mode = "", type, object = ""] = entry.split(/[ \t]/u);
  if (type !== "blob" || mode === "120000") throw new LintPolicyError(`${file} was not a regular file`);
  const text = await git(rootPath, ["cat-file", "blob", object]);
  if (text === undefined) throw new LintPolicyError(`Git could not read ${file}`);
  return text;
}

/** The commit where `HEAD` left `since`. */
export async function findBaseline(rootPath: string, since: string): Promise<LintObservation<string>> {
  const unavailable = (reason: string) => ({ reason, state: "unavailable" }) as const;
  if (Bun.which("git", { PATH: process.env.PATH ?? "" }) === null) return unavailable("Git is not installed, or is not on PATH");
  if ((await git(rootPath, ["rev-parse", "--is-inside-work-tree"])) === undefined) {
    return unavailable("the workspace is not in a Git working tree");
  }
  const commit = await git(rootPath, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${since}^{commit}`]);
  if (commit === undefined) return unavailable(`Git cannot find a commit for ${JSON.stringify(since)}`);
  const mergeBase = await git(rootPath, ["merge-base", "HEAD", commit.trim()]);
  if (mergeBase === undefined) {
    return unavailable(`HEAD has no merge base with ${JSON.stringify(since)}; a shallow clone may need more history`);
  }
  return { state: "observed", value: mergeBase.trim() };
}

/** A path that cannot be read counts as a directory, so everything is selected. */
async function isDirectory(path: string): Promise<boolean> {
  return lstat(path).then(
    (entry) => entry.isDirectory(),
    (error: unknown) => !isMissingPathError(error, MISSING_PATH_ENOENT_OR_ENOTDIR)
  );
}

function entries(output: string): readonly string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/** Standard output, or `undefined` when Git fails. `extra` adds to a clean environment. */
export async function git(
  rootPath: string,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {}
): Promise<string | undefined> {
  try {
    const child = Bun.spawn(["git", "-C", rootPath, ...args], {
      env: { ...gitReadOnlyEnv(), ...extra },
      stderr: "ignore",
      stdout: "pipe",
    });
    const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    return exitCode === 0 ? stdout : undefined;
  } catch {
    return undefined;
  }
}
