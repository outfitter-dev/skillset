import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";

import {
  buildSkillsetResult,
  diffSkillsetResult,
  type SkillsetWriteSummary,
} from "@skillset/core";

import { lintSkillset, WORKSPACE_LOCK_FILE } from "@skillset/core";
import {
  directoryExists,
  MISSING_PATH_ENOENT,
} from "@skillset/core/internal/fs-existence";
import { MissingNativeRootRuleSourceError } from "@skillset/core/internal/native-root-rules";
import { detectWorkspaceSourceDir, loadBuildGraph } from "@skillset/core/internal/resolver";
import type { SkillsetOptions } from "@skillset/core/internal/types";
import type { SchemaJsonRecord } from "@skillset/schema";

import { isPathInside } from "@skillset/core/internal/path";

import { cliExitCode, createCliEventStream } from "./cli-output";
import { WORKSPACE_WRITE_SIGNALS } from "./process-signals";
import { codexAgentsMdFormat } from "@skillset/provider-evidence";

export interface DevWatchPlan {
  readonly configPaths: readonly string[];
  readonly nativeRootGuidance?: boolean;
  readonly ignoredRoots: readonly string[];
  readonly outputRoots: readonly string[];
  readonly rootPath: string;
  readonly sourceRoot: string;
  readonly watchRoots: readonly string[];
}

export type DevWatchMode = "preview" | "write";

export interface DevWatchPreviewReport {
  readonly checkedSkills: number;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly message: string;
    readonly path?: string;
    readonly severity: string;
  }[];
  readonly diff: {
    readonly added: readonly string[];
    readonly changed: readonly string[];
    readonly missing: readonly string[];
    readonly removed: readonly string[];
  };
  readonly error?: string;
  readonly mode: DevWatchMode;
  readonly ok: boolean;
  readonly outputRoots: readonly string[];
  readonly reason: string;
  readonly sourceRoot: string;
  readonly warnings: readonly string[];
  readonly writes?: SkillsetWriteSummary;
}

export interface DevWatchDebouncer {
  readonly cancel: () => void;
  readonly trigger: (reason: string) => void;
}

export interface DevWatchScheduler {
  readonly clearTimeout: (handle: unknown) => void;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
}

export interface DevWatchRuntime {
  readonly addSignalListeners: (listener: () => void) => void;
  readonly collectDirectories: typeof collectDevWatchDirectories;
  readonly createPlan?: typeof createDevWatchPlan;
  readonly removeSignalListeners: (listener: () => void) => void;
  readonly runOnce: typeof runDevWatchOnce;
  readonly scheduler: DevWatchScheduler;
  readonly setExitCode?: (exitCode: number) => void;
  readonly watch: typeof watch;
}

export function createDevWatchJsonlStream(output: Pick<NodeJS.WritableStream, "write">) {
  const stream = createCliEventStream("dev", output);
  return {
    started(plan: DevWatchPlan, mode: DevWatchMode) {
      return stream.emit("started", {
        mode,
        sourceRoot: plan.sourceRoot,
        watchRoots: [...plan.watchRoots],
      } as unknown as SchemaJsonRecord);
    },
    operation(report: DevWatchPreviewReport) {
      return stream.emit("operation", report as unknown as SchemaJsonRecord);
    },
    completed(reason = "signal") {
      return stream.emit("completed", { reason });
    },
    failed(message: string, stage: string) {
      return stream.emit("failed", { message, stage });
    },
  };
}

const DEFAULT_DEBOUNCE_MS = 200;
const OPERATIONAL_IGNORE_ROOTS = [".skillset/cache", ".skillset/snapshots"] as const;
const ROOT_GUIDANCE_PATH = "AGENTS.md";

interface PendingRootGuidance {
  checkRequestedRevision?: number;
  /** Revision whose replan failed; preview anyway so the failure is reported. */
  unclassifiedRevision?: number;
  retriedRevision?: number;
}

const defaultScheduler: DevWatchScheduler = {
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
};

export async function createDevWatchPlan(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<DevWatchPlan> {
  try {
    const graph = await loadBuildGraph(rootPath, options);
    return makeDevWatchPlan(
      graph.rootPath,
      graph.sourceRoot,
      [graph.rootConfigPath, graph.rootManifestPath],
      graph.outputRoots,
      graph.nativeRootRuleSource !== undefined
    );
  } catch (error) {
    if (!(error instanceof MissingNativeRootRuleSourceError)) throw error;
    // Keep listening for the declared input before a valid graph exists.
    return makeDevWatchPlan(
      rootPath,
      await detectWorkspaceSourceDir(rootPath, options),
      [error.configPath],
      [],
      true
    );
  }
}

function makeDevWatchPlan(
  rootPath: string,
  sourceRoot: string,
  absoluteConfigPaths: readonly string[],
  outputRoots: readonly string[],
  nativeRootGuidance: boolean
): DevWatchPlan {
  const configPaths = sortedUnique(absoluteConfigPaths.map((path) => relativePath(rootPath, path)));
  const watchRoots = sortedUnique([
    ...configPaths.map((path) => normalizeRelativePath(dirname(path))),
    sourceRoot,
  ]);
  const ignoredRoots = sortedUnique([
    ...OPERATIONAL_IGNORE_ROOTS,
    ...outputRoots.filter((outputRoot) => outputRoot !== "."),
  ]);

  return {
    configPaths,
    ...(nativeRootGuidance ? { nativeRootGuidance: true } : {}),
    ignoredRoots,
    outputRoots,
    rootPath,
    sourceRoot,
    watchRoots,
  };
}

export function shouldRunDevPreviewForPath(
  plan: DevWatchPlan,
  eventPath: string | undefined
): boolean {
  if (eventPath === undefined || eventPath.length === 0) return true;
  const relativeEventPath = normalizeEventPath(plan.rootPath, eventPath);
  if (relativeEventPath === undefined) return false;
  if (plan.nativeRootGuidance === true &&
    (relativeEventPath === "AGENTS.md" || relativeEventPath === "AGENTS.override.md")) return true;
  if (isIgnoredDevWatchPath(plan, relativeEventPath)) return false;
  return isSameOrInside(relativeEventPath, plan.sourceRoot) || plan.configPaths.includes(relativeEventPath);
}

export function isIgnoredDevWatchPath(plan: DevWatchPlan, eventPath: string): boolean {
  const normalized = normalizeRelativePath(eventPath);
  if (normalized === "." || normalized === "") return false;
  const name = basename(normalized);
  // A skill can ship a file with this name, and an edit there is a source edit.
  if (name === WORKSPACE_LOCK_FILE && !isSameOrInside(normalized, plan.sourceRoot)) return true;
  if (name === codexAgentsMdFormat().fileName) return true;
  return plan.ignoredRoots.some((root) => isSameOrInside(normalized, root));
}

export function createDevWatchDebouncer(
  callback: (reason: string) => void | Promise<void>,
  delayMs = DEFAULT_DEBOUNCE_MS,
  scheduler: DevWatchScheduler = defaultScheduler
): DevWatchDebouncer {
  let timer: unknown;
  let latestReason = "change";

  return {
    cancel: () => {
      if (timer === undefined) return;
      scheduler.clearTimeout(timer);
      timer = undefined;
    },
    trigger: (reason) => {
      latestReason = reason;
      if (timer !== undefined) scheduler.clearTimeout(timer);
      timer = scheduler.setTimeout(() => {
        timer = undefined;
        void callback(latestReason);
      }, delayMs);
    },
  };
}

export async function runDevWatchPreview(
  rootPath: string,
  options: SkillsetOptions = {},
  reason = "initial"
): Promise<DevWatchPreviewReport> {
  let plan: DevWatchPlan | undefined;
  try {
    plan = await createDevWatchPlan(rootPath, options);
    const lint = await lintSkillset(rootPath, options);
    const diff = await diffSkillsetResult(rootPath, options);
    return {
      checkedSkills: lint.checkedSkills,
      diagnostics: diff.diagnostics,
      diff: diff.data,
      ...(diff.ok
        ? {}
        : {
            error: `generated output preview is blocked by ${diff.outputState.blockers
              .map((blocker) => blocker.code)
              .join(", ")}`,
          }),
      mode: "preview",
      ok: diff.ok,
      outputRoots: plan.outputRoots,
      reason,
      sourceRoot: plan.sourceRoot,
      warnings: lint.issues.map((issue) => `${issue.path}: ${issue.code}: ${issue.message}`),
    };
  } catch (error) {
    return {
      checkedSkills: 0,
      diagnostics: [],
      diff: { added: [], changed: [], missing: [], removed: [] },
      error: error instanceof Error ? error.message : String(error),
      mode: "preview",
      ok: false,
      outputRoots: plan?.outputRoots ?? [],
      reason,
      sourceRoot: plan?.sourceRoot ?? ".skillset",
      warnings: [],
    };
  }
}

export async function runDevWatchApply(
  rootPath: string,
  options: SkillsetOptions = {},
  reason = "initial"
): Promise<DevWatchPreviewReport> {
  let plan: DevWatchPlan | undefined;
  try {
    plan = await createDevWatchPlan(rootPath, options);
    const lint = await lintSkillset(rootPath, options);
    const build = await buildSkillsetResult(rootPath, options);
    return {
      checkedSkills: lint.checkedSkills,
      diagnostics: build.diagnostics,
      diff: { added: [], changed: [], missing: [], removed: [] },
      ...(build.ok ? {} : { error: "generated output write is blocked" }),
      mode: "write",
      ok: build.ok,
      outputRoots: plan.outputRoots,
      reason,
      sourceRoot: plan.sourceRoot,
      warnings: lint.issues.map((issue) => `${issue.path}: ${issue.code}: ${issue.message}`),
      writes: build.writes,
    };
  } catch (error) {
    return {
      checkedSkills: 0,
      diagnostics: [],
      diff: { added: [], changed: [], missing: [], removed: [] },
      error: error instanceof Error ? error.message : String(error),
      mode: "write",
      ok: false,
      outputRoots: plan?.outputRoots ?? [],
      reason,
      sourceRoot: plan?.sourceRoot ?? ".skillset",
      warnings: [],
    };
  }
}

export function renderDevWatchPreview(report: DevWatchPreviewReport): string {
  const lines = [
    `skillset: dev ${report.mode} ${report.ok ? "passed" : "failed"} (${report.reason})`,
    `  source: ${report.sourceRoot}`,
    `  outputs: ${report.outputRoots.length === 0 ? "none" : report.outputRoots.join(", ")}`,
  ];

  if (!report.ok) {
    lines.push(`  error: ${report.error ?? "unknown error"}`);
    if (report.mode === "write") {
      lines.push("  next: fix the source or output error; no completed write was reported");
      lines.push("  recovery: if a backup was reported before the failure, use skillset restore <backup-id>");
    } else {
      lines.push("  next: fix the source error; the watcher will rerun the preview on the next edit");
    }
    return `${lines.join("\n")}\n`;
  }

  for (const warning of report.warnings) lines.push(`  warn: ${warning}`);
  for (const diagnostic of report.diagnostics) {
    const path = diagnostic.path ?? "";
    lines.push(`  ${diagnostic.severity}: ${path}${path.length === 0 ? "" : ": "}${diagnostic.code}: ${diagnostic.message}`);
  }
  lines.push(`  source diagnostics: checked ${report.checkedSkills} source skill${report.checkedSkills === 1 ? "" : "s"}`);
  if (report.mode === "write") {
    const writes = report.writes;
    const writtenPaths = writes?.writtenPaths ?? [];
    const deletedPaths = writes?.deletedPaths ?? [];
    for (const path of writtenPaths) lines.push(`  generated wrote ${path}`);
    for (const path of deletedPaths) lines.push(`  generated removed ${path}`);
    lines.push(`  generated write: ${writtenPaths.length} written, ${deletedPaths.length} removed`);
    if (writes?.backupManifestPath !== undefined) {
      const count = writes.backupRecords?.length ?? 0;
      lines.push(`  backup: ${count} file${count === 1 ? "" : "s"} saved to ${writes.backupManifestPath}`);
      if (writes.backupRunId !== undefined) {
        lines.push(`  recovery: skillset restore ${writes.backupRunId} --yes`);
      }
    }
    lines.push(writtenPaths.length === 0 && deletedPaths.length === 0
      ? "  next: generated output already fresh; watching for source edits"
      : "  next: generated output applied; watching for source edits");
    return `${lines.join("\n")}\n`;
  }

  const { added, changed, missing, removed } = report.diff;
  for (const path of added) lines.push(`  generated + ${path}`);
  for (const path of changed) lines.push(`  generated ~ ${path}`);
  for (const path of missing) lines.push(`  generated ! ${path}`);
  for (const path of removed) lines.push(`  generated - ${path}`);
  lines.push(`  generated preview: ${added.length} added, ${changed.length} changed, ${missing.length} missing, ${removed.length} removed`);
  lines.push("  next: run skillset build --yes when you want to write generated output");
  return `${lines.join("\n")}\n`;
}

export async function runDevWatch(
  rootPath: string,
  options: SkillsetOptions = {},
  output: NodeJS.WritableStream = process.stdout,
  mode: DevWatchMode = "preview",
  machineMode?: "jsonl",
  runtime: DevWatchRuntime = {
    addSignalListeners: (listener) => {
      for (const signal of WORKSPACE_WRITE_SIGNALS) process.once(signal, listener);
    },
    collectDirectories: collectDevWatchDirectories,
    removeSignalListeners: (listener) => {
      for (const signal of WORKSPACE_WRITE_SIGNALS) process.off(signal, listener);
    },
    runOnce: runDevWatchOnce,
    scheduler: defaultScheduler,
    watch,
  }
): Promise<void> {
  const createPlan = runtime.createPlan ?? createDevWatchPlan;
  let plan = await createPlan(rootPath, options);
  let configRevision = 0;
  let plannedConfigRevision = 0;
  let failedConfigRevision: number | undefined;
  let queuedRootRetryRevision: number | undefined;
  let pendingRootGuidance: PendingRootGuidance | undefined;
  const stream = machineMode === "jsonl" ? createDevWatchJsonlStream(output) : undefined;
  const recordStreamFailure = (error: unknown, stage: string): void => {
    stream?.failed(error instanceof Error ? error.message : String(error), stage);
    const exitCode = cliExitCode(error);
    if (runtime.setExitCode !== undefined) runtime.setExitCode(exitCode);
    else if (output === process.stdout) process.exitCode = exitCode;
  };
  if (stream === undefined) output.write(renderDevWatchStart(plan, mode));
  else stream.started(plan, mode);
  const refreshPlan = async (revision: number) => {
    try {
      plan = await createPlan(rootPath, options);
      plannedConfigRevision = revision;
      failedConfigRevision = undefined;
    } catch {
      // Keep the last valid plan while a transition is temporarily incomplete.
      failedConfigRevision = revision;
    }
  };
  const flushPendingRootGuidance = () => {
    const pending = pendingRootGuidance;
    if (stopping || pending === undefined) return;
    if (plannedConfigRevision !== configRevision) {
      if (
        failedConfigRevision === configRevision &&
        pending.retriedRevision !== configRevision &&
        queuedRootRetryRevision !== configRevision
      ) {
        retryRootGuidance(configRevision);
      }
    } else if (!shouldRunDevPreviewForPath(plan, ROOT_GUIDANCE_PATH)) {
      pendingRootGuidance = undefined;
    } else if (pending.checkRequestedRevision !== configRevision) {
      pending.checkRequestedRevision = configRevision;
      debouncer.trigger(ROOT_GUIDANCE_PATH);
    }
  };
  const writeOperation = async (reason: string) => {
    const observedConfigRevision = configRevision;
    const observedRootGuidance = pendingRootGuidance;
    failedConfigRevision = undefined;
    const report = await runtime.runOnce(rootPath, options, mode, reason);
    await refreshPlan(observedConfigRevision);
    if (initialSignalReceived) return;
    if (
      observedRootGuidance !== undefined && observedRootGuidance === pendingRootGuidance &&
      plannedConfigRevision === configRevision
    ) {
      if (report.ok) pendingRootGuidance = undefined;
      else observedRootGuidance.checkRequestedRevision = configRevision;
    }
    if (stream === undefined) output.write(renderDevWatchPreview(report));
    else stream.operation(report);
    flushPendingRootGuidance();
  };
  let activeOperation: Promise<void> | undefined;
  let stopping = false;
  let pendingOperationError: unknown;
  let pendingSignal = false;
  let initialSignalReceived = false;
  let resolveInitialSignal: (() => void) | undefined;
  const initialSignal = new Promise<void>((resolvePromise) => {
    resolveInitialSignal = resolvePromise;
  });
  let resolveWatchSetupSignal: (() => void) | undefined;
  const watchSetupSignal = new Promise<void>((resolvePromise) => {
    resolveWatchSetupSignal = resolvePromise;
  });
  let stopWithError: ((error: unknown) => void) | undefined;
  let stopFromSignal: (() => void) | undefined;
  const runQueued = async (run: () => Promise<void>) => {
    try {
      await enqueueOperation(run);
    } catch (error) {
      if (stopWithError === undefined) pendingOperationError = error;
      else stopWithError(error);
    }
  };
  const debouncer = createDevWatchDebouncer(
    (reason) => runQueued(async () => {
      if (reason === ROOT_GUIDANCE_PATH && (
        pendingRootGuidance === undefined ||
        (pendingRootGuidance.unclassifiedRevision !== configRevision && (
          plannedConfigRevision !== configRevision ||
          !shouldRunDevPreviewForPath(plan, reason)
        ))
      )) return;
      await writeOperation(reason);
    }),
    DEFAULT_DEBOUNCE_MS,
    runtime.scheduler
  );
  const signalStop = () => {
    resolveWatchSetupSignal?.();
    if (stopFromSignal === undefined) {
      pendingSignal = true;
      if (mode === "preview") {
        initialSignalReceived = true;
        resolveInitialSignal?.();
      }
    } else stopFromSignal();
  };
  const enqueueOperation = async (run: () => Promise<void>) => {
    const previous = activeOperation;
    const operation = (previous ?? Promise.resolve()).then(() =>
      stopping ? undefined : run()
    );
    activeOperation = operation;
    try {
      await operation;
    } finally {
      if (activeOperation === operation) activeOperation = undefined;
    }
  };
  const retryRootGuidance = (revision: number) => {
    queuedRootRetryRevision = revision;
    void runQueued(async () => {
      if (queuedRootRetryRevision === revision) queuedRootRetryRevision = undefined;
      const pending = pendingRootGuidance;
      if (pending === undefined || configRevision !== revision || plannedConfigRevision === revision) return;
      // Reclassify before scheduling a preview; the retained plan may mistake output for input.
      failedConfigRevision = undefined;
      pending.retriedRevision = revision;
      await refreshPlan(revision);
      flushPendingRootGuidance();
    });
  };
  const rediscoverRootGuidance = (revision: number) => {
    void runQueued(async () => {
      if (pendingRootGuidance === undefined || configRevision !== revision) return;
      // One read-only replan per event; generated AGENTS.md stays filtered by the new plan.
      await refreshPlan(revision);
      const pending = pendingRootGuidance;
      if (failedConfigRevision === revision && pending !== undefined && !stopping) {
        // The retained plan cannot classify a file that broke discovery (for
        // example, AGENTS.md beside RULES.md); preview it so the error shows.
        pending.checkRequestedRevision = revision;
        pending.unclassifiedRevision = revision;
        debouncer.trigger(ROOT_GUIDANCE_PATH);
        return;
      }
      flushPendingRootGuidance();
    });
  };
  runtime.addSignalListeners(signalStop);
  const initialOperation = enqueueOperation(() => writeOperation("initial"));
  try {
    await Promise.race([initialOperation, initialSignal]);
  } catch (error) {
    runtime.removeSignalListeners(signalStop);
    if (stream === undefined) throw error;
    recordStreamFailure(error, "initial-operation");
    return;
  }
  if (pendingSignal) {
    runtime.removeSignalListeners(signalStop);
    void initialOperation.catch(() => {});
    if (stream === undefined) output.write("skillset: dev watch stopped\n");
    else stream.completed();
    return;
  }

  const watchers: FSWatcher[] = [];

  try {
    const watchRoots = await Promise.race([
      runtime.collectDirectories(plan),
      watchSetupSignal.then(() => undefined),
    ]);
    if (watchRoots === undefined) {
      runtime.removeSignalListeners(signalStop);
      if (stream === undefined) output.write("skillset: dev watch stopped\n");
      else stream.completed();
      return;
    }
    for (const watchRoot of watchRoots) {
      watchers.push(runtime.watch(resolve(plan.rootPath, watchRoot), (_event, filename) => {
        const eventPath = filename === null
          ? undefined
          : normalizeRelativePath(join(watchRoot, filename.toString()));
        if (eventPath === undefined || plan.configPaths.includes(eventPath)) configRevision += 1;
        // A config refresh can change AGENTS.md from input to output or vice versa.
        if (eventPath === ROOT_GUIDANCE_PATH) {
          pendingRootGuidance = {};
          if (plan.nativeRootGuidance === true) flushPendingRootGuidance();
          // A first authored AGENTS.md can select native mode without a config edit.
          else rediscoverRootGuidance(configRevision);
        } else if (shouldRunDevPreviewForPath(plan, eventPath)) {
          debouncer.trigger(eventPath ?? "change");
        }
      }));
    }
  } catch (error) {
    for (const watcher of watchers) watcher.close();
    runtime.removeSignalListeners(signalStop);
    if (stream === undefined) throw error;
    recordStreamFailure(error, "watch-setup");
    return;
  }

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const stop = (operationError?: unknown) => {
      if (stopping) return;
      stopping = true;
      debouncer.cancel();
      for (const watcher of watchers) watcher.close();
      runtime.removeSignalListeners(signalStop);
      void (async () => {
        try {
          await activeOperation;
          if (operationError !== undefined) throw operationError;
          if (stream === undefined) output.write("skillset: dev watch stopped\n");
          else stream.completed();
          resolvePromise();
        } catch (error) {
          if (stream === undefined) rejectPromise(error);
          else {
            recordStreamFailure(error, "operation");
            resolvePromise();
          }
        }
      })();
    };
    stopFromSignal = () => stop();
    stopWithError = (error) => stop(error);
    if (pendingSignal) stop();
    if (pendingOperationError !== undefined) stop(pendingOperationError);
  });
}

export async function collectDevWatchDirectories(plan: DevWatchPlan): Promise<readonly string[]> {
  const directories = new Set<string>();
  for (const root of plan.watchRoots) {
    const absoluteRoot = resolve(plan.rootPath, root);
    if (!(await isDirectory(absoluteRoot))) continue;
    directories.add(root);
    if (root === plan.sourceRoot) {
      for (const child of await collectDirectories(absoluteRoot)) {
        directories.add(normalizeRelativePath(relative(plan.rootPath, child)));
      }
    }
  }
  return [...directories].sort();
}

function renderDevWatchStart(plan: DevWatchPlan, mode: DevWatchMode): string {
  if (mode === "write") {
    return [
      "skillset: dev watch started (write mode)",
      `  source: ${plan.sourceRoot}`,
      `  watching: ${plan.watchRoots.join(", ")}`,
      `  ignoring: ${plan.ignoredRoots.join(", ")}`,
      "  writes: enabled; applies generated output with build ownership and backup safeguards",
      "  recovery: if a backup is reported, use skillset restore <backup-id>",
    ].join("\n") + "\n";
  }

  return [
    "skillset: dev watch started (preview-only)",
    `  source: ${plan.sourceRoot}`,
    `  watching: ${plan.watchRoots.join(", ")}`,
    `  ignoring: ${plan.ignoredRoots.join(", ")}`,
    "  writes: disabled; use skillset build --yes to write generated output",
  ].join("\n") + "\n";
}

async function runDevWatchOnce(
  rootPath: string,
  options: SkillsetOptions,
  mode: DevWatchMode,
  reason = "initial"
): Promise<DevWatchPreviewReport> {
  return mode === "write"
    ? runDevWatchApply(rootPath, options, reason)
    : runDevWatchPreview(rootPath, options, reason);
}

async function collectDirectories(rootPath: string): Promise<readonly string[]> {
  const directories: string[] = [];
  const entries = await readdir(rootPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(rootPath, entry.name);
    directories.push(child);
    directories.push(...await collectDirectories(child));
  }
  return directories;
}

async function isDirectory(path: string): Promise<boolean> {
  // ENOTDIR is not absence here: a configured watch root through a file must
  // not silently disappear from the watch set.
  return directoryExists(path, { missing: MISSING_PATH_ENOENT, probe: "stat" });
}

function normalizeEventPath(rootPath: string, eventPath: string): string | undefined {
  const absolute = isAbsolute(eventPath) ? eventPath : resolve(rootPath, eventPath);
  if (!isPathInside(rootPath, absolute, { allowEqual: true })) return undefined;
  return normalizeRelativePath(relative(rootPath, absolute));
}

function relativePath(rootPath: string, path: string): string {
  return normalizeRelativePath(relative(rootPath, path));
}

function normalizeRelativePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+/gu, "/").replace(/\/$/u, "") || ".";
}

function isSameOrInside(path: string, root: string): boolean {
  return isPathInside(root, path, { allowEqual: true, path: posix });
}

function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values.map(normalizeRelativePath))].sort();
}
