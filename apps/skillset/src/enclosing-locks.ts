import { posix } from "node:path";

import { WORKSPACE_LOCK_FILE } from "@skillset/core";

interface LockClaims {
  readonly items: readonly { readonly files: readonly string[] }[];
}

/**
 * The managed locks that can claim `outputPath`, nearest first. A skill can
 * ship a file named `skillset.lock` as an example, so a candidate that a lock
 * above it claims is payload, and `read` never sees it.
 */
export async function readEnclosingLocks<Lock extends LockClaims>(
  outputPath: string,
  read: (lockPath: string) => Promise<Lock | undefined>
): Promise<readonly { readonly lock: Lock; readonly lockPath: string }[]> {
  const found: { readonly lock: Lock; readonly lockPath: string }[] = [];
  const claimed = new Set<string>();
  for (const lockPath of lockCandidates(outputPath).toReversed()) {
    if (claimed.has(lockPath)) continue;
    const lock = await read(lockPath);
    if (lock === undefined) continue;
    found.push({ lock, lockPath });
    for (const file of lock.items.flatMap(({ files }) => files)) claimed.add(posix.join(posix.dirname(lockPath), file));
  }
  return found.toReversed();
}

function lockCandidates(outputPath: string): readonly string[] {
  const candidates: string[] = [];
  let current = posix.dirname(outputPath);
  while (current !== "." && current !== "") {
    candidates.push(`${current}/${WORKSPACE_LOCK_FILE}`);
    const parent = posix.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  candidates.push(WORKSPACE_LOCK_FILE);
  return candidates;
}
