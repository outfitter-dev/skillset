import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
/**
 * Repository identity for the XDG state key: a readable slug plus a
 * collision-resistant hash. A plain repo slug is insufficient — two forks or
 * two local clones can share one — so the hash incorporates the normalized
 * remote identity AND the checkout's git common-directory identity, with an
 * explicit local-only fallback when no remote exists.
 */
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

import { isolatedGitEnv } from "../git-env";

export interface RepoIdentity {
  /** Normalized remote identity (e.g. "github.com/outfitter-dev/biner"), or null. */
  readonly remote: string | null;
  /** Resolved git common directory (shared by all worktrees of a checkout). */
  readonly gitCommonDir: string;
  /**
   * Resolved per-worktree git directory. A linked worktree has its own, so
   * its generated files keep their own history; for the main checkout it
   * equals `gitCommonDir` and may be omitted.
   */
  readonly gitDir?: string;
  /** Human-readable repo name (remote tail or directory basename). */
  readonly name: string;
}

/** Normalize a git remote URL to host/path form. */
export const normalizeRemoteUrl = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let hostPath: string | null = null;

  const scp = /^(?:[^@/]+@)?(?<host>[^:/]+):(?<path>.+)$/u;
  const url =
    /^[a-z+]+:\/\/(?:[^@/]+@)?(?<host>[^/:]+)(?::\d+)?\/(?<path>.+)$/iu;

  const urlMatch = trimmed.match(url);
  const scpMatch = trimmed.match(scp);
  if (
    urlMatch?.groups?.host !== undefined &&
    urlMatch.groups.path !== undefined
  ) {
    hostPath = `${urlMatch.groups.host.toLowerCase()}/${urlMatch.groups.path}`;
  } else if (
    !trimmed.includes("://") &&
    scpMatch?.groups?.host !== undefined &&
    scpMatch.groups.path !== undefined
  ) {
    hostPath = `${scpMatch.groups.host.toLowerCase()}/${scpMatch.groups.path}`;
  } else {
    // Local path remotes have no durable remote identity.
    return null;
  }

  hostPath = hostPath.replace(/\/+$/u, "").replace(/\.git$/u, "");
  return hostPath;
};

/** The directory has no Git repository, so there is no local history to read. */
export class NotARepositoryError extends Error {}

type GitRead =
  | { readonly kind: "ok"; readonly out: string }
  /** Git ran and answered with a non-zero exit code. */
  | { readonly kind: "exit"; readonly code: number; readonly reason: string }
  /** Git did not start, was killed, or ran out of time. */
  | { readonly kind: "failed"; readonly reason: string };

const GIT_TIMEOUT_MS = 2000;

const git = (
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv
): GitRead => {
  // Engine callers may supply only XDG settings; preserve inherited executable discovery.
  const clean = isolatedGitEnv({ ...process.env, ...env });
  const search = (clean["PATH"] ?? "")
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .join(path.delimiter);
  if (search.length === 0) {
    return { kind: "failed", reason: "PATH has no absolute directory" };
  }
  const proc = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=false",
      ...args,
    ],
    {
      cwd,
      encoding: "utf-8",
      env: {
        ...clean,
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        PATH: search,
      },
      maxBuffer: 262_144,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    }
  );
  if (proc.status === 0) {
    return { kind: "ok", out: (proc.stdout ?? "").trim() };
  }
  if (proc.status === null) {
    const reason = proc.error?.message ?? `stopped by ${proc.signal}`;
    return { kind: "failed", reason };
  }
  const [detail = ""] = (proc.stderr ?? "").trim().split("\n");
  const reason = `exit code ${proc.status}${detail.length > 0 ? `: ${detail}` : ""}`;
  return { code: proc.status, kind: "exit", reason };
};

/** Whether a `.git` directory entry is missing, as opposed to unreadable. */
const missingGitEntry = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * Whether `root` or a parent directory holds a `.git` entry. Uses `lstat` so a
 * dangling symlink still counts as present, and rethrows operational errors
 * instead of treating them as absence.
 */
const hasGitEntry = (root: string): boolean => {
  try {
    lstatSync(path.join(root, ".git"));
    return true;
  } catch (error) {
    if (!missingGitEntry(error)) {
      throw error;
    }
  }
  const parent = path.dirname(root);
  return parent !== root && hasGitEntry(parent);
};

const gitDirectory = (
  repoRoot: string,
  flag: "--git-common-dir" | "--git-dir",
  env: NodeJS.ProcessEnv
): string => {
  const read = git(repoRoot, ["rev-parse", flag], env);
  if (read.kind === "ok" && read.out.length > 0) {
    return realpathSync(gitCommonDirPath(repoRoot, read.out));
  }
  if (!hasGitEntry(path.resolve(repoRoot))) {
    throw new NotARepositoryError(`${repoRoot} is not a git repository`);
  }
  const reason = read.kind === "ok" ? "no output" : read.reason;
  throw new Error(`git rev-parse ${flag} failed (${reason})`);
};

/** The configured origin URL, or null when the repository has none. */
const originUrl = (repoRoot: string, env: NodeJS.ProcessEnv): string | null => {
  const read = git(repoRoot, ["config", "--get", "remote.origin.url"], env);
  if (read.kind === "ok") {
    return read.out;
  }
  // `git config --get` exits 1 when the key is not set.
  if (read.kind === "exit" && read.code === 1) {
    return null;
  }
  throw new Error(`git config --get remote.origin.url failed (${read.reason})`);
};

/** Resolve Git's common-dir output without misclassifying Windows absolutes. */
export const gitCommonDirPath = (repoRoot: string, raw: string): string => {
  const windowsAbsolute =
    /^[A-Za-z]:[\\/]/u.test(raw) || /^\\\\[^\\]+\\[^\\]+/u.test(raw);
  return path.isAbsolute(raw) || windowsAbsolute
    ? raw
    : path.resolve(repoRoot, raw);
};

/**
 * Gather identity from a repo root by asking git (read-only). Throws
 * `NotARepositoryError` when there is no repository, and any other error when
 * Git could not answer; the two must not be confused, because a repository
 * whose identity is unknown may still have local history.
 */
export const gatherRepoIdentity = (
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env
): RepoIdentity => {
  const commonDir = gitDirectory(repoRoot, "--git-common-dir", env);
  const gitDir = gitDirectory(repoRoot, "--git-dir", env);
  const remoteRaw = originUrl(repoRoot, env);
  const remote = remoteRaw === null ? null : normalizeRemoteUrl(remoteRaw);
  const name =
    remote?.split("/").at(-1) ?? path.basename(realpathSync(repoRoot));
  return { gitCommonDir: commonDir, gitDir, name, remote };
};

/** `<slug>-<hash12>` — readable, collision-resistant, filesystem-safe. */
export const stateKey = (identity: RepoIdentity): string => {
  const slug =
    identity.name
      .toLowerCase()
      .normalize("NFC")
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "")
      .slice(0, 40) || "repo";
  const shared =
    identity.remote === null
      ? `local\u0000${identity.gitCommonDir}`
      : `remote\u0000${identity.remote}\u0000${identity.gitCommonDir}`;
  // The main checkout keeps its key; each linked worktree gets its own.
  const material =
    identity.gitDir === undefined || identity.gitDir === identity.gitCommonDir
      ? shared
      : `${shared}\u0000worktree\u0000${identity.gitDir}`;
  const hasher = createHash("sha256");
  hasher.update(material);
  return `${slug}-${hasher.digest("hex").slice(0, 12)}`;
};

/** Previous Climb history already lived inside a checkout-specific directory. */
export const previousClimbStateKey = (identity: RepoIdentity): string =>
  stateKey({
    gitCommonDir: identity.gitCommonDir,
    name: identity.name,
    remote: identity.remote,
  });
