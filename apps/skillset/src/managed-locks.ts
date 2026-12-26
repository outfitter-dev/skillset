import { readFile } from "node:fs/promises";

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

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && ["EISDIR", "ENOENT", "ENOTDIR"].includes(String(error.code))) return undefined;
    throw error;
  }
}
