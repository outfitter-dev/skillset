import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  statSync,
} from "node:fs";
import nodePath from "node:path";

import { resolveContained } from "./config/paths";
import { err, ok } from "./config/result";
import type { Result } from "./config/result";

const { dirname } = nodePath;

export const fsError = (
  operation: string,
  path: string,
  error: unknown
): string => {
  const detail =
    error instanceof Error ? error.message : `unknown error: ${String(error)}`;
  return `${path}: ${operation} failed (${detail})`;
};

export const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error ? String(error.code) : undefined;

export const readRepoFileResult = (
  repoRoot: string,
  path: string
): Result<string | null> => {
  const resolved = resolveContained(repoRoot, path);
  if (!resolved.ok) {
    return resolved;
  }
  try {
    return ok(readFileSync(resolved.value, "utf-8"));
  } catch (error) {
    return errorCode(error) === "ENOENT"
      ? ok(null)
      : err(fsError("read", path, error));
  }
};

export const readRepoFile = (repoRoot: string, path: string): string | null => {
  const result = readRepoFileResult(repoRoot, path);
  return result.ok ? result.value : null;
};

/** Validate the filesystem prerequisites for an atomic replacement. */
export const preflightWrite = (
  absolutePath: string,
  checkAccess: typeof accessSync = accessSync
): Result<null> => {
  try {
    const target = statSync(absolutePath);
    if (target.isDirectory()) {
      return err(
        `${absolutePath}: write preflight failed (target is a directory)`
      );
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      return err(fsError("stat during write preflight", absolutePath, error));
    }
  }

  let candidate = dirname(absolutePath);
  while (true) {
    let entry;
    try {
      entry = lstatSync(candidate);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        return err(
          fsError("parent access during write preflight", absolutePath, error)
        );
      }
      const next = dirname(candidate);
      if (next === candidate) {
        return err(`${absolutePath}: write preflight found no existing parent`);
      }
      candidate = next;
      continue;
    }

    let parent = entry;
    if (entry.isSymbolicLink()) {
      try {
        parent = statSync(candidate);
      } catch (error) {
        return err(
          fsError(
            "resolve parent symlink during write preflight",
            candidate,
            error
          )
        );
      }
    }
    if (!parent.isDirectory()) {
      return err(
        `${absolutePath}: write preflight failed (${candidate} is not a directory)`
      );
    }
    try {
      // oxlint-disable-next-line no-bitwise -- accessSync accepts a bitmask
      checkAccess(candidate, constants.W_OK | constants.X_OK);
    } catch (error) {
      return err(
        fsError("parent access during write preflight", candidate, error)
      );
    }
    return ok(null);
  }
};
