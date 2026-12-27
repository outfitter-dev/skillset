import { stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import {
  buildSkillsetResult,
  diffSkillsetResult,
  readCurrentGeneratedLockFromDisk,
  type ParsedGeneratedLock,
} from "@skillset/core";
import { buildSkillsetResultWithAuthority } from "@skillset/core/internal/build";
import {
  explainPath,
  listGeneratedEntries,
  suggestSource,
  type SourceSuggestionReport,
  type SourceSuggestionWriteReceipt,
} from "@skillset/core/internal/authoring";
import { isPathInside } from "@skillset/core/internal/path";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import type { SkillsetOptions } from "@skillset/core/internal/types";
import type { GeneratedEntry } from "@skillset/core/internal/types";
import { applyWorkspaceTransaction } from "@skillset/core/internal/workspace-transaction";
import {
  runUninterruptedWorkspaceWork,
  trackInterruptibleWork,
} from "@skillset/core/internal/workspace-transaction-interrupt";
import { withWorkspaceReadBoundary } from "@skillset/core/internal/workspace-read-boundary";

import { enclosingLocks } from "./managed-locks";
import {
  formatGeneratedEntryIdentity,
  formatGeneratedEntryOwner,
} from "./projection-identity";

export type ReconcileChoice = "output" | "source";

export interface ReconcileReport {
  readonly applied: boolean;
  readonly backupManifestPath?: string;
  readonly backupRunId?: string;
  readonly choice?: ReconcileChoice;
  readonly generatedPath: string;
  readonly outputResolution: SourceSuggestionReport;
  /**
   * Other drifted generated paths that keep output resolution from writing.
   * Present only when that scope check is why output cannot win.
   */
  readonly outputScopeBlockers?: readonly string[];
  readonly sourcePath?: string;
  readonly sourceResolutionAvailable: boolean;
  readonly writtenPaths: readonly string[];
}

/** Output resolution refused because other generated paths also drifted. */
export class ReconcileScopeError extends Error {
  readonly unrelatedPaths: readonly string[];

  constructor(managedPath: string, unrelatedPaths: readonly string[]) {
    super(
      `skillset: reconcile ${managedPath} refuses to write while unrelated generated drift exists: ${unrelatedPaths.join(", ")}`
    );
    this.name = "ReconcileScopeError";
    this.unrelatedPaths = unrelatedPaths;
  }
}

interface ReconcileManagedPathTestHooks {
  /** Runs immediately before Core replans and writes the source. */
  readonly beforeSourceWrite?: (sourcePath: string) => Promise<void> | void;
  /** Runs after the source write and before generated output is rebuilt. */
  readonly afterSourceWrite?: (sourcePath: string) => Promise<void> | void;
}

export async function reconcileManagedPath(
  rootPath: string,
  managedPath: string,
  options: SkillsetOptions & {
    readonly choice?: ReconcileChoice;
    /**
     * Trace this output's edit even when other generated paths also drifted.
     * Only for a preview: a write still refuses, and `outputScopeBlockers`
     * still names those paths.
     */
    readonly ignoreOtherDrift?: boolean;
    /** Internal deterministic fault and concurrency seams. */
    readonly testHooks?: ReconcileManagedPathTestHooks;
    readonly write?: boolean;
  } = {}
): Promise<ReconcileReport> {
  const { choice, ignoreOtherDrift = false, testHooks, write = false, ...skillsetOptions } = options;
  const traceOnly = ignoreOtherDrift && choice === undefined && !write;
  // Discovery renders sources before we know which path to guard. Keep the
  // drift check and rebuild outside this boundary so both see current Git ignores.
  const explanation = await withWorkspaceReadBoundary(
    rootPath,
    () => explainPath(rootPath, managedPath, skillsetOptions),
    { allowInternalAliases: true }
  );
  if (explanation.kind.startsWith("source-")) {
    throw new Error(`skillset: reconcile requires a managed generated path; ${managedPath} is source`);
  }
  const liveEntry = explanation.kind === "generated" && explanation.entries.length > 0
    ? undefined
    : await findLiveLockEntry(rootPath, managedPath);
  const generatedPath = normalizeManagedPath(
    rootPath,
    liveEntry?.generatedPath ?? explanation.path
  );
  const ownershipEntries = liveEntry === undefined ? explanation.entries : [liveEntry.entry];
  if (ownershipEntries.length === 0) {
    throw new Error(`skillset: reconcile requires a managed generated path; ${managedPath} has no generated owner`);
  }

  const generated = await prepareRepositoryMutationPath(rootPath, resolve(rootPath, generatedPath), {
    createParents: false,
  });
  const outputExists = await stat(generated.path).then(() => true, () => false);
  const sourcePaths = [...new Set(ownershipEntries.map((entry) => entry.sourcePath))];
  const sourcePath = sourcePaths.length === 1 ? sourcePaths[0] : undefined;
  const auxiliarySkillOutput = ownershipEntries.some((entry) =>
    (entry.kind === "standalone-skill" || entry.kind === "plugin-skill") &&
    entry.outputPath !== generatedPath &&
    entry.files?.includes(generatedPath) === true
  );
  if (!traceOnly) {
    await assertReconcileDriftIsScoped(
      rootPath,
      generatedPath,
      sourcePaths,
      choice !== "output" || !write,
      skillsetOptions,
      ownershipEntries
    );
  }
  const outputScopeError = choice === undefined || (choice === "output" && !write)
    ? await readReconcileScopeError(
        rootPath,
        generatedPath,
        sourcePaths,
        skillsetOptions,
        ownershipEntries
      )
    : undefined;
  let outputResolution = choice === "source"
    ? {
        entries: ownershipEntries,
        generatedPath,
        message: "Source selected; output reverse-patch analysis was skipped.",
        nextSteps: ["Rebuild the managed output from its source."],
        ...(sourcePath === undefined ? {} : { sourcePath }),
        status: "refused" as const,
        wouldWrite: false,
        wrote: false,
      }
    : outputScopeError !== undefined && !(traceOnly && outputScopeError instanceof ReconcileScopeError)
    ? {
        entries: ownershipEntries,
        generatedPath,
        message: outputScopeError.message,
        nextSteps: ["Resolve sibling generated drift before letting this output replace its source."],
        ...(sourcePath === undefined ? {} : { sourcePath }),
        status: "refused" as const,
        wouldWrite: false,
        wrote: false,
      }
    : outputExists && auxiliarySkillOutput
    ? {
        entries: ownershipEntries,
        generatedPath,
        message: "Auxiliary skill outputs cannot replace the owning SKILL.md source body.",
        nextSteps: ["Update the auxiliary source resource directly, or use source resolution to restore its generated copy."],
        ...(sourcePath === undefined ? {} : { sourcePath }),
        status: "refused" as const,
        wouldWrite: false,
        wrote: false,
      }
    : outputExists
    ? await suggestSource(rootPath, managedPath, {
        ...skillsetOptions,
        ownershipEntries,
        write: false,
      })
    : {
        entries: ownershipEntries,
        generatedPath,
        message: "Generated output is missing; output cannot win.",
        nextSteps: ["Use source resolution to rebuild the missing managed output."],
        ...(sourcePath === undefined ? {} : { sourcePath }),
        status: "refused" as const,
        wouldWrite: false,
        wrote: false,
      };
  let writtenPaths: readonly string[] = [];
  let backupManifestPath: string | undefined;
  let backupRunId: string | undefined;
  if (write && choice !== undefined) {
    const applyBuild = async (
      sourceWrite?: SourceSuggestionWriteReceipt
    ): Promise<void> => {
      const built = sourceWrite === undefined
        ? await buildSkillsetResult(rootPath, skillsetOptions)
        : await buildSkillsetResultWithAuthority(rootPath, skillsetOptions, {
            reconciliation: {
              generated: sourceWrite.generated,
              sources: sourceWrite.sources.map(({ after, path }) => ({ content: after, path })),
            },
          });
      if (!built.ok) {
        const reason = built.diagnostics.map((diagnostic) => diagnostic.message).join("; ");
        throw new Error(`skillset: reconcile build failed${reason.length === 0 ? "" : `: ${reason}`}`);
      }
      writtenPaths = built.writes.paths;
      backupManifestPath = built.writes.backupManifestPath;
      backupRunId = built.writes.backupRunId;
    };
    if (choice === "output") {
      if (!outputResolution.wouldWrite || sourcePath === undefined) {
        throw new Error(`skillset: output cannot win for ${managedPath}: ${outputResolution.message}`);
      }
      const sourceAbsolute = resolve(rootPath, sourcePath);
      // One piece of work from the source edit to the rebuild: a request to stop
      // that lands between the two still takes the source edit back.
      await trackInterruptibleWork(undefined, async () => {
        let sourceWrite: SourceSuggestionWriteReceipt | undefined;
        try {
          await testHooks?.beforeSourceWrite?.(sourceAbsolute);
          outputResolution = await suggestSource(rootPath, managedPath, {
            ...skillsetOptions,
            onSourceWrite: (write) => {
              sourceWrite = write;
            },
            ownershipEntries,
            write: true,
          });
          if (!outputResolution.wrote) {
            throw new Error(`skillset: output cannot win for ${managedPath}: ${outputResolution.message}`);
          }
          await testHooks?.afterSourceWrite?.(sourceAbsolute);
          await applyBuild(sourceWrite);
        } catch (error) {
          if (sourceWrite === undefined) throw error;
          const { sources } = sourceWrite;
          // One restore for each source: a file someone saved in the meantime
          // keeps that save without holding back the others.
          const failures: unknown[] = [];
          await runUninterruptedWorkspaceWork(async () => {
            for (const { after, before, path } of sources) {
              try {
                await applyWorkspaceTransaction(rootPath, {
                  writes: [{ content: before, expectedContent: after, path }],
                });
              } catch (rollbackError) {
                failures.push(rollbackError);
              }
            }
          });
          if (failures.length > 0) {
            throw new AggregateError(
              [error, ...failures],
              `skillset: reconcile failed and source rollback failed: ${failures.map(errorMessage).join("; ")}; original error: ${errorMessage(error)}`,
              { cause: error }
            );
          }
          throw error;
        }
      });
    } else {
      await applyBuild();
    }
    outputResolution = { ...outputResolution, nextSteps: [] };
  }

  // A nested AGENTS.md is locked to the rules directory; the resolution names
  // the authored file it found.
  const reportedSourcePath = outputResolution.sourcePath ?? sourcePath;
  return {
    applied: write && choice !== undefined,
    ...(backupManifestPath === undefined ? {} : { backupManifestPath }),
    ...(backupRunId === undefined ? {} : { backupRunId }),
    ...(choice === undefined ? {} : { choice }),
    generatedPath,
    ...(choice !== "source" && outputScopeError instanceof ReconcileScopeError
      ? { outputScopeBlockers: outputScopeError.unrelatedPaths }
      : {}),
    outputResolution,
    ...(reportedSourcePath === undefined ? {} : { sourcePath: reportedSourcePath }),
    sourceResolutionAvailable: true,
    writtenPaths,
  };
}

async function readReconcileScopeError(
  rootPath: string,
  managedPath: string,
  sourcePaths: readonly string[],
  options: SkillsetOptions,
  ownershipEntries: readonly GeneratedEntry[]
): Promise<Error | undefined> {
  try {
    await assertReconcileDriftIsScoped(
      rootPath,
      managedPath,
      sourcePaths,
      false,
      options,
      ownershipEntries
    );
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function assertReconcileDriftIsScoped(
  rootPath: string,
  managedPath: string,
  sourcePaths: readonly string[],
  allowSourceSiblings: boolean,
  options: SkillsetOptions,
  ownershipEntries: readonly GeneratedEntry[]
): Promise<void> {
  const preview = await diffSkillsetResult(rootPath, options);
  const driftPaths = [
    ...preview.data.added,
    ...preview.data.changed,
    ...preview.data.missing,
    ...preview.data.removed,
  ];
  const liveSiblingEntries = (await Promise.all(
    driftPaths.map((path) => findLiveLockEntry(rootPath, path))
  )).flatMap((match) =>
    match !== undefined && sourcePaths.includes(match.entry.sourcePath) ? [match.entry] : []
  );
  const entries = [
    ...(await listGeneratedEntries(rootPath, options)).filter((entry) =>
      sourcePaths.includes(entry.sourcePath)
    ),
    ...ownershipEntries,
    ...liveSiblingEntries,
  ].filter((entry, index, all) =>
    all.findIndex((candidate) =>
      candidate.outputRoot === entry.outputRoot && candidate.outputPath === entry.outputPath
    ) === index
  );
  const lockedSiblingPaths = allowSourceSiblings
    ? await listLockedSiblingPaths(rootPath, entries, sourcePaths)
    : [];
  const allowedPaths = new Set([
    managedPath,
    ...(allowSourceSiblings
      ? entries.flatMap((entry) => [entry.outputPath, ...(entry.files ?? [])])
      : []),
    ...lockedSiblingPaths,
    ...entries.map((entry) => join(entry.outputRoot, "skillset.lock")),
  ].map(normalizeReconcilePath));
  const unrelated = driftPaths.filter((path) => !allowedPaths.has(normalizeReconcilePath(path)));
  if (unrelated.length > 0) {
    throw new ReconcileScopeError(managedPath, unrelated);
  }
}

async function findLiveLockEntry(
  rootPath: string,
  managedPath: string
): Promise<{ readonly entry: GeneratedEntry; readonly generatedPath: string } | undefined> {
  const generatedPath = normalizeManagedPath(rootPath, managedPath);
  for (const lockPath of await enclosingLocks(rootPath, generatedPath)) {
    const parsed = await readReconcileLock(rootPath, lockPath);
    if (parsed === undefined) continue;
    const outputRoot = normalizeReconcilePath(parsed.outputRoot);
    for (const item of parsed.items) {
      if (item.outputPath === undefined || item.sourcePath === undefined) continue;
      const files = item.files;
      const ownedPaths = [item.outputPath, ...files].map((path) =>
        normalizeReconcilePath(outputRoot === "." ? path : join(outputRoot, path))
      );
      if (!ownedPaths.includes(generatedPath)) continue;
      return {
        entry: {
          ...(item.consumers.length === 0 ? {} : { consumers: item.consumers }),
          files: ownedPaths,
          ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
          outputPath: normalizeReconcilePath(outputRoot === "." ? item.outputPath : join(outputRoot, item.outputPath)),
          outputRoot,
          ...(item.owner === undefined ? {} : { owner: item.owner }),
          sourcePath: item.sourcePath,
          target: parsed.target,
        },
        generatedPath,
      };
    }
  }
  return undefined;
}

/** @internal Exported so focused tests can prove the containment refusal. */
export function normalizeManagedPath(rootPath: string, path: string): string {
  const resolvedRoot = resolve(rootPath);
  const resolvedPath = resolve(resolvedRoot, path);
  if (!isPathInside(resolvedRoot, resolvedPath)) {
    throw new Error(`skillset: reconcile path escapes root: ${path}`);
  }
  return normalizeReconcilePath(relative(resolvedRoot, resolvedPath));
}

async function listLockedSiblingPaths(
  rootPath: string,
  entries: readonly { readonly outputRoot: string }[],
  sourcePaths: readonly string[]
): Promise<readonly string[]> {
  const siblings = new Set<string>();
  for (const outputRoot of new Set(entries.map((entry) => entry.outputRoot))) {
    const lockPath = normalizeReconcilePath(join(outputRoot, "skillset.lock"));
    const parsed = await readReconcileLock(rootPath, lockPath);
    if (parsed === undefined) continue;
    for (const item of parsed.items) {
      if (item.sourcePath === undefined || !sourcePaths.includes(item.sourcePath)) continue;
      if (item.outputPath !== undefined) siblings.add(join(outputRoot, item.outputPath));
      for (const file of item.files) siblings.add(join(outputRoot, file));
    }
  }
  return [...siblings].sort();
}

export async function readReconcileLock(
  rootPath: string,
  lockPath: string
): Promise<ParsedGeneratedLock | undefined> {
  const read = await readCurrentGeneratedLockFromDisk(resolve(rootPath, lockPath), {
    logicalPath: lockPath,
    missing: "absent",
  });
  return read.kind === "absent" ? undefined : read.lock;
}

export function renderReconcileReport(report: ReconcileReport): string {
  const identities = [
    ...new Set(
      report.outputResolution.entries.map(formatGeneratedEntryIdentity)
    ),
  ];
  const owners = [
    ...new Set(
      report.outputResolution.entries
        .map((entry) =>
          formatGeneratedEntryOwner(entry.owner, entry.consumers)
        )
        .filter((value): value is string => value !== undefined)
    ),
  ];
  const lines = [
    `skillset: reconcile ${report.generatedPath}`,
    `  source: ${report.outputResolution.sourcePaths?.join(", ") ?? report.sourcePath ?? "unknown"}`,
    ...(identities.length === 0
      ? []
      : [`  consumers: ${identities.join(", ")}`]),
    ...(owners.length === 0 ? [] : [`  owner: ${owners.join(", ")}`]),
    `  source wins: ${report.sourceResolutionAvailable ? "available; re-render managed output from source" : "refused; source resolution is unavailable"}`,
    `  output wins: ${report.outputResolution.wouldWrite ? "available" : "refused"}; ${report.outputResolution.message}`,
  ];
  const { patch } = report.outputResolution;
  if (!report.applied && patch !== undefined) {
    lines.push("  proposed source patch:", ...patch.replace(/\n$/u, "").split("\n").map((line) => `    ${line}`));
  }
  if (report.applied) {
    lines.push(`skillset: reconciled using ${report.choice} (${report.writtenPaths.length} generated file${report.writtenPaths.length === 1 ? "" : "s"} refreshed)`);
    if (report.choice === "source" && report.backupRunId !== undefined) {
      lines.push(`  recovery: skillset restore ${report.backupRunId} --yes`);
    }
  } else if (report.choice === "source") {
    lines.push("skillset: preview only; rerun with --use source --yes to apply");
  } else if (report.outputResolution.wouldWrite) {
    lines.push("skillset: preview only; rerun with --use output --yes to apply");
  } else {
    lines.push(
      "skillset: preview only; rerun with --use source --yes to apply, or address the output refusal manually"
    );
  }
  for (const step of report.outputResolution.nextSteps) lines.push(`  output next: ${step}`);
  return `${lines.join("\n")}\n`;
}

function normalizeReconcilePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
