import { readFileSync, rmSync } from "node:fs";
import nodePath from "node:path";

import {
  applyWritesSync,
  StaleTargetError,
  WriteSetError,
  type PlannedWrite,
  type WriterFsSync,
} from "@skillset/writer";

import { resolveContained } from "./config/paths";
import { ok } from "./config/result";
import type { Result } from "./config/result";
import { writeFileAtomic } from "./emit/atomic";
import { EMITTER_FORMAT_VERSION } from "./emit/types";
import { classifyWrites, manifestAfterApply } from "./ownership/drift";
import type { DriftReport } from "./ownership/drift";
import { saveState, stateDir } from "./ownership/state";
import { errorCode, fsError, preflightWrite } from "./pipeline-io";
import { loadRepo } from "./pipeline-load";
import type { Env, SourceInput } from "./pipeline-types";

const { join } = nodePath;

export interface ApplyResult {
  readonly written: readonly string[];
  readonly respected: readonly string[];
  readonly report: DriftReport;
}

/** The node file system the writer applies through; each write is atomic. */
const nodeFs: WriterFsSync = {
  read: (path) => {
    try {
      return readFileSync(path, "utf-8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return null;
      }
      throw error;
    }
  },
  remove: (path) => rmSync(path, { force: true }),
  write: writeFileAtomic,
};

const applyError = (
  error: unknown,
  repoPaths: ReadonlyMap<string, string>
): string => {
  const repoPath = (path: string): string => repoPaths.get(path) ?? path;
  if (error instanceof StaleTargetError) {
    return `${repoPath(error.path)}: changed while apply was running; nothing was left written`;
  }
  if (error instanceof WriteSetError) {
    const cause =
      error.cause instanceof StaleTargetError
        ? `${repoPath(error.cause.path)}: changed while apply was running`
        : fsError("atomic write", repoPath(error.path), error.cause);
    return error.unrestored.length === 0
      ? `${cause}; every earlier write was undone`
      : `${cause}; could not restore ${error.unrestored.map(repoPath).join(", ")}`;
  }
  return fsError("atomic write", "apply", error);
};

/** One output bound for a resolved file on disk. */
export interface DestinationCandidate {
  /** Repository-relative output path the adapter rendered. */
  readonly path: string;
  /** Resolved file the output lands on (symlinks followed). */
  readonly destination: string;
  readonly content: string;
}

/**
 * Two outputs can resolve to one file through a symlink inside the repository.
 * Identical outputs collapse to one write. Different outputs are a collision
 * reported before anything is written, since writing both would leave only the
 * last one on disk.
 */
export const collapseSharedDestinations = (
  candidates: readonly DestinationCandidate[]
): {
  readonly unique: ReadonlySet<string>;
  readonly errors: readonly string[];
} => {
  const first = new Map<string, DestinationCandidate>();
  const unique = new Set<string>();
  const errors: string[] = [];
  for (const candidate of candidates) {
    const earlier = first.get(candidate.destination);
    if (earlier === undefined) {
      first.set(candidate.destination, candidate);
      unique.add(candidate.path);
      continue;
    }
    if (earlier.content !== candidate.content) {
      errors.push(
        `${earlier.path} and ${candidate.path} resolve to the same file but render different contents; nothing was written`
      );
    }
  }
  return { errors, unique };
};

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
  const report = classifyWrites(repo.writes, repo.state, repo.historyError);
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

  const shared = collapseSharedDestinations(
    repo.writes.flatMap((write) => {
      const destination = destinations.get(write.path);
      return destination === undefined
        ? []
        : [{ content: write.content, destination, path: write.path }];
    })
  );
  if (shared.errors.length > 0) {
    return { errors: [...shared.errors], ok: false };
  }

  const planned: PlannedWrite[] = [];
  const repoPaths = new Map<string, string>();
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
    written.push(write.path);
    if (!shared.unique.has(write.path)) {
      // Same file and same contents as an earlier output: written once.
      continue;
    }
    planned.push({
      content: write.content,
      expected: write.existing,
      path: destination,
    });
    repoPaths.set(destination, write.path);
  }

  // One set: a failure part-way puts back every file this apply already wrote.
  try {
    applyWritesSync(planned, nodeFs);
  } catch (error) {
    return { errors: [applyError(error, repoPaths)], ok: false };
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
          repo.state,
          repo.projection.preservedPaths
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
