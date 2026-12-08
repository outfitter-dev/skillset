import nodePath from "node:path";

import { resolveContained } from "./config/paths";
import { ok } from "./config/result";
import type { Result } from "./config/result";
import { writeFileAtomic } from "./emit/atomic";
import { EMITTER_FORMAT_VERSION } from "./emit/types";
import { classifyWrites, manifestAfterApply } from "./ownership/drift";
import type { DriftReport } from "./ownership/drift";
import { saveState, stateDir } from "./ownership/state";
import { fsError, preflightWrite } from "./pipeline-io";
import { loadRepo } from "./pipeline-load";
import type { Env, SourceInput } from "./pipeline-types";

const { join } = nodePath;

export interface ApplyResult {
  readonly written: readonly string[];
  readonly respected: readonly string[];
  readonly report: DriftReport;
}

/** `apply`: compile → surfaces, atomic writes, refuses conflicts. */
export const apply = (
  repoRoot: string,
  env: Env,
  input?: SourceInput
): Result<ApplyResult> => {
  const loaded = loadRepo(repoRoot, env, input);
  if (!loaded.ok) {
    return loaded;
  }
  const repo = loaded.value;
  const report = classifyWrites(repo.writes, repo.state);
  if (report.refusals.length > 0) {
    return { errors: report.refusals, ok: false };
  }

  const written: string[] = [];
  const respected: string[] = [];
  const statuses = new Map(
    report.files.map((f): [string, typeof f.status] => [f.path, f.status])
  );
  const destinations = new Map<string, string>();
  const preflightErrors: string[] = [];
  for (const write of repo.writes) {
    const status = statuses.get(write.path);
    if (
      status === undefined ||
      status.kind === "respect-foreign" ||
      status.kind === "unchanged"
    ) {
      continue;
    }
    const resolved = resolveContained(repoRoot, write.path);
    if (!resolved.ok) {
      preflightErrors.push(...resolved.errors);
      continue;
    }
    const preflight = preflightWrite(resolved.value);
    if (!preflight.ok) {
      preflightErrors.push(...preflight.errors);
      continue;
    }
    destinations.set(write.path, resolved.value);
  }

  if (repo.key !== null) {
    const statePath = join(stateDir(repo.key, env), "state.json");
    const preflight = preflightWrite(statePath);
    if (!preflight.ok) {
      preflightErrors.push(...preflight.errors);
    }
  }
  if (preflightErrors.length > 0) {
    return { errors: preflightErrors, ok: false };
  }

  for (const write of repo.writes) {
    const status = statuses.get(write.path);
    if (status?.kind === "respect-foreign") {
      respected.push(write.path);
      continue;
    }
    const destination = destinations.get(write.path);
    if (destination === undefined) {
      continue;
    }
    try {
      writeFileAtomic(destination, write.content);
      written.push(write.path);
    } catch (error) {
      return {
        errors: [fsError("atomic write", write.path, error)],
        ok: false,
      };
    }
  }

  if (repo.key !== null) {
    // Record history for files biner now owns (diagnostics only).
    const owned = repo.writes.filter(
      (w) => statuses.get(w.path)?.kind !== "respect-foreign" && !w.retirement
    );
    try {
      saveState(
        repo.key,
        env,
        manifestAfterApply(
          EMITTER_FORMAT_VERSION,
          repo.projection.inputHash,
          owned,
          repo.state
        )
      );
    } catch (error) {
      return {
        errors: [fsError("state write", "state.json", error)],
        ok: false,
      };
    }
  }

  return ok({ report, respected, written });
};
