import { unlinkSync } from "node:fs";
import nodePath from "node:path";

import { resolveContained } from "./config/paths";
import { err, ok } from "./config/result";
import type { Result } from "./config/result";
import { writeFileAtomic } from "./emit/atomic";
import { inputHash } from "./emit/provenance";
import { EMITTER_FORMAT_VERSION } from "./emit/types";
import {
  gatherRepoIdentity,
  previousClimbStateKey,
  stateKey,
} from "./ownership/identity";
import { contentHash, loadState, saveState, stateDir } from "./ownership/state";
import type { FileRecord, StateManifest } from "./ownership/state";
import { buildInit } from "./pipeline-init-build";
import type { InitOptions, InitResult } from "./pipeline-init-build";
import {
  fsError,
  readRepoFile,
  readRepoFileResult,
  preflightWrite,
} from "./pipeline-io";
import type { Env } from "./pipeline-types";

const { join } = nodePath;

export const init = (
  repoRoot: string,
  env: Env,
  opts: InitOptions
): Result<InitResult> => {
  const candidate = buildInit(repoRoot, opts);
  if (!candidate.ok) {
    return candidate;
  }
  const { adopted, binerToml } = candidate.value;
  const target = resolveContained(repoRoot, "biner.toml");
  if (!target.ok) {
    return target;
  }
  const targetPreflight = preflightWrite(target.value);
  if (!targetPreflight.ok) {
    return targetPreflight;
  }

  // Record adoption in local history (diagnostics only): the adopted bytes
  // become "last emitted", so THIS machine's next apply may take over the
  // file. Machines without this history keep respecting it (quiet respect).
  let adoptionState:
    | {
        readonly key: string;
        readonly manifest: Omit<StateManifest, "generator">;
      }
    | undefined;
  if (adopted.length > 0) {
    try {
      const identity = gatherRepoIdentity(repoRoot, env);
      const key = stateKey(identity);
      const previous = loadState(key, env, previousClimbStateKey(identity));
      const files: Record<string, FileRecord> = { ...previous?.files };
      for (const path of adopted) {
        const bytes = readRepoFile(repoRoot, path);
        if (bytes !== null) {
          files[path] = { kind: "file", lastEmittedHash: contentHash(bytes) };
        }
      }
      const statePath = join(stateDir(key, env), "state.json");
      const statePreflight = preflightWrite(statePath);
      if (!statePreflight.ok) {
        return statePreflight;
      }
      adoptionState = {
        key,
        manifest: {
          emitterFormatVersion: EMITTER_FORMAT_VERSION,
          files,
          inputHash: inputHash(binerToml),
        },
      };
    } catch {
      // Not a git repo: no durable identity — adoption stays respect-only.
    }
  }

  try {
    writeFileAtomic(target.value, binerToml);
  } catch (error) {
    return err(fsError("atomic write", "biner.toml", error));
  }

  if (adoptionState !== undefined) {
    try {
      saveState(adoptionState.key, env, adoptionState.manifest);
    } catch (error) {
      const rollback = readRepoFileResult(repoRoot, "biner.toml");
      if (rollback.ok && rollback.value === binerToml) {
        try {
          unlinkSync(target.value);
        } catch (rollbackError) {
          return {
            errors: [
              fsError("adoption state write", "state.json", error),
              fsError("rollback", "biner.toml", rollbackError),
            ],
            ok: false,
          };
        }
      }
      return err(fsError("adoption state write", "state.json", error));
    }
  }

  return ok({ adopted, binerToml });
};
