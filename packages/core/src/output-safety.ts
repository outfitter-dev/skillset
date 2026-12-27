import { lstat, readdir, readFile, realpath, stat } from "./workspace-fs";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";

import {
  type AtomicFilePublicationTestHooks,
  publishAtomicFile,
} from "./atomic-file-publication";
import { readOutputConfig, readSkillsetMetadata, targetNames } from "./config";
import {
  parseGeneratedLock,
  type GeneratedLockSchemaVersion,
  type ParsedGeneratedLockItem,
} from "./generated-lock";
import {
  GeneratedLockReadError,
  parseCurrentLockOrCorrupt,
  readCurrentGeneratedLockFromDisk,
} from "./generated-lock-read";
import { hasValidLockProvenance } from "./lock-provenance";
import { compareStrings, PathContainmentError, resolveInside } from "./path";
import { isMissingPathError, MISSING_PATH_ENOENT } from "./fs-existence";
import { InputValidationError } from "./input-validation-error";
import { prepareRepositoryMutationPath } from "./repository-mutation";
import {
  formatGeneratedFileMode,
  supportsGeneratedFileModes,
} from "./generated-file-mode";
import { renderValidatedJson } from "./structured-output";
import { hashOwnedSettingsEntries } from "./settings-entry";
import {
  skillsetDiagnostic,
  type SkillsetDiagnostic,
  type SkillsetWriteSummary,
} from "./operation-result";
import {
  createOperationalPathContext,
  logicalOperationalPath,
  resolveOperationalPath,
} from "./operational-cache";
import type { GeneratedFileMode, JsonRecord, RenderedFile, SkillsetOptions } from "./types";
import { isJsonRecord, parseYamlRecord } from "./yaml";
import { gitSafeEnv } from "./git-env";
import { readSkillsetWorkspaceConfig } from "./xdg";
import { CLAUDE_RULES_OUTPUT_ROOT } from "./targets";

export const WORKSPACE_LOCK_FILE = "skillset.lock";
export const OUTPUT_BACKUP_ROOT = ".skillset/snapshots";
export { corruptWorkspaceLock } from "./generated-lock-read";

export type OutPath = (path: string) => string;
export type OutputPathResolver = (path: string) => string;
export type OutputPathDisplayMapper = (absolutePath: string) => string;

export interface ManagedOutputState {
  /** Managed paths whose bytes on disk no longer match the lock's `outputHash`. */
  readonly editedPaths: ReadonlySet<string>;
  readonly hasBaseline: boolean;
  readonly partialPaths: ReadonlySet<string>;
  /** Locks read from managed output roots. A lock-named file elsewhere is payload. */
  readonly lockPaths: ReadonlySet<string>;
  readonly paths: ReadonlySet<string>;
  /**
   * Managed paths whose lock item yields no trustworthy disk-vs-lock verdict:
   * the lock records no `outputHash`, its hashes are untrusted, or a sibling
   * file in the same item is absent so the item hash cannot be recomputed.
   * `editedPaths` still lists these paths conservatively, but a caller that
   * needs to tell "edited" from "unknowable" must consult this set.
   */
  readonly lockIncomparablePaths: ReadonlySet<string>;
  /** Paths whose fresh render still matches the lock, so their source has not moved on. */
  readonly renderUnchangedPaths: ReadonlySet<string>;
  /**
   * Managed paths whose lock item no longer matches a fresh render. Populated
   * only when the caller supplies
   * {@link ManagedOutputProvenancePolicy.renderedByPath}; otherwise empty.
   */
  readonly renderDriftPaths: ReadonlySet<string>;
}

export type OutputBackupReason = "managed-target-edit" | "unmanaged-collision";
export type OutputBackupAction = "delete" | "overwrite";

export interface OutputBackupRecord {
  readonly action: OutputBackupAction;
  readonly backupPath: string;
  readonly generatedHash?: string;
  readonly generatedMode?: string;
  readonly originalHash: string;
  readonly originalMode?: string;
  readonly reason: OutputBackupReason;
  readonly sourcePath?: string;
  readonly targetPath: string;
}

export type OutputBackupPlanRecord = Omit<OutputBackupRecord, "backupPath">;

export type OutputWritePreimage =
  | {
      readonly state: "absent";
      readonly targetPath: string;
    }
  | {
      readonly content: Uint8Array;
      readonly mode?: string;
      readonly state: "present";
      readonly targetPath: string;
    };

export interface OutputBackupPlan {
  readonly preflightDiagnostics: readonly SkillsetDiagnostic[];
  readonly preimages: readonly OutputWritePreimage[];
  readonly records: readonly (OutputBackupPlanRecord & {
    readonly content: Uint8Array;
  })[];
}

export interface OutputBackupGitStorage {
  readonly commit: string;
  readonly gitDir: string;
  readonly kind: "git";
  readonly ref: string;
}

export interface OutputBackupManifest {
  readonly generatedBy: string;
  readonly records: readonly OutputBackupRecord[];
  readonly runHash: string;
  readonly runId: string;
  readonly schemaVersion: 2;
  readonly storage: OutputBackupGitStorage;
}

export interface OutputBackupSummary {
  readonly manifestPath: string;
  readonly records: readonly OutputBackupRecord[];
  readonly runHash: string;
  readonly runId: string;
}

export interface OutputBackupRestoreReport {
  readonly manifestPath: string;
  readonly restoredPaths: readonly string[];
  readonly runId: string;
  readonly write: boolean;
}

export type OutputBackupInspectionState =
  | "restorable-now"
  | "blocked-by-current-target"
  | "corrupt-or-unavailable";

export interface OutputBackupInspectionRecord {
  readonly action?: OutputBackupAction;
  readonly detail?: string;
  readonly reason?: OutputBackupReason;
  readonly sourcePath?: string;
  readonly state: OutputBackupInspectionState;
  readonly targetPath?: string;
}

export interface OutputBackupInspectionRun {
  readonly detail?: string;
  readonly manifestPath: string;
  readonly records: readonly OutputBackupInspectionRecord[];
  readonly runId: string;
  readonly state: OutputBackupInspectionState;
}

export interface OutputBackupInspectionReport {
  readonly runs: readonly OutputBackupInspectionRun[];
}

interface OutputBackupManifestEnvelope extends Omit<OutputBackupManifest, "records"> {
  readonly rawRecords: readonly unknown[];
}

interface ParsedLock {
  readonly items: readonly ParsedGeneratedLockItem[];
  readonly outputHashesTrusted: boolean;
  readonly schemaVersion: GeneratedLockSchemaVersion;
}

interface LockFileEntry {
  readonly displayPath: string;
  readonly file: string;
}

/**
 * What the current render says about managed output. Rendered paths distinguish
 * repairable active output from stale paths that an invalid lock must not
 * authorize for cleanup; rendered content supplies the "render vs lock" axis of
 * the three-way repair verdict (SET-599).
 */
export interface ManagedOutputProvenancePolicy {
  readonly activeRenderedPaths: ReadonlySet<string>;
  /**
   * Rendered content by managed output path. Supply it to populate
   * {@link ManagedOutputState.renderDriftPaths}; omit it when the caller has no
   * render in hand and only needs baseline and edit evidence.
   */
  readonly renderedByPath?: ReadonlyMap<string, RenderedFile>;
}

export async function readManagedOutputState(
  rootPath: string,
  liveOutputRoots: readonly string[],
  includeWorkspaceLock: boolean,
  outPath: OutPath,
  resolveOutputPath: OutputPathResolver = (path) => resolveInside(rootPath, path),
  _displayOutputPath: OutputPathDisplayMapper = (absolutePath) => relative(rootPath, absolutePath),
  strictOutputRoots: ReadonlySet<string> = new Set(),
  provenancePolicy?: ManagedOutputProvenancePolicy
): Promise<ManagedOutputState> {
  const lockPaths = new Set<string>();
  const paths = new Set<string>();
  const partialPaths = new Set<string>();
  const editedPaths = new Set<string>();
  const lockIncomparablePaths = new Set<string>();
  const renderUnchangedPaths = new Set<string>();
  const renderDriftPaths = new Set<string>();
  const sinks = {
    editedPaths,
    lockIncomparablePaths,
    renderUnchangedPaths,
    lockPaths,
    partialPaths,
    paths,
    renderDriftPaths,
  };
  let hasBaseline = false;

  if (includeWorkspaceLock) {
    hasBaseline = (await addManagedPathsFromLock(WORKSPACE_LOCK_FILE, ".", outPath, sinks, resolveOutputPath, false, provenancePolicy)) || hasBaseline;
  }

  for (const outputRoot of liveOutputRoots) {
    hasBaseline = (await addManagedPathsFromLock(join(outputRoot, WORKSPACE_LOCK_FILE), outputRoot, outPath, sinks, resolveOutputPath, strictOutputRoots.has(outputRoot), provenancePolicy)) || hasBaseline;
  }

  return {
    editedPaths,
    hasBaseline,
    lockIncomparablePaths,
    renderUnchangedPaths,
    lockPaths,
    partialPaths,
    paths,
    renderDriftPaths,
  };
}

/** Mutable accumulators filled while walking each managed lock. */
interface ManagedOutputStateSinks {
  readonly editedPaths: Set<string>;
  readonly lockIncomparablePaths: Set<string>;
  readonly renderUnchangedPaths: Set<string>;
  readonly lockPaths: Set<string>;
  readonly partialPaths: Set<string>;
  readonly paths: Set<string>;
  readonly renderDriftPaths: Set<string>;
}

/**
 * Recover scoped baseline evidence without loading the source graph. This is
 * deliberately narrower than graph resolution: a malformed source unit must
 * not hide already-managed output from read-only status and readiness checks.
 */
export async function independentlyObservedOutputBaseline(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<boolean> {
  return (await inspectIndependentOutputBaseline(rootPath, options, false)).hasBaseline;
}

/** Preserve corrupt-lock evidence independently of source graph discovery. */
export async function independentlyObserveOutputBaseline(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<{ readonly hasBaseline: boolean; readonly corruptLocks: readonly GeneratedLockReadError[] }> {
  return inspectIndependentOutputBaseline(rootPath, options, true);
}

async function inspectIndependentOutputBaseline(
  rootPath: string,
  options: SkillsetOptions,
  inspectAllRoots: boolean
): Promise<{ readonly hasBaseline: boolean; readonly corruptLocks: readonly GeneratedLockReadError[] }> {
  const corruptLocks: GeneratedLockReadError[] = [];
  const configPath = join(rootPath, "skillset.yaml");
  let configText: string | undefined;
  try {
    configText = await readFile(configPath, "utf8");
  } catch (error) {
    if (!isMissingPathError(error, MISSING_PATH_ENOENT)) throw error;
    // Fixed default roots remain independently observable without config.
  }
  let config: JsonRecord = {};
  if (configText !== undefined) {
    try {
      config = parseYamlRecord(configText, configPath);
    } catch (error) {
      if (!(error instanceof InputValidationError)) throw error;
      // Malformed authored config does not invalidate fixed-root evidence.
    }
  }

  let workspaceCacheKey: string | undefined;
  try {
    workspaceCacheKey = readSkillsetWorkspaceConfig(config, configPath).cacheKey;
  } catch (error) {
    if (!(error instanceof InputValidationError)) throw error;
    // A malformed workspace stanza cannot invalidate ordinary local evidence.
  }

  let outputs = readOutputConfig(
    {},
    {},
    options.distDir === undefined ? {} : { distDir: options.distDir }
  );
  try {
    outputs = readOutputConfig(
      config,
      readSkillsetMetadata(config, configPath),
      options.distDir === undefined ? {} : { distDir: options.distDir }
    );
  } catch (error) {
    if (!(error instanceof InputValidationError)) throw error;
    // Invalid output configuration falls back to fixed default roots only.
  }

  const scopes = options.scopes;
  const includesScope = (scope: "plugins" | "project" | "repo") =>
    scopes === undefined || scopes.includes(scope);
  const includedTargets = new Set(options.targetFilter ?? targetNames());
  const outputRoots = new Set<string>();
  if (includesScope("plugins")) {
    for (const target of targetNames()) {
      if (includedTargets.has(target)) outputRoots.add(outputs.plugins[target]);
    }
    addDeclaredProviderOutputRoots(
      outputRoots,
      config,
      "plugins",
      rootPath,
      includedTargets
    );
  }
  if (includesScope("repo")) {
    for (const target of targetNames()) {
      if (includedTargets.has(target)) outputRoots.add(outputs.skills[target]);
    }
    addDeclaredProviderOutputRoots(
      outputRoots,
      config,
      "skills",
      rootPath,
      includedTargets
    );
  }

  if (includesScope("project") && includedTargets.has("claude")) {
    // Scoped Claude rules keep their own lock beside the projected rule files.
    outputRoots.add(CLAUDE_RULES_OUTPUT_ROOT);
  }

  const outPath = options.isolated === true
    ? (path: string) => join(".skillset/cache/latest", path)
    : (path: string) => path;
  const pathContext = createOperationalPathContext(rootPath, {
    ...(workspaceCacheKey === undefined ? {} : { workspaceCacheKey }),
    ...(options.xdg?.env === undefined ? {} : { env: options.xdg.env }),
    ...(options.xdg?.homeDir === undefined ? {} : { homeDir: options.xdg.homeDir }),
  });
  const inspect = async (
    liveOutputRoots: readonly string[],
    includeWorkspaceLock: boolean
  ): Promise<boolean> => {
    try {
      return (await readManagedOutputState(
        rootPath,
        liveOutputRoots,
        includeWorkspaceLock,
        outPath,
        (path) => resolveOperationalPath(pathContext, path),
        (path) => logicalOperationalPath(pathContext, path)
      )).hasBaseline;
    } catch (error) {
      if (
        error instanceof GeneratedLockReadError &&
        (error.kind === "invalid-json" || error.kind === "schema")
      ) {
        corruptLocks.push(error);
        return false;
      }
      throw error;
    }
  };

  let hasBaseline = includesScope("project") && await inspect([], true);
  for (const outputRoot of [...outputRoots].sort(compareStrings)) {
    // Boolean baseline recovery needs only one witness; status needs every blocker.
    if (hasBaseline && !inspectAllRoots) break;
    if (await inspect([outputRoot], false)) hasBaseline = true;
  }
  return { hasBaseline, corruptLocks };
}

function addDeclaredProviderOutputRoots(
  outputRoots: Set<string>,
  config: JsonRecord,
  surface: "plugins" | "skills",
  rootPath: string,
  includedTargets: ReadonlySet<string>
): void {
  for (const target of targetNames()) {
    if (!includedTargets.has(target)) continue;
    const targetConfig = config[target];
    if (!isJsonRecord(targetConfig)) continue;
    const output = targetConfig[surface];
    if (!isJsonRecord(output)) continue;
    const path = output.path;
    if (typeof path !== "string" || path.trim().length === 0) continue;
    try {
      resolveInside(rootPath, path);
      outputRoots.add(path);
    } catch (error) {
      if (!(error instanceof PathContainmentError)) throw error;
      // Graph validation owns invalid output-path diagnostics.
    }
  }
}

export async function prepareOutputBackups(
  rootPath: string,
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  managedState: ManagedOutputState,
  resolveOutputPath: OutputPathResolver = (path) => resolveInside(rootPath, path)
): Promise<{
  readonly backup?: OutputBackupSummary;
  readonly diagnostics: readonly SkillsetDiagnostic[];
}> {
  return persistOutputBackupPlan(
    rootPath,
    await planOutputBackups(
      rootPath,
      rendered,
      deletePaths,
      managedState,
      resolveOutputPath
    )
  );
}

export async function planOutputBackups(
  rootPath: string,
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  managedState: ManagedOutputState,
  resolveOutputPath: OutputPathResolver = (path) => resolveInside(rootPath, path)
): Promise<OutputBackupPlan> {
  const [caseOnlyManagedInspection, preflightDiagnostics, preimages] =
    await Promise.all([
      inspectCaseOnlyManagedAliases(
        rendered,
        deletePaths,
        managedState,
        resolveOutputPath
      ),
      diagnoseOutputShapeCollisions(rendered, deletePaths, resolveOutputPath),
      collectOutputWritePreimages(
        [...rendered.map((file) => file.path), ...deletePaths],
        resolveOutputPath
      ),
    ]);
  return {
    preflightDiagnostics,
    preimages,
    records: collectOutputBackupRecords(
      rendered,
      deletePaths,
      managedState,
      new Map(preimages.map((preimage) => [preimage.targetPath, preimage])),
      caseOnlyManagedInspection
    ),
  };
}

export interface OutputBackupPersistTestHooks extends AtomicFilePublicationTestHooks {
  readonly afterPayloadStorage?: () => Promise<void> | void;
}

export async function persistOutputBackupPlan(
  rootPath: string,
  plan: OutputBackupPlan,
  testHooks: OutputBackupPersistTestHooks = {}
): Promise<{
  readonly backup?: OutputBackupSummary;
  readonly diagnostics: readonly SkillsetDiagnostic[];
}> {
  const { records } = plan;

  if (records.length === 0) return { diagnostics: [] };

  const seed = {
    now: new Date().toISOString(),
    records: records.map(({ content: _content, ...record }) => record).sort((left, right) => compareStrings(left.targetPath, right.targetPath)),
    random: randomUUID(),
  };
  const runHash = `sha256:${createHash("sha256").update(JSON.stringify(seed)).digest("hex")}`;
  const runId = runHash.slice("sha256:".length, "sha256:".length + 12);
  const manifestPath = join(OUTPUT_BACKUP_ROOT, runId, "manifest.json");
  const { records: finalized, storage } = await writeGitBackupStorage(rootPath, runId, records);
  await testHooks.afterPayloadStorage?.();

  const manifest: OutputBackupManifest = {
    generatedBy: "skillset@0.1.0",
    records: finalized,
    runHash,
    runId,
    schemaVersion: 2 as const,
    storage,
  };
  // The manifest is the snapshot completion marker. Publish it only after
  // backup payloads are stored so an interrupted run cannot look restorable.
  const manifestAbsolutePath = resolveInside(rootPath, manifestPath);
  await prepareRepositoryMutationPath(rootPath, manifestAbsolutePath, { replacesLeaf: true });
  await publishAtomicFile(
    manifestAbsolutePath,
    renderValidatedJson(manifest as unknown as JsonRecord, manifestPath),
    { testHooks }
  );

  return {
    backup: { manifestPath, records: finalized, runHash, runId },
    diagnostics: finalized.map((record) => backupDiagnostic(record, runId, manifestPath)),
  };
}

export async function discardOutputBackup(
  rootPath: string,
  backup: OutputBackupSummary
): Promise<void> {
  if (!/^[a-f0-9]{8,64}$/.test(backup.runId)) {
    throw new Error(`skillset: cannot discard invalid backup id ${JSON.stringify(backup.runId)}`);
  }
  await rm(resolveInside(rootPath, join(OUTPUT_BACKUP_ROOT, backup.runId)), {
    force: true,
    recursive: true,
  });
  try {
    await rmdir(resolveInside(rootPath, OUTPUT_BACKUP_ROOT));
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      (error.code !== "ENOENT" && error.code !== "ENOTEMPTY")
    ) throw error;
  }
}

export async function diagnoseOutputBackupPreflight(
  rootPath: string,
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  managedState: ManagedOutputState,
  resolveOutputPath: OutputPathResolver = (path) => resolveInside(rootPath, path)
): Promise<readonly SkillsetDiagnostic[]> {
  const plan = await planOutputBackups(
    rootPath,
    rendered,
    deletePaths,
    managedState,
    resolveOutputPath
  );
  return diagnoseOutputBackupPlan(plan);
}

export function diagnoseOutputBackupPlan(
  plan: OutputBackupPlan
): readonly SkillsetDiagnostic[] {
  return [
    ...plan.preflightDiagnostics,
    ...plan.records.map(preflightBackupDiagnostic),
  ];
}

export function isOutputBackupId(value: string): boolean {
  return /^[a-f0-9]{8,64}$/.test(value);
}

export async function restoreOutputBackup(
  rootPath: string,
  runId: string,
  options: { readonly write?: boolean } = {}
): Promise<OutputBackupRestoreReport> {
  if (!isOutputBackupId(runId)) {
    throw new Error(`skillset: expected backup id to be a lowercase hex ref, received ${JSON.stringify(runId)}`);
  }

  const manifestPath = join(OUTPUT_BACKUP_ROOT, runId, "manifest.json");
  const manifest = await readBackupManifest(rootPath, manifestPath, runId);
  await assertBackupStorage(rootPath, manifest);
  const restoredPaths: string[] = [];
  const backupContents = new Map<string, Uint8Array>();

  for (const record of manifest.records) {
    const targetPath = resolveInside(rootPath, record.targetPath);
    const backupContent = await readBackupContent(rootPath, manifest, record);
    assertBackupPayloadIntegrity(record, backupContent);
    await assertRestoreTargetIsSafe(record, targetPath);
    backupContents.set(record.targetPath, backupContent);
    restoredPaths.push(record.targetPath);
  }

  if (options.write === true) {
    for (const record of manifest.records) {
      const targetPath = resolveInside(rootPath, record.targetPath);
      await prepareRepositoryMutationPath(rootPath, targetPath);
      await writeFile(targetPath, backupContents.get(record.targetPath) ?? (await readBackupContent(rootPath, manifest, record)));
      if (record.originalMode !== undefined && supportsGeneratedFileModes()) {
        await chmod(targetPath, Number.parseInt(record.originalMode, 8));
      }
    }
  }

  return {
    manifestPath,
    restoredPaths: restoredPaths.sort(compareStrings),
    runId,
    write: options.write === true,
  };
}

/**
 * Read backup state without creating snapshot roots or changing the filesystem.
 *
 * Each existing snapshot directory is isolated so that one damaged backup does
 * not hide independently inspectable siblings. A run is selectable only when
 * every one of its records is restorable at the instant of inspection; restore
 * repeats these guards immediately before it writes to remain race-safe.
 */
export async function inspectOutputBackups(rootPath: string): Promise<OutputBackupInspectionReport> {
  const backupRoot = resolveInside(rootPath, OUTPUT_BACKUP_ROOT);
  let entries: readonly Dirent[];
  try {
    entries = await readdir(backupRoot, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return { runs: [] };
    throw error;
  }

  const runs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .toSorted((left, right) => compareStrings(left.name, right.name))
      .map((entry) => inspectOutputBackupRun(rootPath, entry.name))
  );
  return { runs };
}

export function withBackupSummary(
  summary: SkillsetWriteSummary,
  backup: OutputBackupSummary | undefined
): SkillsetWriteSummary {
  if (backup === undefined) return summary;
  return {
    ...summary,
    backupManifestPath: backup.manifestPath,
    backupRecords: backup.records,
    backupRunId: backup.runId,
  };
}

async function addManagedPathsFromLock(
  lockPath: string,
  expectedOutputRoot: string,
  outPath: OutPath,
  sinks: ManagedOutputStateSinks,
  resolveOutputPath: OutputPathResolver,
  requireProvenance: boolean,
  provenancePolicy: ManagedOutputProvenancePolicy | undefined
): Promise<boolean> {
  const {
    editedPaths,
    lockIncomparablePaths,
    renderUnchangedPaths,
    lockPaths,
    partialPaths,
    paths,
    renderDriftPaths,
  } = sinks;
  const renderedByPath = provenancePolicy?.renderedByPath;
  const displayLockPath = outPath(lockPath);
  const lock = await readManagedLock(
    lockPath,
    displayLockPath,
    expectedOutputRoot,
    resolveOutputPath,
    requireProvenance,
    outPath,
    provenancePolicy
  );
  if (lock === undefined) return false;
  lockPaths.add(displayLockPath);
  paths.add(displayLockPath);

  for (const item of lock.items) {
    const files = item.files
      .map((file) => ({ displayPath: outPath(joinOutputRoot(expectedOutputRoot, file)), file }))
      .sort((left, right) => compareStrings(left.file, right.file));
    if (item.kind === "settings-entry") {
      for (const file of files) {
        paths.add(file.displayPath);
        partialPaths.add(file.displayPath);
      }
    } else {
      for (const file of files) paths.add(file.displayPath);
    }
    if (!lock.outputHashesTrusted) {
      for (const file of files) {
        lockIncomparablePaths.add(file.displayPath);
        if (await exists(resolveOutputPath(file.displayPath))) {
          editedPaths.add(file.displayPath);
        }
      }
      continue;
    }
    if (item.outputHash === undefined) {
      for (const file of files) lockIncomparablePaths.add(file.displayPath);
      continue;
    }
    if (renderedByPath !== undefined) {
      const renderHash = renderedOutputHash(files, item, lock.schemaVersion, renderedByPath);
      if (renderHash !== undefined && renderHash !== item.outputHash) {
        for (const file of files) renderDriftPaths.add(file.displayPath);
      }
      if (renderHash === item.outputHash) {
        for (const file of files) renderUnchangedPaths.add(file.displayPath);
      }
    }
    const currentHash = await currentOutputHash(files, item, lock.schemaVersion, resolveOutputPath);
    if (currentHash === undefined) {
      // A member file is absent, so the item hash cannot be recomputed. Every
      // surviving member is unknowable rather than proven edited.
      for (const file of files) {
        lockIncomparablePaths.add(file.displayPath);
        if (await exists(resolveOutputPath(file.displayPath))) editedPaths.add(file.displayPath);
      }
      continue;
    }
    if (currentHash === item.outputHash) continue;
    for (const file of files) editedPaths.add(file.displayPath);
  }
  return lock.items.some((item) => item.outputHash !== undefined);
}

async function readManagedLock(
  lockPath: string,
  displayLockPath: string,
  expectedOutputRoot: string,
  resolveOutputPath: OutputPathResolver,
  requireProvenance: boolean,
  outPath: OutPath,
  provenancePolicy: ManagedOutputProvenancePolicy | undefined
): Promise<ParsedLock | undefined> {
  const read = await readCurrentGeneratedLockFromDisk(
    resolveOutputPath(displayLockPath),
    {
      expectedOutputRoot,
      logicalPath: displayLockPath,
      missing: "absent",
      provenance: requireProvenance ? "require" : "inspect",
    }
  );
  if (read.kind === "absent") return undefined;

  let lock = read.lock;
  if (
    !requireProvenance &&
    requiresProvenanceForUnplannedPaths(
      lock,
      expectedOutputRoot,
      outPath,
      provenancePolicy
    )
  ) {
    lock = parseCurrentLockOrCorrupt(read.raw, {
      expectedOutputRoot,
      logicalPath: displayLockPath,
      provenance: "require",
    });
  }
  return {
    items: lock.items,
    outputHashesTrusted:
      lock.schemaVersion < 3 ||
      (isJsonRecord(read.raw) && hasValidLockProvenance(read.raw)),
    schemaVersion: lock.schemaVersion,
  };
}

function requiresProvenanceForUnplannedPaths(
  lock: { readonly items: readonly ParsedGeneratedLockItem[] },
  outputRoot: string,
  outPath: OutPath,
  policy: ManagedOutputProvenancePolicy | undefined
): boolean {
  if (policy === undefined) return false;
  return lock.items.some((item) =>
    item.files.some(
      (file) =>
        !policy.activeRenderedPaths.has(
          outPath(joinOutputRoot(outputRoot, file))
        )
    )
  );
}

async function currentOutputHash(
  files: readonly LockFileEntry[],
  item: ParsedGeneratedLockItem,
  schemaVersion: GeneratedLockSchemaVersion,
  resolveOutputPath: OutputPathResolver
): Promise<string | undefined> {
  if (item.kind === "settings-entry") {
    const entry = files[0];
    if (files.length !== 1 || entry === undefined || item.ownedEntries === undefined) return undefined;
    const outputPath = resolveOutputPath(entry.displayPath);
    if (!(await exists(outputPath))) return undefined;
    return hashOwnedSettingsEntries(await readFile(outputPath), item.ownedEntries);
  }
  const hash = createHash("sha256");
  hash.update(schemaVersion === 1 ? "skillset-output-v1\0" : "skillset-output-v2\0");

  for (const entry of files) {
    const outputPath = resolveOutputPath(entry.displayPath);
    if (!(await exists(outputPath))) return undefined;
    hash.update(entry.file);
    hash.update("\0");
    if (schemaVersion !== 1) {
      const expectedMode = item.fileModes?.[entry.file];
      if (expectedMode === undefined) return undefined;
      const mode = supportsGeneratedFileModes()
        ? ((await stat(outputPath)).mode & 0o777).toString(8).padStart(4, "0")
        : expectedMode;
      hash.update(mode);
      hash.update("\0");
    }
    hash.update(await readFile(outputPath));
    hash.update("\0");
  }

  return `sha256:${hash.digest("hex")}`;
}

/** One generated file's bytes and mode, as some tree recorded them. */
export interface GeneratedFileSnapshot {
  readonly content: Uint8Array;
  readonly mode: GeneratedFileMode;
}

/**
 * Managed paths whose bytes disagree with the `outputHash` this lock recorded
 * for them.
 *
 * This answers "was this tree's generated output consistent with its own lock",
 * which is what separates a hand-edited generated file from an ordinary stale
 * one. `skillset resolve` asks it of each side of a conflict, because a
 * conflicted path on disk represents neither side.
 *
 * An unreadable or untrusted lock reports every path it claims as disagreeing:
 * absence of evidence is not evidence the output is clean.
 */
export function lockDisagreementPaths(
  lockJson: unknown,
  outputRoot: string,
  snapshots: ReadonlyMap<string, GeneratedFileSnapshot>,
  lockLabel = WORKSPACE_LOCK_FILE
): ReadonlySet<string> {
  const disagreeing = new Set<string>();
  let lock: ReturnType<typeof parseGeneratedLock>;
  try {
    lock = parseGeneratedLock(lockJson, lockLabel);
  } catch {
    return new Set(snapshots.keys());
  }
  const trusted =
    lock.schemaVersion !== 3 ||
    (isJsonRecord(lockJson) && hasValidLockProvenance(lockJson));
  for (const item of lock.items) {
    const files = item.files
      .map((file) => ({
        displayPath: joinOutputRoot(outputRoot, file),
        file,
      }))
      .sort((left, right) => compareStrings(left.file, right.file));
    if (files.some((entry) => !snapshots.has(entry.displayPath))) {
      // A grouped output hash is only comparable when every member is
      // present. Missing side evidence must fail closed: otherwise a conflict
      // can discard an edit in the surviving member merely because its sibling
      // was deleted on that side.
      for (const entry of files) disagreeing.add(entry.displayPath);
      continue;
    }
    if (!trusted || item.outputHash === undefined) {
      for (const entry of files) disagreeing.add(entry.displayPath);
      continue;
    }
    const hash = snapshotOutputHash(files, item, lock.schemaVersion, snapshots);
    if (hash === item.outputHash) continue;
    for (const entry of files) disagreeing.add(entry.displayPath);
  }
  return disagreeing;
}

/** {@link currentOutputHash} over supplied bytes rather than the filesystem. */
function snapshotOutputHash(
  files: readonly LockFileEntry[],
  item: ParsedGeneratedLockItem,
  schemaVersion: GeneratedLockSchemaVersion,
  snapshots: ReadonlyMap<string, GeneratedFileSnapshot>
): string | undefined {
  if (item.kind === "settings-entry") {
    const entry = files[0];
    if (files.length !== 1 || entry === undefined || item.ownedEntries === undefined) return undefined;
    const snapshot = snapshots.get(entry.displayPath);
    return snapshot === undefined ? undefined : hashOwnedSettingsEntries(snapshot.content, item.ownedEntries);
  }
  const hash = createHash("sha256");
  hash.update(schemaVersion === 1 ? "skillset-output-v1\0" : "skillset-output-v2\0");
  for (const entry of files) {
    const snapshot = snapshots.get(entry.displayPath);
    if (snapshot === undefined) return undefined;
    hash.update(entry.file);
    hash.update("\0");
    if (schemaVersion !== 1) {
      const expectedMode = item.fileModes?.[entry.file];
      if (expectedMode === undefined) return undefined;
      hash.update(
        supportsGeneratedFileModes()
          ? formatGeneratedFileMode(snapshot.mode)
          : expectedMode
      );
      hash.update("\0");
    }
    hash.update(snapshot.content);
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

/**
 * The lock's `outputHash` recomputed over a fresh render instead of the bytes on
 * disk. Mirrors {@link currentOutputHash} exactly, so a differing result means
 * the render — not the file — has moved away from the lock.
 */
function renderedOutputHash(
  files: readonly LockFileEntry[],
  item: ParsedGeneratedLockItem,
  schemaVersion: GeneratedLockSchemaVersion,
  renderedByPath: ReadonlyMap<string, RenderedFile>
): string | undefined {
  if (item.kind === "settings-entry") {
    const entry = files[0];
    if (files.length !== 1 || entry === undefined || item.ownedEntries === undefined) return undefined;
    const file = renderedByPath.get(entry.displayPath);
    return file === undefined ? undefined : hashOwnedSettingsEntries(file.content, item.ownedEntries);
  }
  const hash = createHash("sha256");
  hash.update(schemaVersion === 1 ? "skillset-output-v1\0" : "skillset-output-v2\0");

  for (const entry of files) {
    const file = renderedByPath.get(entry.displayPath);
    if (file === undefined) return undefined;
    hash.update(entry.file);
    hash.update("\0");
    if (schemaVersion !== 1) {
      const expectedMode = item.fileModes?.[entry.file];
      if (expectedMode === undefined) return undefined;
      const mode = supportsGeneratedFileModes()
        ? formatGeneratedFileMode(file.mode)
        : expectedMode;
      hash.update(mode);
      hash.update("\0");
    }
    hash.update(file.content);
    hash.update("\0");
  }

  return `sha256:${hash.digest("hex")}`;
}

function collectOutputBackupRecords(
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  managedState: ManagedOutputState,
  preimages: ReadonlyMap<string, OutputWritePreimage>,
  caseOnlyManagedInspection: Awaited<
    ReturnType<typeof inspectCaseOnlyManagedAliases>
  >
): Array<OutputBackupPlanRecord & { readonly content: Uint8Array }> {
  const records: Array<OutputBackupPlanRecord & { readonly content: Uint8Array }> = [];
  const renderedByPath = new Map(rendered.map((file) => [file.path, file]));
  const caseOnlyManagedAliases = caseOnlyManagedInspection.aliases;
  const caseOnlyManagedAliasSources = new Set(
    caseOnlyManagedAliases.values()
  );

  for (const file of rendered) {
    const preimage = preimages.get(file.path);
    if (preimage?.state !== "present") continue;
    const current = preimage.content;
    const managedPath = managedState.paths.has(file.path)
      ? file.path
      : caseOnlyManagedAliases.get(file.path);
    const matchesRendered = bytesEqual(current, file.content) &&
      (!supportsGeneratedFileModes() ||
        preimage.mode === formatGeneratedFileMode(file.mode));
    if (managedPath !== undefined && matchesRendered) continue;
    if (
      managedPath === undefined &&
      !caseOnlyManagedInspection.targets.has(file.path) &&
      matchesRendered
    ) {
      continue;
    }

    if (managedPath === undefined && file.partialOwnership === "settings-entry") {
      continue;
    }

    const reason = managedPath !== undefined
      ? managedState.editedPaths.has(managedPath)
        ? "managed-target-edit"
        : undefined
      : "unmanaged-collision";
    if (reason === undefined) continue;

    records.push({
      action: "overwrite",
      content: current,
      generatedHash: contentHash(file.content),
      ...(supportsGeneratedFileModes() ? { generatedMode: formatGeneratedFileMode(file.mode) } : {}),
      originalHash: contentHash(current),
      ...(preimage.mode === undefined ? {} : { originalMode: preimage.mode }),
      reason,
      ...(file.sourcePath === undefined ? {} : { sourcePath: canonicalBackupRecordPath(file.sourcePath) }),
      targetPath: canonicalBackupRecordPath(file.path),
    });
  }

  for (const targetPath of deletePaths) {
    if (caseOnlyManagedAliasSources.has(targetPath)) continue;
    if (!managedState.editedPaths.has(targetPath)) continue;
    if (renderedByPath.has(targetPath)) continue;
    const preimage = preimages.get(targetPath);
    if (preimage?.state !== "present") continue;
    const current = preimage.content;
    records.push({
      action: "delete",
      content: current,
      originalHash: contentHash(current),
      ...(preimage.mode === undefined ? {} : { originalMode: preimage.mode }),
      reason: "managed-target-edit",
      targetPath: canonicalBackupRecordPath(targetPath),
    });
  }

  return records.sort((left, right) => compareStrings(left.targetPath, right.targetPath));
}

async function diagnoseOutputShapeCollisions(
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  resolveOutputPath: OutputPathResolver
): Promise<readonly SkillsetDiagnostic[]> {
  const diagnostics: SkillsetDiagnostic[] = [];
  for (const file of rendered) {
    const absolutePath = resolveOutputPath(file.path);
    const entry = await lstat(absolutePath).catch((error: unknown) => {
      if (isNotFound(error)) {
        return;
      }
      throw error;
    });
    if (entry === undefined || entry.isFile()) {
      continue;
    }
    if (!entry.isDirectory()) {
      diagnostics.push(outputShapeCollisionDiagnostic(file.path));
      continue;
    }
    const collision = await firstUnmanagedDirectoryEntry(
      absolutePath,
      file.path,
      deletePaths
    );
    if (collision !== undefined) {
      diagnostics.push(outputShapeCollisionDiagnostic(collision));
    }
  }
  return diagnostics;
}

async function firstUnmanagedDirectoryEntry(
  absoluteDirectory: string,
  logicalDirectory: string,
  deletePaths: readonly string[]
): Promise<string | undefined> {
  const entries = await readdir(absoluteDirectory, { withFileTypes: true });
  for (const entry of entries.toSorted((left, right) =>
    compareStrings(left.name, right.name)
  )) {
    const logicalPath = `${logicalDirectory}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      return logicalPath;
    }
    const coveredByDelete = deletePaths.some(
      (path) => path === logicalPath || logicalPath.startsWith(`${path}/`)
    );
    if (coveredByDelete) {
      continue;
    }
    const containsManagedDelete = deletePaths.some((path) =>
      path.startsWith(`${logicalPath}/`)
    );
    if (entry.isDirectory() && containsManagedDelete) {
      const nested = await firstUnmanagedDirectoryEntry(
        join(absoluteDirectory, entry.name),
        logicalPath,
        deletePaths
      );
      if (nested === undefined) {
        continue;
      }
      return nested;
    }
    return logicalPath;
  }
  return undefined;
}

function outputShapeCollisionDiagnostic(path: string): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "unmanaged-output-collision",
    featureId: "output-safety",
    message: `existing output shape is not fully owned by Skillset; refusing to replace ${path}`,
    outputPath: path,
    severity: "error",
  });
}

async function inspectCaseOnlyManagedAliases(
  rendered: readonly RenderedFile[],
  deletePaths: readonly string[],
  managedState: ManagedOutputState,
  resolveOutputPath: OutputPathResolver
): Promise<{
  readonly aliases: ReadonlyMap<string, string>;
  readonly targets: ReadonlySet<string>;
}> {
  const renderedByCase = new Map<string, RenderedFile[]>();
  const staleManagedByCase = new Map<string, string[]>();
  for (const file of rendered) {
    const key = file.path.toLowerCase();
    renderedByCase.set(key, [...(renderedByCase.get(key) ?? []), file]);
  }
  for (const path of deletePaths) {
    if (!managedState.paths.has(path)) continue;
    const key = path.toLowerCase();
    staleManagedByCase.set(key, [
      ...(staleManagedByCase.get(key) ?? []),
      path,
    ]);
  }

  const aliases = new Map<string, string>();
  const candidateTargets = new Set<string>();
  for (const [key, renderedTargets] of renderedByCase) {
    const sources = staleManagedByCase.get(key) ?? [];
    if (renderedTargets.length !== 1 || sources.length !== 1) continue;
    const target = renderedTargets[0]?.path;
    const source = sources[0];
    if (target === undefined || source === undefined || target === source) {
      continue;
    }
    candidateTargets.add(target);
    try {
      const [sourcePath, targetPath] = await Promise.all([
        realpath(resolveOutputPath(source)),
        realpath(resolveOutputPath(target)),
      ]);
      if (sourcePath === targetPath) aliases.set(target, source);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return { aliases, targets: candidateTargets };
}

async function collectOutputWritePreimages(
  targetPaths: readonly string[],
  resolveOutputPath: OutputPathResolver
): Promise<readonly OutputWritePreimage[]> {
  const preimages: OutputWritePreimage[] = [];
  for (const targetPath of [...new Set(targetPaths)].sort(compareStrings)) {
    const absolutePath = resolveOutputPath(targetPath);
    const entry = await lstat(absolutePath).catch((error: unknown) => {
      if (isNotFound(error)) return;
      throw error;
    });
    if (entry === undefined) {
      preimages.push({ state: "absent", targetPath });
      continue;
    }
    if (entry.isDirectory()) continue;
    const content = await readFile(absolutePath);
    const currentStats = await stat(absolutePath);
    preimages.push({
      content,
      ...(supportsGeneratedFileModes()
        ? { mode: formatDiskMode(currentStats.mode) }
        : {}),
      state: "present",
      targetPath,
    });
  }
  return preimages;
}

function preflightBackupDiagnostic(record: OutputBackupPlanRecord): SkillsetDiagnostic {
  const reason = record.reason === "managed-target-edit"
    ? "existing generated output differs from the previous lock"
    : "existing file is not owned by Skillset";
  return skillsetDiagnostic({
    code: record.reason === "managed-target-edit" ? "managed-output-edited" : "unmanaged-output-collision",
    featureId: "output-safety",
    message: record.reason === "managed-target-edit"
      ? `${reason}; ${record.targetPath} will be backed up before ${record.action}`
      : `${reason}; ${record.targetPath} requires an explicit recovery decision before ${record.action}`,
    outputPath: record.targetPath,
    severity: "warning",
  });
}

function backupDiagnostic(record: OutputBackupRecord, runId: string, manifestPath: string): SkillsetDiagnostic {
  const reason = record.reason === "managed-target-edit"
    ? "existing generated output differs from the previous lock"
    : "existing file is not owned by Skillset";
  return skillsetDiagnostic({
    code: record.reason === "managed-target-edit" ? "managed-output-edited" : "unmanaged-output-collision",
    featureId: "output-safety",
    message: `${reason}; backed up ${record.targetPath} before ${record.action} (${runId}, ${manifestPath})`,
    outputPath: record.targetPath,
    severity: "warning",
  });
}

async function writeGitBackupStorage(
  rootPath: string,
  runId: string,
  records: readonly (OutputBackupPlanRecord & { readonly content: Uint8Array })[]
): Promise<{
  readonly records: readonly OutputBackupRecord[];
  readonly storage: OutputBackupGitStorage;
}> {
  const gitDir = join(OUTPUT_BACKUP_ROOT, runId, "git");
  const absoluteGitDir = resolveInside(rootPath, gitDir);
  const ref = `refs/skillset/backups/${runId}`;
  // Validate and initialize before creating the index root, so a refused path
  // leaves nothing behind in the system temp directory.
  await prepareRepositoryMutationPath(rootPath, absoluteGitDir);
  // An empty template keeps the user's own template settings out of the store.
  await runGit(["init", "--bare", "-q", "--template=", absoluteGitDir], { cwd: rootPath });

  const indexRoot = await mkdtemp(join(tmpdir(), "skillset-output-backup-index-"));
  const indexPath = join(indexRoot, "index");
  const finalized: OutputBackupRecord[] = [];

  try {
    for (const record of [...records].sort((left, right) => compareStrings(left.targetPath, right.targetPath))) {
      const backupPath = backupTreePath(record.targetPath);
      const object = await runGit(["--git-dir", absoluteGitDir, "hash-object", "-w", "--stdin"], {
        cwd: rootPath,
        input: record.content,
      });
      const objectId = object.stdoutText.trim();
      const gitMode = record.originalMode !== undefined && (Number.parseInt(record.originalMode, 8) & 0o111) !== 0
        ? "100755"
        : "100644";
      await runGit(["--git-dir", absoluteGitDir, "update-index", "--add", "--cacheinfo", gitMode, objectId, backupPath], {
        cwd: rootPath,
        env: { GIT_INDEX_FILE: indexPath },
      });
      const { content: _content, ...withoutContent } = record;
      finalized.push({ ...withoutContent, backupPath });
    }

    const tree = await runGit(["--git-dir", absoluteGitDir, "write-tree"], {
      cwd: rootPath,
      env: { GIT_INDEX_FILE: indexPath },
    });
    const commit = await runGit(["--git-dir", absoluteGitDir, "commit-tree", tree.stdoutText.trim(), "-m", `skillset output backup ${runId}`], {
      cwd: rootPath,
      env: gitIdentityEnv(),
    });
    const commitId = commit.stdoutText.trim();
    await runGit(["--git-dir", absoluteGitDir, "update-ref", ref, commitId], { cwd: rootPath });

    return {
      records: finalized,
      storage: {
        commit: commitId,
        gitDir,
        kind: "git",
        ref,
      },
    };
  } finally {
    await rm(indexRoot, { force: true, recursive: true });
  }
}

async function inspectOutputBackupRun(rootPath: string, runId: string): Promise<OutputBackupInspectionRun> {
  const manifestPath = join(OUTPUT_BACKUP_ROOT, runId, "manifest.json");
  let envelope: OutputBackupManifestEnvelope;
  try {
    // Keep this probe inside the per-run catch: one unreadable snapshot must
    // not hide independently inspectable siblings.
    if (!(await exists(resolveInside(rootPath, manifestPath)))) {
      return {
        detail: "incomplete snapshot: backup manifest has not been published",
        manifestPath,
        records: [],
        runId,
        state: "corrupt-or-unavailable",
      };
    }
    envelope = await readBackupManifestEnvelope(rootPath, manifestPath, runId);
  } catch (error) {
    return {
      detail: inspectionDetail(error),
      manifestPath,
      records: [],
      runId,
      state: "corrupt-or-unavailable",
    };
  }

  const parsedRecords = inspectBackupRecords(manifestPath, envelope.rawRecords);
  if (parsedRecords.length === 0) {
    return {
      detail: `backup manifest ${manifestPath} has no records`,
      manifestPath,
      records: [],
      runId,
      state: "corrupt-or-unavailable",
    };
  }
  const validRecords = parsedRecords.flatMap((entry) => entry.record === undefined ? [] : [entry.record]);
  const manifest = materializeBackupManifest(envelope, validRecords);

  try {
    await assertBackupStorage(rootPath, manifest);
  } catch (error) {
    const detail = inspectionDetail(error);
    return {
      detail,
      manifestPath,
      records: parsedRecords.map((entry) => entry.record === undefined
        ? entry.inspection
        : { ...trustedBackupRecord(entry.record), detail, state: "corrupt-or-unavailable" }),
      runId,
      state: "corrupt-or-unavailable",
    };
  }

  const records = await Promise.all(
    parsedRecords.map((entry) => entry.record === undefined
      ? entry.inspection
      : inspectOutputBackupRecord(rootPath, manifest, entry.record))
  );
  const state = aggregateBackupInspectionState(records.map((record) => record.state));
  return {
    ...(state === "restorable-now" ? {} : { detail: inspectionRunDetail(state) }),
    manifestPath,
    records: records.toSorted(compareBackupInspectionRecords),
    runId,
    state,
  };
}

async function inspectOutputBackupRecord(
  rootPath: string,
  manifest: OutputBackupManifest,
  record: OutputBackupRecord
): Promise<OutputBackupInspectionRecord> {
  const trusted = trustedBackupRecord(record);

  let backupContent: Uint8Array;
  try {
    backupContent = await readBackupContent(rootPath, manifest, record);
    assertBackupPayloadIntegrity(record, backupContent);
  } catch (error) {
    return { ...trusted, detail: inspectionDetail(error), state: "corrupt-or-unavailable" };
  }

  const target = await inspectRestoreTarget(record, resolveInside(rootPath, record.targetPath));
  if (target === undefined) return { ...trusted, state: "restorable-now" };
  return { ...trusted, detail: target, state: "blocked-by-current-target" };
}

function trustedBackupRecord(record: OutputBackupRecord): Omit<OutputBackupInspectionRecord, "detail" | "state"> {
  return {
    action: record.action,
    reason: record.reason,
    ...(record.sourcePath === undefined ? {} : { sourcePath: record.sourcePath }),
    targetPath: record.targetPath,
  };
}

function aggregateBackupInspectionState(
  states: readonly OutputBackupInspectionState[]
): OutputBackupInspectionState {
  if (states.includes("corrupt-or-unavailable")) return "corrupt-or-unavailable";
  if (states.includes("blocked-by-current-target")) return "blocked-by-current-target";
  return "restorable-now";
}

function compareBackupInspectionRecords(left: OutputBackupInspectionRecord, right: OutputBackupInspectionRecord): number {
  return compareStrings(left.targetPath ?? "\uFFFF", right.targetPath ?? "\uFFFF");
}

function inspectionRunDetail(state: OutputBackupInspectionState): string {
  if (state === "blocked-by-current-target") return "one or more backup targets no longer match their generated state";
  if (state === "corrupt-or-unavailable") return "one or more backup records are corrupt or unavailable";
  return "";
}

function inspectionDetail(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^skillset: /, "") : String(error);
}

async function readBackupManifest(
  rootPath: string,
  manifestPath: string,
  expectedRunId: string
): Promise<OutputBackupManifest> {
  const envelope = await readBackupManifestEnvelope(rootPath, manifestPath, expectedRunId);
  const records = envelope.rawRecords.map((record) => parseBackupRecord(manifestPath, record));
  assertBackupRecordSet(manifestPath, records);
  return materializeBackupManifest(envelope, records);
}

async function readBackupManifestEnvelope(
  rootPath: string,
  manifestPath: string,
  expectedRunId: string
): Promise<OutputBackupManifestEnvelope> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolveInside(rootPath, manifestPath), "utf8")) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`skillset: cannot read backup manifest ${manifestPath}: ${message}`);
  }
  if (!isRecord(parsed) || typeof parsed.runId !== "string" || !Array.isArray(parsed.records)) {
    throw new Error(`skillset: backup manifest ${manifestPath} is malformed`);
  }
  if (parsed.schemaVersion !== 2) {
    throw new Error(`skillset: backup manifest ${manifestPath} is malformed`);
  }
  const manifest = {
    generatedBy: typeof parsed.generatedBy === "string" ? parsed.generatedBy : "",
    rawRecords: parsed.records,
    runHash: typeof parsed.runHash === "string" ? parsed.runHash : "",
    runId: parsed.runId,
    schemaVersion: 2 as const,
    storage: parseBackupStorage(manifestPath, parsed.storage),
  };
  assertBackupManifestBinding(manifestPath, expectedRunId, manifest);
  return manifest;
}

function materializeBackupManifest(
  envelope: OutputBackupManifestEnvelope,
  records: readonly OutputBackupRecord[]
): OutputBackupManifest {
  return {
    generatedBy: envelope.generatedBy,
    records,
    runHash: envelope.runHash,
    runId: envelope.runId,
    schemaVersion: envelope.schemaVersion,
    storage: envelope.storage,
  };
}

interface InspectedBackupRecord {
  readonly inspection: OutputBackupInspectionRecord;
  readonly record?: OutputBackupRecord;
}

function inspectBackupRecords(manifestPath: string, rawRecords: readonly unknown[]): readonly InspectedBackupRecord[] {
  const targetPaths = new Set<string>();
  return rawRecords.map((value) => {
    try {
      const record = parseBackupRecord(manifestPath, value);
      if (targetPaths.has(record.targetPath)) {
        return {
          inspection: {
            ...trustedBackupRecord(record),
            detail: `backup manifest ${manifestPath} has duplicate target paths`,
            state: "corrupt-or-unavailable",
          },
        };
      }
      targetPaths.add(record.targetPath);
      return { inspection: { ...trustedBackupRecord(record), state: "restorable-now" }, record };
    } catch (error) {
      return { inspection: { detail: inspectionDetail(error), state: "corrupt-or-unavailable" } };
    }
  });
}

function parseBackupRecord(manifestPath: string, value: unknown): OutputBackupRecord {
  if (!isRecord(value)) throw new Error(`skillset: backup manifest ${manifestPath} has malformed records`);
  const action = value.action;
  const backupPath = value.backupPath;
  const generatedHash = value.generatedHash;
  const generatedMode = value.generatedMode;
  const originalHash = value.originalHash;
  const originalMode = value.originalMode;
  const reason = value.reason;
  const sourcePath = value.sourcePath;
  const targetPath = value.targetPath;
  if (action !== "delete" && action !== "overwrite") throw new Error(`skillset: backup manifest ${manifestPath} has invalid action`);
  if (typeof backupPath !== "string" || typeof originalHash !== "string" || typeof targetPath !== "string") {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid paths or hashes`);
  }
  if (reason !== "managed-target-edit" && reason !== "unmanaged-collision") {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid reason`);
  }
  if (generatedHash !== undefined && typeof generatedHash !== "string") {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid generatedHash`);
  }
  if (generatedMode !== undefined && (typeof generatedMode !== "string" || !/^0[0-7]{3}$/.test(generatedMode))) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid generatedMode`);
  }
  if (originalMode !== undefined && (typeof originalMode !== "string" || !/^[0-7]{4}$/.test(originalMode))) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid originalMode`);
  }
  if (sourcePath !== undefined && typeof sourcePath !== "string") {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid sourcePath`);
  }
  if (!isSafeBackupPath(targetPath) || backupPath !== backupTreePath(targetPath) || !isContentHash(originalHash)) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid backup path or originalHash`);
  }
  if (generatedHash !== undefined && !isContentHash(generatedHash)) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid generatedHash`);
  }
  if (sourcePath !== undefined && !isSafeBackupPath(sourcePath)) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid sourcePath`);
  }
  return {
    action,
    backupPath,
    ...(generatedHash === undefined ? {} : { generatedHash }),
    ...(generatedMode === undefined ? {} : { generatedMode }),
    originalHash,
    ...(originalMode === undefined ? {} : { originalMode }),
    reason,
    ...(sourcePath === undefined ? {} : { sourcePath }),
    targetPath,
  };
}

function formatDiskMode(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, "0");
}

function assertBackupManifestBinding(
  manifestPath: string,
  expectedRunId: string,
  manifest: Pick<OutputBackupManifest, "generatedBy" | "runHash" | "runId" | "storage">
): void {
  if (!manifest.generatedBy.startsWith("skillset@")) {
    throw new Error(`skillset: backup manifest ${manifestPath} has an invalid generatedBy binding`);
  }
  if (!/^[a-f0-9]{8,64}$/.test(expectedRunId) || manifest.runId !== expectedRunId) {
    throw new Error(`skillset: backup manifest ${manifestPath} is bound to a different backup id`);
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(manifest.runHash) || !manifest.runHash.startsWith(`sha256:${expectedRunId}`)) {
    throw new Error(`skillset: backup manifest ${manifestPath} has an invalid runHash binding`);
  }
  if (manifest.storage.gitDir !== join(OUTPUT_BACKUP_ROOT, expectedRunId, "git")) {
    throw new Error(`skillset: backup manifest ${manifestPath} has an invalid git directory binding`);
  }
  if (manifest.storage.ref !== `refs/skillset/backups/${expectedRunId}`) {
    throw new Error(`skillset: backup manifest ${manifestPath} has an invalid git ref binding`);
  }
}

function assertBackupRecordSet(manifestPath: string, records: readonly OutputBackupRecord[]): void {
  if (records.length === 0) {
    throw new Error(`skillset: backup manifest ${manifestPath} has no records`);
  }
  const targetPaths = new Set<string>();
  for (const record of records) {
    if (targetPaths.has(record.targetPath)) {
      throw new Error(`skillset: backup manifest ${manifestPath} has duplicate target paths`);
    }
    targetPaths.add(record.targetPath);
  }
}

function isSafeBackupPath(value: string): boolean {
  return value.length > 0 &&
    !/^[a-z]:/iu.test(value) &&
    !value.includes("\\") &&
    !posix.isAbsolute(value) &&
    posix.normalize(value) === value &&
    !value.split("/").includes("..");
}

function canonicalBackupRecordPath(value: string): string {
  const canonical = value.replaceAll("\\", "/");
  if (!isSafeBackupPath(canonical)) {
    throw new Error(`skillset: refusing unsafe backup record path ${JSON.stringify(value)}`);
  }
  return canonical;
}

function backupTreePath(targetPath: string): string {
  return `files/${targetPath}`;
}

function isContentHash(value: string): boolean {
  return /^sha256:[a-f0-9]{64}$/.test(value);
}

function parseBackupStorage(manifestPath: string, value: unknown): OutputBackupGitStorage {
  if (!isRecord(value)) throw new Error(`skillset: backup manifest ${manifestPath} has malformed storage`);
  const commit = value.commit;
  const gitDir = value.gitDir;
  const kind = value.kind;
  const ref = value.ref;
  if (kind !== "git" || typeof commit !== "string" || typeof gitDir !== "string" || typeof ref !== "string") {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid git storage`);
  }
  if (!/^[a-f0-9]{40,64}$/.test(commit)) {
    throw new Error(`skillset: backup manifest ${manifestPath} has invalid git commit`);
  }
  return {
    commit,
    gitDir,
    kind,
    ref,
  };
}

async function readBackupContent(
  rootPath: string,
  manifest: OutputBackupManifest,
  record: OutputBackupRecord
): Promise<Uint8Array> {
  const gitDir = resolveInside(rootPath, manifest.storage.gitDir);
  if (!(await exists(gitDir))) {
    throw new Error(`skillset: backup git store is missing for ${record.targetPath}: ${manifest.storage.gitDir}`);
  }
  try {
    const object = await runGit(["--git-dir", gitDir, "show", `${manifest.storage.commit}:${record.backupPath}`], { cwd: rootPath });
    return object.stdout;
  } catch {
    throw new Error(`skillset: backup payload is unavailable for ${record.targetPath}`);
  }
}

async function assertBackupStorage(rootPath: string, manifest: OutputBackupManifest): Promise<void> {
  const gitDir = resolveInside(rootPath, manifest.storage.gitDir);
  if (!(await exists(gitDir))) {
    throw new Error(`skillset: backup git store is missing: ${manifest.storage.gitDir}`);
  }
  await assertBackupStoreIsSelfContained(rootPath, gitDir, manifest.storage.gitDir);
  let ref: string;
  try {
    ref = (await runGit(["--git-dir", gitDir, "rev-parse", "--verify", manifest.storage.ref], { cwd: rootPath })).stdoutText.trim();
  } catch {
    throw new Error(`skillset: backup git ref is unavailable: ${manifest.storage.ref}`);
  }
  if (ref !== manifest.storage.commit) {
    throw new Error(`skillset: backup git ref does not match manifest commit: ${manifest.storage.ref}`);
  }
}

/** Settings `git init --bare` writes on its own or for a user's `init.*` defaults, in lower case. */
const BACKUP_STORE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "core.bare",
  "core.filemode",
  "core.ignorecase",
  "core.logallrefupdates",
  "core.precomposeunicode",
  "core.repositoryformatversion",
  "core.sharedrepository",
  "core.symlinks",
  "extensions.objectformat",
  "extensions.refstorage",
  "extensions.submodulepathconfig",
  "receive.denynonfastforwards",
]);

/** Ref formats kept inside the store; Git also accepts one that names another directory. */
const BACKUP_STORE_REF_FORMATS: ReadonlySet<string> = new Set(["files", "reftable"]);

/** Files that make Git read configuration or objects from another directory. */
const BACKUP_STORE_REDIRECTS = ["commondir", "objects/info/alternates", "objects/info/http-alternates"] as const;

/**
 * A snapshot store holds everything a restore needs. Settings or files that
 * Skillset does not write could make Git read from somewhere else, so such a
 * store is refused before any Git command opens it.
 */
async function assertBackupStoreIsSelfContained(rootPath: string, gitDir: string, displayPath: string): Promise<void> {
  for (const file of BACKUP_STORE_REDIRECTS) {
    if (await exists(join(gitDir, file))) {
      throw new Error(`skillset: backup git store ${displayPath} has a file Skillset did not write: ${file}`);
    }
  }
  let settings: readonly { readonly key: string; readonly value: string }[];
  try {
    const listed = await runGit(
      ["config", "--file", join(gitDir, "config"), "--no-includes", "--list", "-z"],
      { cwd: rootPath }
    );
    // Each entry is the key, a line feed and the value, or the key alone.
    settings = listed.stdoutText.split("\0").filter((entry) => entry.length > 0).map((entry) => {
      const [key = "", ...value] = entry.split("\n");
      return { key, value: value.join("\n") };
    });
  } catch {
    throw new Error(`skillset: backup git store ${displayPath} has no readable config`);
  }
  const unexpected = settings.find(({ key, value }) => {
    const name = key.toLowerCase();
    return !BACKUP_STORE_CONFIG_KEYS.has(name) ||
      (name === "extensions.refstorage" && !BACKUP_STORE_REF_FORMATS.has(value));
  });
  if (unexpected !== undefined) {
    throw new Error(`skillset: backup git store ${displayPath} has a setting Skillset did not write: ${unexpected.key}`);
  }
}

function assertBackupPayloadIntegrity(
  record: OutputBackupRecord,
  backupContent: Uint8Array
): void {
  const backupHash = contentHash(backupContent);
  if (backupHash !== record.originalHash) {
    throw new Error(`skillset: backup payload hash changed for ${record.targetPath}`);
  }
}

async function assertRestoreTargetIsSafe(record: OutputBackupRecord, targetPath: string): Promise<void> {
  const blocked = await inspectRestoreTarget(record, targetPath);
  if (blocked !== undefined) throw new Error(`skillset: ${blocked}`);
}

async function inspectRestoreTarget(record: OutputBackupRecord, targetPath: string): Promise<string | undefined> {
  const targetExists = await exists(targetPath);
  if (record.generatedHash === undefined) {
    if (targetExists) {
      return `refusing ambiguous restore for ${record.targetPath}; target exists after a delete backup`;
    }
    return undefined;
  }
  if (!targetExists) return undefined;
  let current: Uint8Array;
  try {
    current = await readFile(targetPath);
  } catch {
    return `refusing ambiguous restore for ${record.targetPath}; current target cannot be read`;
  }
  const currentHash = contentHash(current);
  if (currentHash !== record.generatedHash) {
    return `refusing ambiguous restore for ${record.targetPath}; target changed since backup ${record.generatedHash}`;
  }
  if (record.generatedMode !== undefined && supportsGeneratedFileModes()) {
    let currentMode: string;
    try {
      currentMode = formatDiskMode((await stat(targetPath)).mode);
    } catch {
      return `refusing ambiguous restore for ${record.targetPath}; current target mode cannot be read`;
    }
    if (currentMode !== record.generatedMode) {
      return `refusing ambiguous restore for ${record.targetPath}; target mode changed since backup ${record.generatedMode}`;
    }
  }
  return undefined;
}

function joinOutputRoot(outputRoot: string, file: string): string {
  if (outputRoot === "." || outputRoot === "") return file;
  return `${outputRoot}/${file}`;
}

interface GitResult {
  readonly stdout: Uint8Array;
  readonly stdoutText: string;
}

async function runGit(
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: Record<string, string>;
    readonly input?: Uint8Array;
  }
): Promise<GitResult> {
  const proc = Bun.spawn({
    cmd: ["git", ...args],
    cwd: options.cwd,
    env: { ...gitSafeEnv(), ...options.env },
    stderr: "pipe",
    stdin: options.input === undefined ? "ignore" : new Response(options.input),
    stdout: "pipe",
  });
  const [stdoutBuffer, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const stdout = new Uint8Array(stdoutBuffer);
  if (exitCode !== 0) {
    const command = ["git", ...args].join(" ");
    throw new Error(`skillset: git backup command failed (${command}): ${stderr.trim()}`);
  }
  return {
    stdout,
    stdoutText: new TextDecoder().decode(stdout),
  };
}

function gitIdentityEnv(): Record<string, string> {
  return {
    GIT_AUTHOR_EMAIL: "skillset@example.invalid",
    GIT_AUTHOR_NAME: "Skillset",
    GIT_COMMITTER_EMAIL: "skillset@example.invalid",
    GIT_COMMITTER_NAME: "Skillset",
  };
}

function contentHash(content: Uint8Array): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
