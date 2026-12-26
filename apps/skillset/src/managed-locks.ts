import { MISSING_PATH_ENOENT_OR_ENOTDIR, readOptionalText } from "@skillset/core/internal/fs-existence";
import { hasLockName, isManagedLock, lockCandidates } from "@skillset/core/internal/managed-lock-location";
import { resolveInside } from "@skillset/core/internal/path";

/** The locks among `paths`, leaving out a file that is only named like one. */
export async function managedLocksAmong(rootPath: string, paths: Iterable<string>): Promise<readonly string[]> {
  const locks: string[] = [];
  for (const path of paths) {
    if (hasLockName(path) && isManagedLock(path, await readOptional(resolveInside(rootPath, path)))) locks.push(path);
  }
  return locks;
}

/** The locks that could claim an output, nearest first. */
export const enclosingLocks = (rootPath: string, outputPath: string): Promise<readonly string[]> =>
  managedLocksAmong(rootPath, lockCandidates(outputPath));

/**
 * A candidate can be a directory, or be below a file, when source or a person
 * put something there under a lock's name. No lock is there then.
 */
async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readOptionalText(path, { missing: MISSING_PATH_ENOENT_OR_ENOTDIR });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EISDIR") return undefined;
    throw error;
  }
}
