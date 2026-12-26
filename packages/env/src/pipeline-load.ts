import { statSync } from "node:fs";

import { bbAdapter } from "./adapters/bb";
import { claudeAdapter } from "./adapters/claude";
import { codexAdapter } from "./adapters/codex";
import { cursorAdapter } from "./adapters/cursor";
import { t3codeAdapter } from "./adapters/t3code";
import { resolveContained } from "./config/paths";
import { err, ok } from "./config/result";
import type { Result } from "./config/result";
import { parseBinerConfig, parseBinerValue } from "./config/schema";
import { compileProjection, planWrites } from "./emit/project";
import {
  gatherRepoIdentity,
  NotARepositoryError,
  previousClimbStateKey,
  stateKey,
} from "./ownership/identity";
import { loadState } from "./ownership/state";
import type { StateManifest } from "./ownership/state";
import { fsError, errorCode, readRepoFileResult } from "./pipeline-io";
import type { Env, LoadedRepo, SourceInput } from "./pipeline-types";
import { SURFACE_COMPILERS } from "./surfaces/worktreeinclude";

const ADAPTERS = [
  claudeAdapter,
  codexAdapter,
  bbAdapter,
  cursorAdapter,
  t3codeAdapter,
];
/** Load config, compile, plan against the working tree, read local history. */
export const loadRepo = (
  repoRoot: string,
  env: Env,
  input?: SourceInput
): Result<LoadedRepo> => {
  const sourceRead =
    input === undefined
      ? readRepoFileResult(repoRoot, "biner.toml")
      : ok(input.source);
  if (!sourceRead.ok) {
    return sourceRead;
  }
  if (sourceRead.value === null) {
    return err(`no environment declaration found in ${repoRoot}`);
  }
  const source = sourceRead.value;
  const config =
    input === undefined
      ? parseBinerConfig(source)
      : parseBinerValue(input.value);
  if (!config.ok) {
    return config;
  }

  // Link targets must be directories when they exist (Claude's
  // symlinkDirectories is the only native representation in v0.1).
  const errors: string[] = [];
  for (const link of config.value.share.link) {
    const resolved = resolveContained(repoRoot, link);
    if (!resolved.ok) {
      errors.push(...resolved.errors);
      continue;
    }
    try {
      if (!statSync(resolved.value).isDirectory()) {
        errors.push(
          `[share] link: ${link} is not a directory — worktree.symlinkDirectories has no ` +
            `native representation for files in v0.1`
        );
      }
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        errors.push(fsError("stat", link, error));
      }
    }
  }
  if (errors.length > 0) {
    return { errors, ok: false };
  }

  const projection = compileProjection(
    config.value,
    ADAPTERS,
    source,
    SURFACE_COMPILERS,
    input?.managedTargets
  );
  if (!projection.ok) {
    return projection;
  }

  const existingByPath = new Map<string, string | null>();
  for (const surface of projection.value.surfaces) {
    const existing = readRepoFileResult(repoRoot, surface.path);
    if (existing.ok) {
      existingByPath.set(surface.path, existing.value);
    } else {
      errors.push(...existing.errors);
    }
  }
  if (errors.length > 0) {
    return { errors, ok: false };
  }

  const writes = planWrites(
    projection.value,
    (path) => existingByPath.get(path) ?? null
  );
  if (!writes.ok) {
    return writes;
  }

  let key: string | null = null;
  let state: StateManifest | null = null;
  let historyError: string | undefined;
  try {
    const identity = gatherRepoIdentity(repoRoot, env);
    key = stateKey(identity);
    state = loadState(key, env, previousClimbStateKey(identity));
  } catch (error) {
    // Outside a repository there is no local history. Inside one, history may
    // exist but cannot be found, so classification must not rely on its absence.
    if (!(error instanceof NotARepositoryError)) {
      historyError = error instanceof Error ? error.message : String(error);
    }
  }

  return ok({
    config: config.value,
    ...(historyError === undefined ? {} : { historyError }),
    key,
    projection: projection.value,
    source,
    state,
    writes: writes.value,
  });
};
