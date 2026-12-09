import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
/**
 * Repository identity for the XDG state key: a readable slug plus a
 * collision-resistant hash. A plain repo slug is insufficient — two forks or
 * two local clones can share one — so the hash incorporates the normalized
 * remote identity AND the checkout's git common-directory identity, with an
 * explicit local-only fallback when no remote exists.
 */
import { realpathSync } from "node:fs";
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

const git = (
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv
): string | null => {
  // Engine callers may supply only XDG settings; preserve inherited executable discovery.
  const clean = isolatedGitEnv({ ...process.env, ...env });
  const search = (clean["PATH"] ?? "")
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .join(path.delimiter);
  if (search.length === 0) {
    return null;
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
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }
  );
  if (proc.status !== 0) {
    return null;
  }
  const out = (proc.stdout ?? "").trim();
  return out.length > 0 ? out : null;
};

/** Resolve Git's common-dir output without misclassifying Windows absolutes. */
export const gitCommonDirPath = (repoRoot: string, raw: string): string => {
  const windowsAbsolute =
    /^[A-Za-z]:[\\/]/u.test(raw) || /^\\\\[^\\]+\\[^\\]+/u.test(raw);
  return path.isAbsolute(raw) || windowsAbsolute
    ? raw
    : path.resolve(repoRoot, raw);
};

/** Gather identity from a repo root by asking git (read-only). */
export const gatherRepoIdentity = (
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env
): RepoIdentity => {
  const remoteRaw = git(
    repoRoot,
    ["config", "--get", "remote.origin.url"],
    env
  );
  const commonDirRaw = git(repoRoot, ["rev-parse", "--git-common-dir"], env);
  if (commonDirRaw === null) {
    throw new Error(`${repoRoot} is not a git repository (no common dir)`);
  }
  const gitDirRaw = git(repoRoot, ["rev-parse", "--git-dir"], env);
  if (gitDirRaw === null) {
    throw new Error(`${repoRoot} is not a git repository (no git dir)`);
  }
  const commonDir = realpathSync(gitCommonDirPath(repoRoot, commonDirRaw));
  const gitDir = realpathSync(gitCommonDirPath(repoRoot, gitDirRaw));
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
