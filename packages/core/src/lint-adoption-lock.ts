import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";

import { LintPolicyError } from "@skillset/schema";

import { startDefaultDirectoryLockHeartbeat, withOwnedDirectoryLock, type OwnedDirectoryLock } from "./directory-lock";
import { resolveRepoOperationalCachePath } from "./operational-cache";
import { isOwnerProcessRunning } from "./workspace-transaction-journal";

const HEARTBEAT_MS = 1000;
/** Shorter than the wait, so that one adoption is enough to get past a lock whose process was killed. */
const LEASE_MS = 5000;
const POLL_MS = 20;
const TIMEOUT_MS = 10_000;

/** For tests of two adoptions at once. */
export interface LintAdoptionLockTestHooks {
  readonly onContention?: () => Promise<void> | void;
  readonly timeoutMs?: number;
}

/**
 * Where the adoptions of one workspace take turns. It is in the user's
 * Skillset cache and not in the workspace, so a lock that a killed process
 * leaves is never in the checkout. A workspace has one, whatever link leads
 * to it.
 */
export const lintAdoptionLockPath = async (rootPath: string): Promise<string> =>
  path.join(resolveRepoOperationalCachePath(await realpath(rootPath)), "lint-adoption.lock");

/**
 * Let one adoption at a time, of any process on this host, check and write a
 * workspace's policy. A lock is taken over only when its process has ended.
 * One that a running process holds makes this wait, and then fail.
 */
export async function withLintAdoptionLock<T>(
  rootPath: string,
  operation: (lock: OwnedDirectoryLock) => Promise<T>,
  { onContention, timeoutMs = TIMEOUT_MS }: LintAdoptionLockTestHooks = {}
): Promise<T> {
  const lockPath = await lintAdoptionLockPath(rootPath);
  await mkdir(path.dirname(lockPath), { recursive: true });
  return withOwnedDirectoryLock({
    lockPath,
    lostOwnershipError: () => new LintPolicyError("another adoption took over during this one; nothing was written, so review the preview again"),
    onContention,
    ownerPid: process.pid,
    staleOwner: { isProcessAlive: (pid) => isOwnerProcessRunning({ pid }), kind: "lease-and-dead-process" },
    startHeartbeat: startDefaultDirectoryLockHeartbeat,
    timeoutError: () => new LintPolicyError(
      `another adoption in this workspace has not finished after ${timeoutMs / 1000} seconds; nothing was written, so try again when it has, or remove ${lockPath} if none is running`
    ),
    timing: { heartbeatMs: HEARTBEAT_MS, leaseMs: LEASE_MS, now: Date.now, pollMs: POLL_MS, timeoutMs },
  }, operation);
}
