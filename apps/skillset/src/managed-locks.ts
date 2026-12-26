import { MISSING_PATH_ENOENT, readOptionalText } from "@skillset/core/internal/fs-existence";
import { hasLockName, isManagedLock, lockCandidates, readKnownManagedLockPaths } from "@skillset/core/internal/managed-lock-location";
import { resolveInside } from "@skillset/core/internal/path";

/** The locks among `paths`, leaving out a file that is only named like one. */
export async function managedLocksAmong(rootPath: string, paths: Iterable<string>): Promise<readonly string[]> {
  const knownLockPaths = await readKnownManagedLockPaths(rootPath);
  const locks: string[] = [];
  for (const path of paths) {
    if (!hasLockName(path)) continue;
    const content = await readOptionalText(resolveInside(rootPath, path), { missing: MISSING_PATH_ENOENT });
    if (isManagedLock(path, content, knownLockPaths)) locks.push(path);
  }
  return locks;
}

/** The locks that could claim an output, nearest first. */
export const enclosingLocks = (rootPath: string, outputPath: string): Promise<readonly string[]> =>
  managedLocksAmong(rootPath, lockCandidates(outputPath));
