/* eslint-disable func-style, no-use-before-define -- Hoisted helpers keep the transaction phases readable from plan through rollback. */
/* eslint-disable no-await-in-loop -- Workspace mutations and rollback must run in a strict, observable sequence. */

import type { Stats } from "node:fs";
import {
  chmod,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import {
  appendOwnedJsonlRecords,
  rollbackOwnedJsonlRecords,
} from "./change-ledger-write";
import { renameDirectoryNoReplace } from "./directory-rename-no-replace";
import { supportsGeneratedFileModes } from "./generated-file-mode";
import { claimJournalRecovery } from "./workspace-transaction-claim";
import {
  clearCopyRecord,
  recordCopyIntent,
  recordCopyTarget,
} from "./workspace-transaction-copy-record";
import { trackInterruptibleWork } from "./workspace-transaction-interrupt";
import {
  assessInterruptedJournal,
  listCaseStagingDirectories,
} from "./workspace-transaction-recovery";
import {
  describeUnresolvedJournal,
  escapeTerminalText,
  entriesHaveSameContent,
  isBlockingJournal,
  removeAbandonedJournal,
  removeJournalDirectory,
} from "./workspace-transaction-leftover";
import {
  createJournalOwner,
  inspectWorkspaceTransactionJournals,
  isAbandonedUnverifiedJournal,
  JOURNAL_APPENDS_DIRECTORY,
  JOURNAL_MANIFEST_FILE,
  JOURNAL_SETTLED_FILE,
  JOURNAL_STAGED_FILE,
  journalEntryName,
  journalMarkerExists,
  lstatOptional,
  publishJournalAppend,
  publishJournalManifest,
  publishJournalMarker,
  recordReturnedPreimage,
  releaseJournalOwner,
  sha256Hex,
  WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX,
  WORKSPACE_TRANSACTION_JOURNAL_PREFIX,
  type WorkspaceTransactionJournalFinding,
  type WorkspaceTransactionJournalManifest,
  type WorkspaceTransactionJournalOwner,
} from "./workspace-transaction-journal";
import { compareStrings, isAncestorPath, isPathInside, logicalDiagnosticPath, toLogicalDiagnosticPath } from "./path";
import {
  prepareRepositoryMutationPath,
  RepositoryMutationError,
  resolveWorkspaceMutationRoot,
  wrapInspectError,
  type RepositoryMutationTestHooks,
} from "./repository-mutation";
import { hashSkillDirectory } from "./source-tree-identity";
import type { GeneratedFileMode } from "./types";

/** A file written as part of a bounded workspace transaction. */
export interface WorkspaceTransactionWrite {
  readonly content: string | Uint8Array;
  /** An approved settings cleanup paired with a separately composed current file. */
  readonly settingsCaseRole?: "current" | "retired";
  /** The caller approved this target only while it was absent. */
  readonly expectedAbsent?: boolean;
  /** Existing bytes approved by the caller; checked against the staged preimage. */
  readonly expectedContent?: string;
  readonly mode?: GeneratedFileMode;
  readonly path: string;
}

/**
 * Records appended to an append-only JSONL stream. The records are built from
 * the stream's bytes read when the append applies, never from a planning-time
 * snapshot, and rollback removes only the lines this transaction appended.
 */
export interface WorkspaceTransactionAppend {
  readonly path: string;
  readonly records: (current: string) => readonly object[];
  /**
   * Write the records to one new file inside the directory `path` instead of
   * appending to `path` (pending ledger event files, ADR-0045). `current`
   * supplies what `records` reads in place of the target's bytes, and
   * `fileName` names the new file from the records it will hold.
   */
  readonly newFile?: WorkspaceTransactionNewFileAppend;
}

/** How a new-file append reads its context and names its file. */
export interface WorkspaceTransactionNewFileAppend {
  /** Recheck a caller-owned lease immediately before creating the event file. */
  readonly assertOwned?: () => Promise<void>;
  readonly current: () => Promise<string>;
  readonly fileName: (records: readonly object[]) => string;
}

/** A filesystem entry moved as part of a bounded workspace transaction. */
export interface WorkspaceTransactionMove {
  readonly from: string;
  readonly to: string;
}

/** A filesystem entry copied as part of a bounded workspace transaction. */
export interface WorkspaceTransactionCopy {
  readonly from: string;
  readonly to: string;
}

/** A source tree identity that must match after its transaction snapshot. */
export interface WorkspaceTransactionExpectedSourceTree {
  readonly identity: string;
  readonly path: string;
}

/**
 * A declarative workspace mutation plan. Paths may be workspace-relative or
 * absolute, but every path must resolve inside `workspaceRoot`.
 */
export interface WorkspaceTransactionPlan {
  /** Authored files this operation reads but never owns or writes. */
  readonly readOnlyInputs?: readonly { readonly path: string; readonly content?: string }[];
  /** Direct files with this suffix must remain absent; unrelated scaffold entries are permitted. */
  readonly absentDirectoryFiles?: readonly { readonly directory: string; readonly suffix: string }[];
  readonly appends?: readonly WorkspaceTransactionAppend[];
  readonly copies?: readonly WorkspaceTransactionCopy[];
  readonly deletes?: readonly string[];
  readonly expectedSourceTrees?: readonly WorkspaceTransactionExpectedSourceTree[];
  readonly moves?: readonly WorkspaceTransactionMove[];
  readonly removeEmptyParents?: boolean;
  readonly writes?: readonly WorkspaceTransactionWrite[];
}

/** A deterministic, content-free description of one planned operation. */
export type WorkspaceTransactionOperation =
  | { readonly kind: "append"; readonly path: string }
  | { readonly from: string; readonly kind: "copy"; readonly to: string }
  | { readonly kind: "delete"; readonly path: string }
  | { readonly from: string; readonly kind: "move"; readonly to: string }
  | { readonly kind: "write"; readonly path: string };

/** The completed plan, normalized and ordered independently of input order. */
export interface WorkspaceTransactionReport {
  /**
   * Workspace-relative files the appends wrote, sorted. A new-file append
   * plans its directory and names the file only at apply time, so this is the
   * one place its path is reported.
   */
  readonly appendedPaths: readonly string[];
  readonly operations: readonly WorkspaceTransactionOperation[];
  /**
   * Planned delete paths that still had an entry on disk at commit time. The
   * entry was recreated after preimage staging, so the unmanaged content wins
   * and the path was not deleted.
   */
  readonly supersededDeletePaths: readonly string[];
  readonly workspaceRoot: string;
}

/** A rollback action exposed only to deterministic test hooks. */
export interface WorkspaceTransactionRollbackAction {
  readonly kind:
    | "remove-appended-records"
    | "remove-created-directory"
    | "restore-copy"
    | "restore-move"
    | "restore-preimage"
    | "restore-write";
  readonly path: string;
}

/**
 * Test-only hooks. They are instance-local so production code never depends on
 * process-global fault state.
 */
export interface WorkspaceTransactionTestHooks {
  readonly beforeInitialInspection?: () => Promise<void> | void;
  readonly beforeApply?: (
    operation: WorkspaceTransactionOperation,
    index: number
  ) => Promise<void> | void;
  readonly beforeDirectoryReplacementValidation?: (
    path: string
  ) => Promise<void> | void;
  /** Fires immediately before an atomic directory install is attempted. */
  readonly beforeDirectoryInstall?: (path: string) => Promise<void> | void;
  readonly beforeWriteInstall?: (path: string) => Promise<void> | void;
  /** Fires before each existing entry moves into the journal. */
  readonly beforePreimageStage?: (path: string, index: number) => Promise<void> | void;
  /** Fires after the commit point, before the journal is removed. */
  readonly beforeJournalRemoval?: () => Promise<void> | void;
  /**
   * Simulates a `link` failure for one file install. A returned error is
   * treated exactly as if the real `link` call had thrown it.
   */
  readonly failHardLink?: (path: string) => Error | undefined;
  /**
   * Simulates a write failure after the exclusive-create fallback has taken
   * the destination. A returned error is treated exactly as if the content
   * write had thrown it.
   */
  readonly failExclusiveCreateWrite?: (path: string) => Error | undefined;
  readonly beforeRollback?: (
    action: WorkspaceTransactionRollbackAction,
    index: number
  ) => Promise<void> | void;
  /** Forwards parent-creation seams into repository mutation. */
  readonly repositoryMutation?: RepositoryMutationTestHooks;
}

export interface WorkspaceTransactionOptions {
  /**
   * Stops the transaction before its next operation and rolls it back. Once
   * every operation has applied the signal is no longer consulted.
   */
  readonly signal?: AbortSignal;
  /**
   * Test-only deterministic fault injection.
   *
   * @internal
   */
  readonly testHooks?: WorkspaceTransactionTestHooks;
}

export class WorkspaceTransactionRollbackError extends Error {
  public readonly originalError: unknown;
  public readonly rollbackFailures: readonly string[];

  public constructor(
    originalError: unknown,
    rollbackFailures: readonly string[]
  ) {
    const message =
      originalError instanceof Error
        ? originalError.message
        : String(originalError);
    super(
      `skillset: workspace transaction failed and rollback failed for ${rollbackFailures.join(", ")}: ${message}`,
      {
        cause: originalError,
      }
    );
    this.name = "WorkspaceTransactionRollbackError";
    this.originalError = originalError;
    this.rollbackFailures = rollbackFailures;
  }
}

/** Another process is writing this workspace right now. */
export class WorkspaceTransactionBusyError extends Error {
  public readonly journal: string;

  public constructor(journal: string, owner: WorkspaceTransactionJournalOwner | undefined) {
    super(
      `skillset: another skillset operation is writing this workspace${
        owner === undefined ? "" : ` (process ${owner.pid}, started ${owner.startedAt})`
      }; wait for it to finish, then run the command again (journal ${journal})${
        owner === undefined
          ? ""
          : `\n  if process ${owner.pid} is not a skillset command, that operation ended early and its process id was given to another program: run the command again once process ${owner.pid} has ended, or move the files under ${journal}/preimages back to the paths recorded in ${journal}/journal.json and delete ${journal}`
      }`
    );
    this.name = "WorkspaceTransactionBusyError";
    this.journal = journal;
  }
}

/**
 * A directory left by an unfinished operation holds workspace files and
 * cannot be rolled back automatically. Nothing is written until the user has
 * dealt with it; the message names each directory, what it holds and what to
 * do.
 */
export class WorkspaceTransactionBlockedError extends Error {
  public readonly journals: readonly string[];

  public constructor(findings: readonly WorkspaceTransactionJournalFinding[]) {
    super(findings.map((finding) => describeUnresolvedJournal(finding).trimEnd()).join("\n"));
    this.name = "WorkspaceTransactionBlockedError";
    this.journals = findings.map((finding) => finding.journal);
  }
}

/**
 * An interrupted operation was rolled back at the start of this transaction.
 * The workspace is back in its earlier state, which is not the state the
 * caller planned from, so the caller's operation did not run.
 */
export class WorkspaceTransactionRecoveredError extends Error {
  public readonly journals: readonly string[];

  public constructor(journals: readonly string[]) {
    super(
      `skillset: rolled back an interrupted skillset operation (${journals.join(", ")}); the workspace is back in its earlier state, run the command again`
    );
    this.name = "WorkspaceTransactionRecoveredError";
    this.journals = journals;
  }
}

/** An interrupted operation could not be rolled back in full; its journal is kept. */
export class WorkspaceTransactionRecoveryError extends Error {
  public readonly failures: readonly string[];
  public readonly journal: string;

  public constructor(journal: string, failures: readonly string[]) {
    super(
      `skillset: could not finish rolling back an interrupted skillset operation; ${escapeTerminalText(journal)} still holds what was not restored:\n${failures
        .map((failure) => `  ${escapeTerminalText(failure)}`)
        .join("\n")}\nmove the entry that occupies each listed path aside, then run the command again`
    );
    this.name = "WorkspaceTransactionRecoveryError";
    this.failures = failures;
    this.journal = journal;
  }
}

/** What `recoverWorkspaceTransactions` found and did. */
export interface WorkspaceTransactionRecoveryReport {
  /** Journals of interrupted operations that were rolled back. */
  readonly rolledBack: readonly string[];
  /**
   * Journals that only needed removing: those of finished operations, and
   * those without a usable record that held no workspace entries.
   */
  readonly settled: readonly string[];
  /**
   * Journals left untouched because they cannot be verified on this host.
   * One that still holds entries stops the next transaction.
   */
  readonly unresolved: readonly WorkspaceTransactionJournalFinding[];
  readonly workspaceRoot: string;
}

interface NormalizedPath {
  readonly absolute: string;
  readonly relative: string;
}

interface NormalizedMove {
  readonly from: NormalizedPath;
  readonly operation: Extract<
    WorkspaceTransactionOperation,
    { readonly kind: "move" }
  >;
  readonly to: NormalizedPath;
}

interface NormalizedCopy {
  readonly from: NormalizedPath;
  readonly operation: Extract<
    WorkspaceTransactionOperation,
    { readonly kind: "copy" }
  >;
  readonly to: NormalizedPath;
}

interface NormalizedWrite {
  readonly content: string | Uint8Array;
  readonly settingsCaseRole?: "current" | "retired";
  readonly expectedAbsent?: boolean;
  /** Existing bytes approved by the caller; checked against the staged preimage. */
  readonly expectedContent?: string;
  readonly mode?: GeneratedFileMode;
  readonly operation: Extract<
    WorkspaceTransactionOperation,
    { readonly kind: "write" }
  >;
  readonly path: NormalizedPath;
}

interface NormalizedAppend {
  readonly operation: Extract<
    WorkspaceTransactionOperation,
    { readonly kind: "append" }
  >;
  readonly newFile?: WorkspaceTransactionNewFileAppend;
  readonly path: NormalizedPath;
  readonly records: WorkspaceTransactionAppend["records"];
}

interface NormalizedDelete {
  readonly operation: Extract<
    WorkspaceTransactionOperation,
    { readonly kind: "delete" }
  >;
  readonly path: NormalizedPath;
}

interface NormalizedExpectedSourceTree {
  readonly identity: string;
  readonly path: NormalizedPath;
}

interface PreparedPlan {
  readonly appends: readonly NormalizedAppend[];
  readonly copies: readonly NormalizedCopy[];
  readonly deletes: readonly NormalizedDelete[];
  readonly expectedSourceTrees: readonly NormalizedExpectedSourceTree[];
  readonly moves: readonly NormalizedMove[];
  readonly operations: readonly WorkspaceTransactionOperation[];
  readonly removeEmptyParents: boolean;
  readonly writes: readonly NormalizedWrite[];
}

interface Preimage {
  readonly journalPath: string;
  readonly path: NormalizedPath;
}

interface AppliedMove {
  readonly caseStagingDirectory?: string;
  currentPath: string;
  readonly move: NormalizedMove;
  readonly preimage: Preimage;
}

interface AppliedCopy {
  /** The installed copy no longer matches its source, so rollback leaves it. */
  readonly changed?: boolean;
  currentPath: string;
  readonly copy: NormalizedCopy;
  readonly stagingPath: string;
}

interface AppliedWrite {
  currentPath: string;
  installedIdentity?: Stats;
  readonly stagingPath: string;
  readonly write: NormalizedWrite;
}

interface AppliedAppend {
  readonly lines: readonly string[];
  readonly path: NormalizedPath;
}

interface CreatedDirectory {
  readonly path: string;
  readonly identity: Stats;
}

interface TransactionState {
  /** Throws when the transaction was asked to stop; a no-op during recovery. */
  readonly checkInterrupt: () => void;
  readonly appliedAppends: AppliedAppend[];
  readonly appliedCopies: AppliedCopy[];
  readonly appliedMoves: AppliedMove[];
  readonly appliedWrites: AppliedWrite[];
  readonly caseStagingDirectories: string[];
  readonly createdDirectories: CreatedDirectory[];
  readonly journalPath: string;
  readonly latePreimages: Preimage[];
  readonly preimages: Map<string, Preimage>;
  readonly supersededPreimagePaths: Set<string>;
  readonly workspaceRoot: string;
}

const transactionError = (message: string): Error =>
  new Error(`skillset: workspace transaction ${message}`);

/**
 * Applies a filesystem plan beneath one existing workspace root.
 *
 * Preimages are moved into a private sibling journal before the first final
 * path is installed. That lets the transaction restore an exact prior entry
 * after a late write, move, delete, or injected failure without following
 * symlinks or touching paths outside the workspace.
 */
export function applyWorkspaceTransaction(
  workspaceRoot: string,
  plan: WorkspaceTransactionPlan,
  options: WorkspaceTransactionOptions = {}
): Promise<WorkspaceTransactionReport> {
  return trackInterruptibleWork(options.signal, (checkInterrupt) =>
    runWorkspaceTransaction(workspaceRoot, plan, options, checkInterrupt)
  );
}

async function runWorkspaceTransaction(
  workspaceRoot: string,
  plan: WorkspaceTransactionPlan,
  options: WorkspaceTransactionOptions,
  checkInterrupt: () => void
): Promise<WorkspaceTransactionReport> {
  const resolvedWorkspaceRoot = await resolveWorkspaceRoot(workspaceRoot);
  await settleEarlierTransactions(resolvedWorkspaceRoot);
  const prepared = preparePlan(resolvedWorkspaceRoot, plan);
  await options.testHooks?.beforeInitialInspection?.();
  const initialEntries = await inspectInitialEntries(
    resolvedWorkspaceRoot,
    prepared,
    options.testHooks
  );
  const readOnlyInputs = (plan.readOnlyInputs ?? []).map((input) => ({
    ...input, path: normalizePath(resolvedWorkspaceRoot, input.path),
  }));
  for (const input of readOnlyInputs) {
    if (prepared.operations.some((operation) => {
      const mutations = "path" in operation ? [operation.path] :
        operation.kind === "copy" ? [operation.to] : [operation.from, operation.to];
      return mutations.some((path) => {
        const absolute = nodePath.resolve(resolvedWorkspaceRoot, path);
        return isPathInside(absolute, input.path.absolute) || isPathInside(input.path.absolute, absolute);
      });
    })) throw transactionError(`read-only input overlaps mutation: ${input.path.relative}`);
  }
  await assertReadOnlyInputs(resolvedWorkspaceRoot, readOnlyInputs);
  await assertDirectoryFileAbsence(resolvedWorkspaceRoot, plan.absentDirectoryFiles ?? []);
  assertExpectedAbsentWriteTargets(prepared, initialEntries);
  await assertDistinctSettingsWrites(prepared.writes);
  assertCopyTargetCollisions(prepared, initialEntries);
  await assertMoveTargetCollisions(prepared, initialEntries);

  checkInterrupt();
  const owner = createJournalOwner();
  const state: TransactionState = {
    appliedAppends: [],
    appliedCopies: [],
    appliedMoves: [],
    appliedWrites: [],
    caseStagingDirectories: [],
    checkInterrupt,
    createdDirectories: [],
    journalPath: await mkdtemp(
      nodePath.join(resolvedWorkspaceRoot, WORKSPACE_TRANSACTION_JOURNAL_PREFIX)
    ).catch((error: unknown) => {
      releaseJournalOwner(owner);
      throw error;
    }),
    latePreimages: [],
    preimages: new Map(),
    supersededPreimagePaths: new Set(),
    workspaceRoot: resolvedWorkspaceRoot,
  };
  let committed = false;

  try {
    const preimagePaths = planPreimagePaths(prepared, initialEntries);
    // The path mapping is on disk before the first entry leaves its place.
    await publishJournalManifest(
      resolvedWorkspaceRoot,
      state.journalPath,
      await describeJournal(resolvedWorkspaceRoot, prepared, preimagePaths, owner)
    );
    await mkdir(nodePath.join(state.journalPath, "late-preimages"));
    await mkdir(nodePath.join(state.journalPath, "preimages"));
    await mkdir(nodePath.join(state.journalPath, "copies"));
    await mkdir(nodePath.join(state.journalPath, "writes"));
    await mkdir(nodePath.join(state.journalPath, JOURNAL_APPENDS_DIRECTORY));
    await stageCopies(state, prepared.copies);
    await stagePreimages(state, preimagePaths, options.testHooks);
    await assertExpectedSourceTrees(state, prepared);
    await publishJournalMarker(state.journalPath, JOURNAL_STAGED_FILE);
    await applyCopies(
      state,
      prepared.copies,
      options.testHooks,
      prepared.operations
    );
    await applyMoves(
      state,
      prepared.moves,
      options.testHooks,
      prepared.operations
    );
    await applyWrites(state, prepared, options.testHooks);
    await applyAppends(state, prepared, options.testHooks);
    const supersededDeletePaths = await applyDeletes(
      resolvedWorkspaceRoot,
      prepared,
      options.testHooks
    );
    if (prepared.removeEmptyParents) {
      await removeEmptyOperationAncestors(state, prepared);
    }
    await assertReadOnlyInputs(resolvedWorkspaceRoot, readOnlyInputs);
    await assertDirectoryFileAbsence(resolvedWorkspaceRoot, plan.absentDirectoryFiles ?? []);
    checkInterrupt();
    // The commit point: from here a later run finishes the cleanup and never
    // rolls back.
    await publishJournalMarker(state.journalPath, JOURNAL_SETTLED_FILE);
    committed = true;
    await options.testHooks?.beforeJournalRemoval?.();
    try {
      await cleanupCommittedTransaction(state);
    } catch {
      // The write is complete and the entries it replaced may already be
      // gone, so there is nothing to roll back to. The journal is marked as
      // finished and the next write removes what is left of it.
    }
    return {
      appendedPaths: [...new Set(state.appliedAppends.map((append) => append.path.relative))].toSorted(compareStrings),
      operations: prepared.operations,
      supersededDeletePaths,
      workspaceRoot: resolvedWorkspaceRoot,
    };
  } catch (error) {
    if (committed) throw error;
    // Publishing the commit point can fail after the marker appeared. Take it
    // back first, so an interruption during this rollback is rolled back too.
    await rm(nodePath.join(state.journalPath, JOURNAL_SETTLED_FILE), { force: true });
    const rollbackFailures = await rollbackTransaction(
      state,
      options.testHooks
    );
    if (rollbackFailures.length > 0) {
      throw new WorkspaceTransactionRollbackError(error, rollbackFailures);
    }
    throw error;
  } finally {
    releaseJournalOwner(owner);
  }
}

/**
 * Lists the transaction journals left at a workspace root without changing
 * anything. Read-only commands report these; they never recover.
 */
export async function inspectWorkspaceTransactions(
  workspaceRoot: string
): Promise<readonly WorkspaceTransactionJournalFinding[]> {
  return inspectWorkspaceTransactionJournals(await resolveWorkspaceRoot(workspaceRoot));
}

/**
 * Puts a workspace back after an operation that never finished.
 *
 * A journal whose owning process is gone, on this host, is rolled back with
 * the transaction's own rollback: entries the operation installed leave, and
 * every entry it had set aside returns to its path. A journal of a finished
 * operation is removed. A running owner refuses with
 * `WorkspaceTransactionBusyError`. A journal without a manifest this user
 * sealed, or from another host, is never acted on: it is returned in
 * `unresolved` and left alone, except that one which holds no workspace
 * entries and whose owner is not running here is removed.
 */
export function recoverWorkspaceTransactions(
  workspaceRoot: string
): Promise<WorkspaceTransactionRecoveryReport> {
  return trackInterruptibleWork(undefined, async () =>
    recoverResolvedWorkspace(await resolveWorkspaceRoot(workspaceRoot))
  );
}

async function recoverResolvedWorkspace(
  workspaceRoot: string
): Promise<WorkspaceTransactionRecoveryReport> {
  const findings = await inspectWorkspaceTransactionJournals(workspaceRoot);
  const rolledBack: string[] = [];
  const settled: string[] = [];
  const unresolved: WorkspaceTransactionJournalFinding[] = [];
  if (findings.length === 0) return { rolledBack, settled, unresolved, workspaceRoot };
  const active = findings.find((finding) => finding.state === "active");
  if (active !== undefined) {
    throw new WorkspaceTransactionBusyError(active.journal, active.owner);
  }
  for (const finding of findings) {
    const journalPath = nodePath.join(workspaceRoot, finding.journal);
    if (finding.manifest === undefined || (finding.state !== "settled" && finding.state !== "interrupted")) {
      if (isAbandonedUnverifiedJournal(finding)) {
        if (!(await removeAbandonedJournal(journalPath))) {
          // Entries arrived while it was being removed: a write is starting.
          throw new WorkspaceTransactionBusyError(finding.journal, undefined);
        }
        settled.push(finding.journal);
      } else {
        unresolved.push(finding);
      }
      continue;
    }
    const claim = await claimJournalRecovery(journalPath);
    if (claim.kind === "held") throw new WorkspaceTransactionBusyError(finding.journal, undefined);
    // Another run finished this recovery since the journal was inspected.
    // It may have put entries back after this run read the workspace, so the
    // caller starts over just as if this run had done it.
    if (claim.kind === "gone") {
      if (finding.state === "interrupted") rolledBack.push(finding.journal);
      continue;
    }
    try {
      const interrupted = finding.state === "interrupted";
      if ((await lstatOptional(nodePath.join(journalPath, JOURNAL_MANIFEST_FILE))) === undefined) {
        if (interrupted) rolledBack.push(finding.journal);
        continue;
      }
      if (finding.state === "settled" || (await journalMarkerExists(journalPath, JOURNAL_SETTLED_FILE))) {
        await removeSettledJournal(workspaceRoot, journalPath, finding.manifest);
        (interrupted ? rolledBack : settled).push(finding.journal);
        continue;
      }
      const state = await rebuildInterruptedState(workspaceRoot, journalPath, finding.manifest);
      const failures = await rollbackTransaction(state, undefined);
      if (failures.length > 0) {
        throw new WorkspaceTransactionRecoveryError(finding.journal, failures);
      }
      rolledBack.push(finding.journal);
    } finally {
      await claim.release();
    }
  }
  return { rolledBack, settled, unresolved, workspaceRoot };
}

async function removeSettledJournal(
  workspaceRoot: string,
  journalPath: string,
  manifest: WorkspaceTransactionJournalManifest
): Promise<void> {
  for (const move of manifest.moves) {
    if (!move.caseOnly) continue;
    const parent = nodePath.dirname(normalizePath(workspaceRoot, move.to).absolute);
    for (const directory of await listCaseStagingDirectories(parent)) {
      // Only an empty staging directory is removed; anything in it stays.
      await rmdir(directory).catch(() => undefined);
    }
  }
  await removeJournalDirectory(journalPath);
}

/** Rebuilds the in-memory state the rollback needs from the manifest and the disk. */
async function rebuildInterruptedState(
  workspaceRoot: string,
  journalPath: string,
  manifest: WorkspaceTransactionJournalManifest
): Promise<TransactionState> {
  const assessment = await assessInterruptedJournal(workspaceRoot, journalPath, manifest);
  const preimages = new Map<string, Preimage>();
  for (const index of assessment.heldPreimages) {
    const record = manifest.preimages[index];
    if (record === undefined) continue;
    const path = normalizePath(workspaceRoot, record.path);
    preimages.set(path.relative, {
      journalPath: nodePath.join(journalPath, "preimages", record.name),
      path,
    });
  }
  const appliedWrites: AppliedWrite[] = [];
  for (const index of assessment.appliedWrites) {
    const record = manifest.writes[index];
    if (record === undefined) continue;
    const path = normalizePath(workspaceRoot, record.path);
    appliedWrites.push({
      currentPath: path.absolute,
      stagingPath: nodePath.join(journalPath, "writes", record.name),
      // The assessment matched the installed bytes to the manifest, so the
      // rollback takes the file back without a second ownership probe.
      write: { content: "", operation: { kind: "write", path: path.relative }, path },
    });
  }
  const latePreimages: Preimage[] = [];
  for (const index of assessment.latePreimages) {
    const record = manifest.writes[index];
    if (record === undefined) continue;
    latePreimages.push({
      journalPath: nodePath.join(journalPath, "late-preimages", record.name),
      path: normalizePath(workspaceRoot, record.path),
    });
  }
  const appliedMoves: AppliedMove[] = [];
  for (const applied of assessment.appliedMoves) {
    const record = manifest.moves[applied.index];
    if (record === undefined) continue;
    const from = normalizePath(workspaceRoot, record.from);
    const to = normalizePath(workspaceRoot, record.to);
    const preimage = preimages.get(from.relative);
    if (preimage === undefined) continue;
    appliedMoves.push({
      currentPath: applied.currentPath,
      move: { from, operation: { from: from.relative, kind: "move", to: to.relative }, to },
      preimage,
    });
  }
  const appliedCopies: AppliedCopy[] = [];
  for (const index of [...assessment.appliedCopies, ...assessment.changedCopies]) {
    const record = manifest.copies[index];
    if (record === undefined) continue;
    const from = normalizePath(workspaceRoot, record.from);
    const to = normalizePath(workspaceRoot, record.to);
    appliedCopies.push({
      ...(assessment.changedCopies.includes(index) ? { changed: true } : {}),
      copy: { from, operation: { from: from.relative, kind: "copy", to: to.relative }, to },
      currentPath: to.absolute,
      stagingPath: nodePath.join(journalPath, "copies", record.name),
    });
  }
  return {
    appliedAppends: assessment.appliedAppends.map((append) => ({
      lines: append.lines,
      path: normalizePath(workspaceRoot, append.path),
    })),
    appliedCopies,
    appliedMoves,
    appliedWrites,
    caseStagingDirectories: [...assessment.caseStagingDirectories],
    checkInterrupt: () => undefined,
    createdDirectories: assessment.createdDirectories.map((directory) => ({ ...directory })),
    journalPath,
    latePreimages,
    preimages,
    supersededPreimagePaths: new Set(),
    workspaceRoot,
  };
}

/** Everything a later run needs to map the journal back onto the workspace. */
async function describeJournal(
  workspaceRoot: string,
  prepared: PreparedPlan,
  preimagePaths: readonly NormalizedPath[],
  owner: WorkspaceTransactionJournalOwner
): Promise<Omit<WorkspaceTransactionJournalManifest, "schemaVersion">> {
  const installed = [
    ...prepared.moves.map((move) => move.to.absolute),
    ...prepared.copies.map((copy) => copy.to.absolute),
  ];
  const candidates = new Set<string>();
  const collect = async (start: string): Promise<void> => {
    for (
      let current = start;
      current !== workspaceRoot && isPathInside(workspaceRoot, current);
      current = nodePath.dirname(current)
    ) {
      if (candidates.has(current)) break;
      if (installed.some((path) => isPathInside(path, current, { allowEqual: true }))) continue;
      // A file here is replaced by a directory when the plan writes below it.
      if ((await lstatOptional(current))?.isDirectory() === true) break;
      candidates.add(current);
    }
  };
  for (const target of [
    ...installed,
    ...prepared.writes.map((write) => write.path.absolute),
    ...prepared.appends.map((append) =>
      append.newFile === undefined ? append.path.absolute : nodePath.join(append.path.absolute, "file")
    ),
  ]) {
    await collect(nodePath.dirname(target));
  }
  const writes = [];
  for (const [index, write] of prepared.writes.entries()) {
    const move = prepared.moves.find(
      (candidate) =>
        candidate.to.relative === write.path.relative ||
        isAncestorPath(candidate.to.relative, write.path.relative)
    );
    const movedSource = move === undefined
      ? undefined
      : nodePath.join(move.from.absolute, nodePath.relative(move.to.absolute, write.path.absolute));
    writes.push({
      expectedAbsent: write.expectedAbsent === true,
      name: journalEntryName(index, write.path.absolute),
      path: toLogicalDiagnosticPath(write.path.relative),
      replacesInstalledEntry:
        movedSource !== undefined && (await lstatOptional(movedSource)) !== undefined,
      sha256: sha256Hex(write.content),
    });
  }
  return {
    copies: prepared.copies.map((copy, index) => ({
      from: toLogicalDiagnosticPath(copy.from.relative),
      name: journalEntryName(index, copy.to.absolute),
      to: toLogicalDiagnosticPath(copy.to.relative),
    })),
    createdDirectoryCandidates: [...candidates]
      .map((path) => toLogicalDiagnosticPath(nodePath.relative(workspaceRoot, path)))
      .toSorted((left, right) => left.length - right.length || compareStrings(left, right)),
    moves: prepared.moves.map((move) => ({
      caseOnly: isCaseOnlyMove(move),
      from: toLogicalDiagnosticPath(move.from.relative),
      to: toLogicalDiagnosticPath(move.to.relative),
    })),
    owner,
    preimages: preimagePaths.map((path, index) => ({
      name: journalEntryName(index, path.absolute),
      path: toLogicalDiagnosticPath(path.relative),
    })),
    writes,
  };
}

/**
 * Deals with journals an earlier transaction left at this root before a new
 * one starts. A running owner refuses the new transaction. A finished journal
 * is removed. An interrupted one is rolled back, and the new transaction then
 * stops: its plan was made from the interrupted state, so the caller runs
 * again. A journal that cannot be verified and still holds workspace entries
 * refuses the new transaction: writing on would leave those entries stranded
 * while the workspace moves on without them.
 */
async function settleEarlierTransactions(workspaceRoot: string): Promise<void> {
  const report = await recoverResolvedWorkspace(workspaceRoot);
  const blocking = report.unresolved.filter(isBlockingJournal);
  if (blocking.length > 0) {
    throw new WorkspaceTransactionBlockedError(blocking);
  }
  if (report.rolledBack.length > 0) {
    throw new WorkspaceTransactionRecoveredError(report.rolledBack);
  }
}

async function assertDirectoryFileAbsence(
  root: string,
  inputs: readonly { readonly directory: string; readonly suffix: string }[]
): Promise<void> {
  for (const input of inputs) {
    const path = normalizePath(root, input.directory);
    const entry = await inspectPath(root, path);
    if (entry === undefined) continue;
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw transactionError(`read-only directory changed since planning: ${path.relative}`);
    }
    const children = await readdir(path.absolute, { withFileTypes: true });
    if (children.some((child) => (child.isFile() || child.isSymbolicLink()) && child.name.endsWith(input.suffix))) {
      throw transactionError(`read-only directory file set changed since planning: ${path.relative}`);
    }
  }
}

async function assertReadOnlyInputs(
  root: string,
  inputs: readonly { readonly path: NormalizedPath; readonly content?: string }[]
): Promise<void> {
  for (const input of inputs) {
    const entry = await inspectPath(root, input.path);
    if (input.content === undefined && entry === undefined) continue;
    if (input.content === undefined || entry?.isFile() !== true || entry.isSymbolicLink() ||
      await readFile(input.path.absolute, "utf8") !== input.content) {
      throw transactionError(`read-only input changed since planning: ${input.path.relative}`);
    }
  }
}

function preparePlan(
  workspaceRoot: string,
  plan: WorkspaceTransactionPlan
): PreparedPlan {
  const copies = (plan.copies ?? [])
    .map((copy) => {
      const from = normalizePath(workspaceRoot, copy.from);
      const to = normalizePath(workspaceRoot, copy.to);
      if (from.relative === to.relative) {
        throw transactionError(
          `copy source and target are identical: ${from.relative}`
        );
      }
      return {
        from,
        operation: {
          from: from.relative,
          kind: "copy" as const,
          to: to.relative,
        },
        to,
      };
    })
    .toSorted((left, right) => {
      const bySource = compareStrings(left.from.relative, right.from.relative);
      return bySource === 0
        ? compareStrings(left.to.relative, right.to.relative)
        : bySource;
    });
  const writes = (plan.writes ?? [])
    .map((write) => {
      const path = normalizePath(workspaceRoot, write.path);
      return {
        content: write.content,
        ...(write.settingsCaseRole === undefined ? {} : { settingsCaseRole: write.settingsCaseRole }),
        ...(write.expectedContent === undefined ? {} : { expectedContent: write.expectedContent }),
        ...(write.expectedAbsent === undefined
          ? {}
          : { expectedAbsent: write.expectedAbsent }),
        ...(write.mode === undefined ? {} : { mode: write.mode }),
        operation: { kind: "write" as const, path: path.relative },
        path,
      };
    })
    .toSorted((left, right) =>
      compareStrings(left.path.relative, right.path.relative)
    );
  const moves = (plan.moves ?? [])
    .map((move) => {
      const from = normalizePath(workspaceRoot, move.from);
      const to = normalizePath(workspaceRoot, move.to);
      if (from.relative === to.relative) {
        throw transactionError(
          `move source and target are identical: ${from.relative}`
        );
      }
      return {
        from,
        operation: {
          from: from.relative,
          kind: "move" as const,
          to: to.relative,
        },
        to,
      };
    })
    .toSorted((left, right) => {
      const bySource = compareStrings(left.from.relative, right.from.relative);
      return bySource === 0
        ? compareStrings(left.to.relative, right.to.relative)
        : bySource;
    });
  const deletes = (plan.deletes ?? [])
    .map((path) => {
      const normalized = normalizePath(workspaceRoot, path);
      return {
        operation: { kind: "delete" as const, path: normalized.relative },
        path: normalized,
      };
    })
    .toSorted((left, right) =>
      compareStrings(left.path.relative, right.path.relative)
    );
  const appends = (plan.appends ?? []).map((append) => {
    const path = normalizePath(workspaceRoot, append.path);
    return {
      ...(append.newFile === undefined ? {} : { newFile: append.newFile }),
      operation: { kind: "append" as const, path: path.relative },
      path,
      records: append.records,
    };
  });
  const expectedSourceTrees = (plan.expectedSourceTrees ?? [])
    .map((expected) => ({
      identity: expected.identity,
      path: normalizePath(workspaceRoot, expected.path),
    }))
    .toSorted((left, right) =>
      compareStrings(left.path.relative, right.path.relative)
    );

  assertPlanPaths(copies, writes, moves, deletes);
  assertAppendPaths(appends, copies, writes, moves, deletes);
  assertExpectedSourceTreePaths(expectedSourceTrees, copies, moves, deletes);
  return {
    appends,
    copies,
    deletes,
    expectedSourceTrees,
    moves,
    operations: [
      ...copies.map((copy) => copy.operation),
      ...moves.map((move) => move.operation),
      ...writes.map((write) => write.operation),
      ...appends.map((append) => append.operation),
      ...deletes.map((entry) => entry.operation),
    ],
    removeEmptyParents: plan.removeEmptyParents === true,
    writes,
  };
}

function assertAppendPaths(
  appends: readonly NormalizedAppend[],
  copies: readonly NormalizedCopy[],
  writes: readonly NormalizedWrite[],
  moves: readonly NormalizedMove[],
  deletes: readonly NormalizedDelete[]
): void {
  const appendPaths = new Set<string>();
  for (const append of appends) {
    assertUnique(appendPaths, append.path.relative, "append path");
  }
  const otherPaths = [
    ...copies.flatMap((copy) => [copy.from.relative, copy.to.relative]),
    ...writes.map((write) => write.path.relative),
    ...moves.flatMap((move) => [move.from.relative, move.to.relative]),
    ...deletes.map((entry) => entry.path.relative),
  ];
  for (const path of otherPaths) {
    if (
      [...appendPaths].some(
        (appendPath) =>
          appendPath === path ||
          isAncestorPath(path, appendPath) ||
          isAncestorPath(appendPath, path)
      )
    ) {
      throw transactionError(`conflicting planned operations for ${path}`);
    }
  }
}

function assertExpectedSourceTreePaths(
  expectedSourceTrees: readonly NormalizedExpectedSourceTree[],
  copies: readonly NormalizedCopy[],
  moves: readonly NormalizedMove[],
  deletes: readonly NormalizedDelete[]
): void {
  const sources = new Set([
    ...copies.map((copy) => copy.from.relative),
    ...moves.map((move) => move.from.relative),
    ...deletes.map((entry) => entry.path.relative),
  ]);
  const paths = new Set<string>();
  for (const expected of expectedSourceTrees) {
    assertUnique(paths, expected.path.relative, "expected source tree");
    if (!sources.has(expected.path.relative)) {
      throw transactionError(
        `expected source tree is not a copied, moved, or deleted source: ${expected.path.relative}`
      );
    }
  }
}

function assertExpectedAbsentWriteTargets(
  prepared: PreparedPlan,
  entries: ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>
): void {
  for (const write of prepared.writes) {
    if (
      write.expectedAbsent === true &&
      entries.get(write.path.relative) !== undefined
    ) {
      throw transactionError(
        `write target appeared after final approval: ${write.path.relative}`
      );
    }
  }
}

async function assertDistinctSettingsWrites(writes: readonly NormalizedWrite[]): Promise<void> {
  for (const old of writes) {
    if (old.settingsCaseRole !== "retired") continue;
    const current = writes.find((write) => write.settingsCaseRole === "current" &&
      sameCaseInsensitivePath(old.path.relative, write.path.relative));
    if (current === undefined || current.expectedAbsent) continue;
    if ((await realpath(old.path.absolute)) === (await realpath(current.path.absolute))) {
      throw transactionError(`settings writes address the same file: ${old.path.relative} and ${current.path.relative}`);
    }
  }
}

function assertPlanPaths(
  copies: readonly NormalizedCopy[],
  writes: readonly NormalizedWrite[],
  moves: readonly NormalizedMove[],
  deletes: readonly NormalizedDelete[]
): void {
  const copySources = new Set<string>();
  const copyTargets = new Set<string>();
  const writePaths = new Set<string>();
  const deletePaths = new Set<string>();
  const moveSources = new Set<string>();
  const moveTargets = new Set<string>();

  for (const copy of copies) {
    assertUnique(copySources, copy.from.relative, "copy source");
    assertUnique(copyTargets, copy.to.relative, "copy target");
  }
  for (const write of writes) {
    assertUnique(writePaths, write.path.relative, "write path");
  }
  for (const entry of deletes) {
    assertUnique(deletePaths, entry.path.relative, "delete path");
  }
  for (const move of moves) {
    assertUnique(moveSources, move.from.relative, "move source");
    assertUnique(moveTargets, move.to.relative, "move target");
  }

  for (const path of writePaths) {
    if (deletePaths.has(path) || moveSources.has(path)) {
      throw transactionError(`conflicting planned operations for ${path}`);
    }
  }
  for (const path of deletePaths) {
    if (moveSources.has(path)) {
      throw transactionError(`a move source cannot also be deleted: ${path}`);
    }
  }

  const paths = [
    ...copies.flatMap((copy) => [
      { path: copy.from.relative, role: "copy-source" },
      { path: copy.to.relative, role: "copy-target" },
    ]),
    ...writes.map((write) => ({ path: write.path.relative, role: "write" })),
    ...moves.flatMap((move) => [
      { path: move.from.relative, role: "move-source" },
      { path: move.to.relative, role: "move-target" },
    ]),
    ...deletes.map((entry) => ({ path: entry.path.relative, role: "delete" })),
  ].toSorted((left, right) => compareStrings(left.path, right.path));

  for (const [index, left] of paths.entries()) {
    for (const right of paths.slice(index + 1)) {
      if (left.path === right.path) {
        if (left.role.startsWith("copy-") || right.role.startsWith("copy-")) {
          throw transactionError(`conflicting planned operations for ${left.path}`);
        }
        continue;
      }
      if (sameCaseInsensitivePath(left.path, right.path)) {
        const isOneCaseOnlyMove = moves.some(
          (move) =>
            (move.from.relative === left.path &&
              move.to.relative === right.path) ||
            (move.from.relative === right.path &&
              move.to.relative === left.path)
        );
        const pair = writes.filter((write) => write.path.relative === left.path || write.path.relative === right.path);
        const isSettingsTransition = left.role === "write" && right.role === "write" &&
          pair.some((write) => write.settingsCaseRole === "retired" && write.expectedContent !== undefined) &&
          pair.some((write) => write.settingsCaseRole === "current" &&
            (write.expectedContent !== undefined || write.expectedAbsent === true));
        if (!isOneCaseOnlyMove && !isSettingsTransition) {
          throw transactionError(
            `ambiguous case-only planned paths: ${left.path} and ${right.path}`
          );
        }
      }
      if (
        isAncestorPath(left.path, right.path) ||
        isAncestorPath(right.path, left.path)
      ) {
        if (
          isWriteUnderMoveTarget(left, right) ||
          isDeleteUnderMoveTarget(left, right) ||
          isShapeTransitionCandidate(left, right)
        ) {
          continue;
        }
        throw transactionError(
          `overlapping planned paths: ${left.path} and ${right.path}`
        );
      }
    }
  }
}

function assertUnique(paths: Set<string>, path: string, label: string): void {
  if (paths.has(path)) {
    throw transactionError(`duplicate ${label}: ${path}`);
  }
  paths.add(path);
}

async function inspectInitialEntries(
  workspaceRoot: string,
  prepared: PreparedPlan,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>> {
  const paths = new Map<string, NormalizedPath>();
  for (const copy of prepared.copies) {
    paths.set(copy.from.relative, copy.from);
    paths.set(copy.to.relative, copy.to);
  }
  for (const write of prepared.writes) {
    paths.set(write.path.relative, write.path);
  }
  for (const move of prepared.moves) {
    paths.set(move.from.relative, move.from);
    paths.set(move.to.relative, move.to);
  }
  for (const entry of prepared.deletes) {
    paths.set(entry.path.relative, entry.path);
  }

  const entries = new Map<string, Awaited<ReturnType<typeof inspectPath>>>();
  for (const path of [...paths.values()].toSorted((left, right) =>
    compareStrings(left.relative, right.relative)
  )) {
    const obscuringDelete = prepared.deletes.some(
      (entry) => isAncestorPath(entry.path.relative, path.relative)
    );
    const isWrite = prepared.writes.some(
      (write) => write.path.relative === path.relative
    );
    entries.set(
      path.relative,
      obscuringDelete && isWrite
        ? undefined
        : await inspectPath(workspaceRoot, path)
    );
  }

  await assertManagedShapeTransitionEntries(
    workspaceRoot,
    prepared,
    entries,
    hooks
  );

  for (const copy of prepared.copies) {
    const source = entries.get(copy.from.relative);
    if (source === undefined) {
      throw transactionError(`copy source does not exist: ${copy.from.relative}`);
    }
    assertMovableEntry(source, copy.from.relative);
  }

  for (const move of prepared.moves) {
    const source = entries.get(move.from.relative);
    if (source === undefined) {
      throw transactionError(
        `move source does not exist: ${move.from.relative}`
      );
    }
    assertMovableEntry(source, move.from.relative);
    if (
      prepared.writes.some(
        (write) => write.path.relative === move.to.relative
      ) &&
      !source.isFile()
    ) {
      throw transactionError(
        `only a moved regular file can be rewritten at its destination: ${move.to.relative}`
      );
    }
  }
  for (const write of prepared.writes) {
    const entry = entries.get(write.path.relative);
    const replacesManagedDescendants = prepared.deletes.some(
      (plannedDelete) =>
        isAncestorPath(write.path.relative, plannedDelete.path.relative)
    );
    if (entry?.isDirectory() === true && replacesManagedDescendants) {
      continue;
    }
    if (entry !== undefined && !entry.isFile()) {
      throw transactionError(
        `write target is not a regular file: ${write.path.relative}`
      );
    }
  }
  for (const entry of prepared.deletes) {
    const existing = entries.get(entry.path.relative);
    if (existing !== undefined) {
      assertMovableEntry(existing, entry.path.relative);
    }
  }
  return entries;
}

async function assertManagedShapeTransitionEntries(
  workspaceRoot: string,
  prepared: PreparedPlan,
  entries: ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<void> {
  for (const write of prepared.writes) {
    const ancestorDeletes = prepared.deletes.filter((plannedDelete) =>
      isAncestorPath(plannedDelete.path.relative, write.path.relative)
    );
    for (const plannedDelete of ancestorDeletes) {
      const deletedEntry = entries.get(plannedDelete.path.relative);
      if (deletedEntry?.isFile() !== true) {
        throw transactionError(
          `delete ancestor must be an existing regular file before a descendant write: ${plannedDelete.path.relative}`
        );
      }
    }

    const descendantDeletes = prepared.deletes.filter((plannedDelete) =>
      isAncestorPath(write.path.relative, plannedDelete.path.relative)
    );
    if (descendantDeletes.length === 0) {
      continue;
    }
    const replacedEntry = entries.get(write.path.relative);
    if (replacedEntry?.isDirectory() !== true) {
      throw transactionError(
        `write ancestor must be an existing directory before deleting descendants: ${write.path.relative}`
      );
    }
    for (const plannedDelete of descendantDeletes) {
      const deletedEntry = entries.get(plannedDelete.path.relative);
      if (deletedEntry?.isFile() !== true) {
        throw transactionError(
          `delete descendant must be an existing regular file before an ancestor write: ${plannedDelete.path.relative}`
        );
      }
    }
    await hooks?.beforeDirectoryReplacementValidation?.(
      write.path.relative
    );
    await assertDirectoryReplacementIsCovered(
      workspaceRoot,
      write.path,
      descendantDeletes
    );
  }
}

async function assertMoveTargetCollisions(
  prepared: PreparedPlan,
  entries: ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>
): Promise<void> {
  const moveSources = new Set(prepared.moves.map((move) => move.from.relative));
  const deletes = new Set(prepared.deletes.map((entry) => entry.path.relative));
  for (const move of prepared.moves) {
    if (entries.get(move.to.relative) === undefined) {
      continue;
    }
    if (moveSources.has(move.to.relative) || deletes.has(move.to.relative)) {
      continue;
    }
    if (
      isCaseOnlyMove(move) &&
      (await realpath(move.from.absolute)) ===
        (await realpath(move.to.absolute))
    ) {
      continue;
    }
    throw transactionError(
      `move target already exists without a matching move source or delete: ${move.to.relative}`
    );
  }
}

function assertCopyTargetCollisions(
  prepared: PreparedPlan,
  entries: ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>
): void {
  for (const copy of prepared.copies) {
    if (entries.get(copy.to.relative) === undefined) continue;
    throw transactionError(`copy target already exists: ${copy.to.relative}`);
  }
}

async function stageCopies(
  state: TransactionState,
  copies: readonly NormalizedCopy[]
): Promise<void> {
  for (const [index, copy] of copies.entries()) {
    state.checkInterrupt();
    const stagingPath = nodePath.join(
      state.journalPath,
      "copies",
      journalEntryName(index, copy.to.absolute)
    );
    await cp(copy.from.absolute, stagingPath, {
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      recursive: true,
    });
    state.appliedCopies.push({
      copy,
      currentPath: stagingPath,
      stagingPath,
    });
  }
}

async function applyCopies(
  state: TransactionState,
  copies: readonly NormalizedCopy[],
  hooks: WorkspaceTransactionTestHooks | undefined,
  operations: readonly WorkspaceTransactionOperation[]
): Promise<void> {
  for (const copy of copies) {
    state.checkInterrupt();
    await invokeApplyHook(hooks, operations, copy.operation);
    await ensureSafeParent(state, copy.to, hooks);
    const applied = state.appliedCopies.find(
      (candidate) => candidate.copy === copy
    );
    if (applied === undefined) {
      throw transactionError(`missing staged copy: ${copy.from.relative}`);
    }
    const outcome = await installWithoutReplacing(
      state.journalPath,
      hooks,
      applied.currentPath,
      copy.to
    );
    if (outcome === "occupied") {
      preserveCreatedDirectoryAncestors(state, copy.to.absolute);
      throw transactionError(
        `copy target appeared before atomic install: ${copy.to.relative}`
      );
    }
    applied.currentPath = copy.to.absolute;
  }
}

/**
 * The entries a transaction moves into its journal, in staging order. The
 * journal manifest records the same order, so it must stay a pure function of
 * the plan and the initial inspection.
 */
function planPreimagePaths(
  prepared: PreparedPlan,
  entries: ReadonlyMap<string, Awaited<ReturnType<typeof inspectPath>>>
): readonly NormalizedPath[] {
  const paths = new Map<string, NormalizedPath>();
  for (const move of prepared.moves) {
    paths.set(move.from.relative, move.from);
  }
  for (const entry of prepared.deletes) {
    if (entries.get(entry.path.relative) !== undefined) {
      paths.set(entry.path.relative, entry.path);
    }
  }
  for (const write of prepared.writes) {
    const installedByMove = prepared.moves.some(
      (move) =>
        move.to.relative === write.path.relative ||
        isAncestorPath(move.to.relative, write.path.relative)
    );
    const entry = entries.get(write.path.relative);
    const replacedByDescendantDeletes =
      entry?.isDirectory() === true &&
      prepared.deletes.some((plannedDelete) =>
        isAncestorPath(write.path.relative, plannedDelete.path.relative)
      );
    if (
      !installedByMove &&
      !replacedByDescendantDeletes &&
      entry !== undefined
    ) {
      paths.set(write.path.relative, write.path);
    }
  }

  return [...paths.values()].toSorted((left, right) =>
    compareStrings(left.relative, right.relative)
  );
}

async function stagePreimages(
  state: TransactionState,
  orderedPaths: readonly NormalizedPath[],
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<void> {
  for (const [index, path] of orderedPaths.entries()) {
    state.checkInterrupt();
    await hooks?.beforePreimageStage?.(path.relative, index);
    const journalPath = nodePath.join(
      state.journalPath,
      "preimages",
      journalEntryName(index, path.absolute)
    );
    await rename(path.absolute, journalPath);
    state.preimages.set(path.relative, { journalPath, path });
  }
}

async function assertExpectedSourceTrees(
  state: TransactionState,
  prepared: PreparedPlan
): Promise<void> {
  for (const expected of prepared.expectedSourceTrees) {
    const stagedCopy = state.appliedCopies.find(
      (copy) => copy.copy.from.relative === expected.path.relative
    );
    const preimage = state.preimages.get(expected.path.relative);
    const stagedPath = stagedCopy?.stagingPath ?? preimage?.journalPath;
    if (stagedPath === undefined) {
      throw transactionError(
        `missing secured source tree: ${expected.path.relative}`
      );
    }
    if ((await hashSkillDirectory(stagedPath)) !== expected.identity) {
      throw transactionError(
        `source tree changed since planning: ${expected.path.relative}`
      );
    }
  }
}

async function applyMoves(
  state: TransactionState,
  moves: readonly NormalizedMove[],
  hooks: WorkspaceTransactionTestHooks | undefined,
  operations: readonly WorkspaceTransactionOperation[]
): Promise<void> {
  for (const move of moves) {
    state.checkInterrupt();
    await invokeApplyHook(hooks, operations, move.operation);
    await assertMoveSourceStayedVacant(state, move);
    await ensureSafeParent(state, move.to, hooks);
    const preimage = state.preimages.get(move.from.relative);
    if (preimage === undefined) {
      throw transactionError(`missing move preimage: ${move.from.relative}`);
    }
    const applied: AppliedMove = {
      currentPath: preimage.journalPath,
      move,
      preimage,
    };
    state.appliedMoves.push(applied);

    if (isCaseOnlyMove(move)) {
      const caseStagingDirectory = await mkdtemp(
        nodePath.join(
          nodePath.dirname(move.to.absolute),
          WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX
        )
      );
      const stagingPath = nodePath.join(
        caseStagingDirectory,
        nodePath.basename(move.to.absolute)
      );
      state.caseStagingDirectories.push(caseStagingDirectory);
      await rename(applied.currentPath, stagingPath);
      applied.currentPath = stagingPath;
      Object.assign(applied, { caseStagingDirectory });
    }
    const outcome = await installWithoutReplacing(
      state.journalPath,
      hooks,
      applied.currentPath,
      move.to
    );
    if (outcome === "occupied") {
      if (state.preimages.has(move.to.relative)) {
        state.supersededPreimagePaths.add(move.to.relative);
      }
      preserveCreatedDirectoryAncestors(state, move.to.absolute);
      throw transactionError(
        `move target appeared before atomic install: ${move.to.relative}`
      );
    }
    applied.currentPath = move.to.absolute;
  }
}

async function assertMoveSourceStayedVacant(
  state: TransactionState,
  move: NormalizedMove
): Promise<void> {
  const entry = await inspectPath(state.workspaceRoot, move.from);
  if (entry === undefined) {
    return;
  }
  const installedByEarlierMove = state.appliedMoves.some(
    (applied) => applied.currentPath === move.from.absolute
  );
  if (installedByEarlierMove) {
    return;
  }
  state.supersededPreimagePaths.add(move.from.relative);
  preserveCreatedDirectoryAncestors(state, move.from.absolute);
  throw transactionError(
    `move source reappeared after preimage staging: ${move.from.relative}`
  );
}

async function applyAppends(
  state: TransactionState,
  prepared: PreparedPlan,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<void> {
  for (const append of prepared.appends) {
    state.checkInterrupt();
    await invokeApplyHook(hooks, prepared.operations, append.operation);
    // Ledger events may only describe fresh files this transaction still owns.
    for (const write of state.appliedWrites) {
      if (
        write.write.expectedAbsent === true &&
        (await expectedAbsentWriteOwnership(state, write)) !== "owned"
      ) {
        throw transactionError(
          `expected-absent write changed after installation: ${write.write.path.relative}`
        );
      }
    }
    if (append.newFile !== undefined) {
      const records = append.records(await append.newFile.current());
      const name = append.newFile.fileName(records);
      if (name.length === 0 || name.includes("/") || name.includes("\\") || name.startsWith(".")) {
        throw transactionError(`new-file append name is not a plain file name: ${JSON.stringify(name)}`);
      }
      const target = normalizePath(
        state.workspaceRoot,
        nodePath.join(append.path.relative, name)
      );
      await ensureSafeParent(state, target, hooks, "written-through");
      if ((await inspectPath(state.workspaceRoot, target)) !== undefined) {
        throw transactionError(`new-file append target already exists: ${target.relative}`);
      }
      // Lease loss must fail inside the transaction so installed source and
      // generated writes are rolled back before the command returns.
      await append.newFile.assertOwned?.();
      await recordAppendIntent(state, target, records, 0);
      const lines = await appendOwnedJsonlRecords(target.absolute, records);
      state.appliedAppends.push({ lines, path: target });
      continue;
    }
    await ensureSafeParent(state, append.path, hooks, "written-through");
    const entry = await inspectPath(state.workspaceRoot, append.path);
    if (entry !== undefined && !entry.isFile()) {
      throw transactionError(
        `append target is not a regular file: ${append.path.relative}`
      );
    }
    const current =
      entry === undefined ? "" : await readFile(append.path.absolute, "utf8");
    if (current.length > 0 && !current.endsWith("\n")) {
      throw transactionError(
        `append target does not end with a newline: ${append.path.relative}`
      );
    }
    const records = append.records(current);
    await recordAppendIntent(state, append.path, records, Buffer.byteLength(current, "utf8"));
    const lines = await appendOwnedJsonlRecords(append.path.absolute, records);
    state.appliedAppends.push({ lines, path: append.path });
  }
}

/**
 * Publishes what an append is about to add before it adds it, so a later run
 * can remove exactly those lines after an interruption.
 */
async function recordAppendIntent(
  state: TransactionState,
  path: NormalizedPath,
  records: readonly object[],
  offset: number
): Promise<void> {
  if (records.length === 0) return;
  await publishJournalAppend(state.journalPath, state.appliedAppends.length, {
    lines: records.map((record) => JSON.stringify(record)),
    offset,
    path: toLogicalDiagnosticPath(path.relative),
  });
}

async function applyWrites(
  state: TransactionState,
  prepared: PreparedPlan,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<void> {
  for (const [index, write] of prepared.writes.entries()) {
    state.checkInterrupt();
    await invokeApplyHook(hooks, prepared.operations, write.operation);
    await ensureSafeParent(state, write.path, hooks);
    const currentEntry = await inspectPath(state.workspaceRoot, write.path);
    const preimage = state.preimages.get(write.path.relative);
    const stagedPreimage = preimage !== undefined;
    if (write.expectedContent !== undefined && (
      preimage === undefined ||
      !(await lstat(preimage.journalPath)).isFile() ||
      await readFile(preimage.journalPath, "utf8") !== write.expectedContent
    )) {
      throw transactionError(`write preimage changed since planning: ${write.path.relative}`);
    }
    if (stagedPreimage && currentEntry !== undefined) {
      preserveCreatedDirectoryAncestors(state, write.path.absolute);
      throw transactionError(
        `write target reappeared after preimage staging: ${write.path.relative}`
      );
    }
    if (!stagedPreimage && currentEntry !== undefined) {
      if (!writeReplacesPlannedEntry(write, prepared)) {
        preserveCreatedDirectoryAncestors(state, write.path.absolute);
        throw transactionError(
          `write target appeared after transaction inspection: ${write.path.relative}`
        );
      }
      const journalPath = nodePath.join(
        state.journalPath,
        "late-preimages",
        journalEntryName(index, write.path.absolute)
      );
      await rename(write.path.absolute, journalPath);
      state.latePreimages.push({ journalPath, path: write.path });
    }
    const stagingPath = nodePath.join(
      state.journalPath,
      "writes",
      journalEntryName(index, write.path.absolute)
    );
    await writeFile(stagingPath, write.content);
    if (write.expectedContent !== undefined && write.mode === undefined && preimage !== undefined) {
      await chmod(stagingPath, (await lstat(preimage.journalPath)).mode & 0o7777);
    }
    if (write.mode !== undefined && supportsGeneratedFileModes()) {
      await chmod(stagingPath, write.mode);
    }
    const applied: AppliedWrite = {
      currentPath: stagingPath,
      stagingPath,
      write,
    };
    state.appliedWrites.push(applied);
    await hooks?.beforeWriteInstall?.(write.path.relative);
    const outcome = await installWithoutReplacing(
      state.journalPath,
      hooks,
      applied.currentPath,
      write.path,
      write.expectedAbsent === true
        ? (identity) => {
            applied.installedIdentity = identity;
          }
        : undefined
    );
    if (outcome === "occupied") {
      preserveCreatedDirectoryAncestors(state, write.path.absolute);
      throw transactionError(
        `write target appeared before atomic install: ${write.path.relative}`
      );
    }
    applied.currentPath = write.path.absolute;
  }
}

/**
 * Installs one staged entry at its final path, rejecting rather than replacing
 * an entry that appeared after inspection.
 *
 * Regular files take the destination with `link`, which is atomically
 * no-replace. Directories use the host's no-replace rename primitive through
 * Bun FFI and fail closed when that guarantee is unavailable.
 */
async function installWithoutReplacing(
  journalPath: string,
  hooks: WorkspaceTransactionTestHooks | undefined,
  sourcePath: string,
  target: NormalizedPath,
  onInstalledFile?: (identity: Stats) => void
): Promise<"installed" | "occupied"> {
  const source = await lstat(sourcePath);
  if (source.isFile()) {
    try {
      const injectedFailure = hooks?.failHardLink?.(target.relative);
      if (injectedFailure !== undefined) {
        throw injectedFailure;
      }
      await link(sourcePath, target.absolute);
      // Same inode as the destination. A post-link lstat must not sit in this
      // try: EPERM there would look like an unsupported `link` and exclusive
      // create would then report `occupied` against a path we already installed.
      onInstalledFile?.(source);
    } catch (error) {
      if (isAlreadyExists(error)) {
        return "occupied";
      }
      if (!isHardLinkUnsupported(error)) {
        throw error;
      }
      // Filesystems without hard links (exFAT, FAT32, some SMB mounts) reject
      // `link`. Exclusive create keeps the no-replace guarantee there while
      // giving up content atomicity on those volumes only — matching the
      // non-transactional write path's `wx` convention.
      const outcome = await installFileByExclusiveCreate(
        journalPath,
        hooks,
        sourcePath,
        target,
        onInstalledFile
      );
      if (outcome === "occupied") {
        return "occupied";
      }
      await rm(sourcePath);
      await clearCopyRecord(journalPath, sourcePath);
      return "installed";
    }
    await rm(sourcePath);
    return "installed";
  }
  await hooks?.beforeDirectoryInstall?.(target.relative);
  const result = renameDirectoryNoReplace(sourcePath, target.absolute);
  if (result.kind === "unsupported") {
    throw transactionError(
      `cannot atomically install directory ${target.relative}: ${result.reason} (directory installs require atomic no-replace rename support; move the workspace to a supported local filesystem)`
    );
  }
  return result.kind;
}

function isHardLinkUnsupported(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EPERM" ||
      error.code === "ENOTSUP" ||
      error.code === "EOPNOTSUPP")
  );
}

async function installFileByExclusiveCreate(
  journalPath: string,
  hooks: WorkspaceTransactionTestHooks | undefined,
  sourcePath: string,
  target: NormalizedPath,
  onInstalledFile?: (identity: Stats) => void
): Promise<"installed" | "occupied"> {
  const content = await readFile(sourcePath);
  let handle: Awaited<ReturnType<typeof open>>;
  await recordCopyIntent(journalPath, sourcePath);
  try {
    handle = await open(target.absolute, "wx");
  } catch (error) {
    await clearCopyRecord(journalPath, sourcePath);
    if (isAlreadyExists(error)) {
      return "occupied";
    }
    throw error;
  }
  // Once the exclusive create succeeds the entry is ours. Any later failure
  // must remove it, or a failed transaction leaves a partial file that blocks
  // preimage restore during rollback.
  try {
    await recordCopyTarget(journalPath, sourcePath, await handle.stat());
    const injectedWriteFailure = hooks?.failExclusiveCreateWrite?.(
      target.relative
    );
    if (injectedWriteFailure !== undefined) {
      throw injectedWriteFailure;
    }
    await handle.writeFile(content);
    if (supportsGeneratedFileModes()) {
      const staged = await lstat(sourcePath);
      // fchmod through our handle cannot follow a concurrently swapped path.
      await handle.chmod(staged.mode & 0o777);
    }
    onInstalledFile?.(await handle.stat());
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(target.absolute, { force: true });
    await clearCopyRecord(journalPath, sourcePath);
    throw error;
  }
  return "installed";
}

function writeReplacesPlannedEntry(
  write: NormalizedWrite,
  prepared: PreparedPlan
): boolean {
  return (
    prepared.moves.some(
      (move) =>
        move.to.relative === write.path.relative ||
        isAncestorPath(move.to.relative, write.path.relative)
    ) ||
    prepared.deletes.some((entry) =>
      isAncestorPath(write.path.relative, entry.path.relative)
    )
  );
}

async function applyDeletes(
  workspaceRoot: string,
  prepared: PreparedPlan,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<readonly string[]> {
  // Deletion itself happens when preimage staging takes the entry into the
  // journal. An entry present here was recreated afterwards; it survives, and
  // the report must not claim the path was deleted.
  const supersededDeletePaths: string[] = [];
  for (const entry of prepared.deletes) {
    await invokeApplyHook(hooks, prepared.operations, entry.operation);
    if (deletePathConsumedByPlan(entry, prepared)) {
      continue;
    }
    if (await recreatedDeleteEntryExists(workspaceRoot, entry.path)) {
      supersededDeletePaths.push(entry.path.relative);
    }
  }
  return supersededDeletePaths.sort(compareStrings);
}

/**
 * Reports whether an entry exists at the planned delete path without
 * following symlinks in any ancestor segment. A symlink or non-directory
 * ancestor means the workspace's real tree no longer contains the path, so
 * the delete stands.
 */
async function recreatedDeleteEntryExists(
  workspaceRoot: string,
  path: NormalizedPath
): Promise<boolean> {
  const segments = path.relative.split(nodePath.sep);
  let current = workspaceRoot;
  for (const [index, segment] of segments.entries()) {
    current = nodePath.join(current, segment);
    const entry = await lstat(current).catch((error: unknown) => {
      if (
        isMissing(error) ||
        (error instanceof Error && "code" in error && error.code === "ENOTDIR")
      ) {
        return;
      }
      throw error;
    });
    if (entry === undefined) {
      return false;
    }
    if (
      index < segments.length - 1 &&
      (entry.isSymbolicLink() || !entry.isDirectory())
    ) {
      return false;
    }
  }
  return true;
}

/**
 * A planned write or move can legitimately take a delete path — a move onto a
 * deleted entry, or a shape transition that rebuilds the path as a directory
 * ancestor of new entries. Entries the plan itself installed there are not
 * superseding recreations.
 */
function deletePathConsumedByPlan(
  entry: NormalizedDelete,
  prepared: PreparedPlan
): boolean {
  return (
    prepared.writes.some(
      (write) =>
        write.path.relative === entry.path.relative ||
        isAncestorPath(entry.path.relative, write.path.relative)
    ) ||
    prepared.moves.some(
      (move) =>
        move.to.relative === entry.path.relative ||
        isAncestorPath(entry.path.relative, move.to.relative)
    )
  );
}

async function invokeApplyHook(
  hooks: WorkspaceTransactionTestHooks | undefined,
  operations: readonly WorkspaceTransactionOperation[],
  operation: WorkspaceTransactionOperation
): Promise<void> {
  const index = operations.indexOf(operation);
  await hooks?.beforeApply?.(operation, index);
}

async function ensureSafeParent(
  state: TransactionState,
  path: NormalizedPath,
  hooks?: WorkspaceTransactionTestHooks,
  // Installs use link/`wx`/rename and never write through the leaf; appends do.
  leaf: "replaced" | "written-through" = "replaced"
): Promise<void> {
  try {
    // Record each confirmed parent immediately so a later component failure
    // still lets rollback remove what this transaction created.
    await prepareRepositoryMutationPath(state.workspaceRoot, path.absolute, {
      onCreatedDirectory: (directory, identity) => {
        state.createdDirectories.push({ path: directory, identity });
      },
      replacesLeaf: leaf === "replaced",
      ...(hooks?.repositoryMutation === undefined
        ? {}
        : { testHooks: hooks.repositoryMutation }),
    });
  } catch (error) {
    throw asTransactionError(error);
  }
}

async function cleanupCommittedTransaction(
  state: TransactionState
): Promise<void> {
  for (const path of [...state.caseStagingDirectories].toReversed()) {
    await removeEmptyDirectory(path);
  }
  await removeJournalDirectory(state.journalPath);
}

async function removeEmptyOperationAncestors(
  state: TransactionState,
  prepared: PreparedPlan
): Promise<void> {
  const candidates = [
    ...prepared.moves.map((move) => nodePath.dirname(move.from.absolute)),
    ...prepared.deletes.map((entry) => nodePath.dirname(entry.path.absolute)),
  ].toSorted((left, right) => right.length - left.length);
  // Only a directory that is gone is settled. One that still held a sibling
  // is tried again once that sibling's own files have left, so a directory
  // emptied through several children is removed with the last of them.
  // `rmdir` removes an empty directory and nothing else.
  const gone = new Set<string>();
  for (const candidate of candidates) {
    let current = candidate;
    while (isPathInside(state.workspaceRoot, current)) {
      if (gone.has(current)) {
        current = nodePath.dirname(current);
        continue;
      }
      try {
        await rmdir(current);
        gone.add(current);
      } catch (error) {
        if (isMissing(error)) {
          gone.add(current);
          current = nodePath.dirname(current);
          continue;
        }
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "ENOTDIR" ||
            error.code === "ENOTEMPTY" ||
            error.code === "EEXIST")
        ) {
          break;
        }
        throw error;
      }
      current = nodePath.dirname(current);
    }
  }
}

async function rollbackTransaction(
  state: TransactionState,
  hooks: WorkspaceTransactionTestHooks | undefined
): Promise<readonly string[]> {
  const failures: string[] = [];
  let rollbackIndex = 0;
  const run = async (
    action: WorkspaceTransactionRollbackAction,
    operation: () => Promise<void>
  ): Promise<void> => {
    try {
      await hooks?.beforeRollback?.(action, rollbackIndex);
      rollbackIndex += 1;
      await operation();
    } catch (error) {
      failures.push(`${action.kind} ${action.path}: ${errorMessage(error)}`);
    }
  };

  for (const append of [...state.appliedAppends].toReversed()) {
    await run(
      { kind: "remove-appended-records", path: append.path.relative },
      async () => {
        await rollbackOwnedJsonlRecords(
          append.path.absolute,
          append.lines
        );
      }
    );
  }
  for (const write of [...state.appliedWrites].toReversed()) {
    if (write.currentPath === write.stagingPath) {
      continue;
    }
    await run(
      { kind: "restore-write", path: write.write.path.relative },
      async () => {
        if (write.write.expectedAbsent === true) {
          const ownership = await expectedAbsentWriteOwnership(state, write);
          if (ownership !== "owned") {
            if (ownership === "foreign") {
              preserveCreatedDirectoryAncestors(state, write.currentPath);
            }
            return;
          }
        }
        await rename(write.currentPath, write.stagingPath);
        write.currentPath = write.stagingPath;
      }
    );
  }
  // A move whose tree still lacks one of its own files stays in place: undoing
  // it would take away the path that file has to go back to.
  const keptMoves = new Set<AppliedMove>();
  for (const preimage of [...state.latePreimages].toReversed()) {
    const move = state.appliedMoves.find((candidate) =>
      isPathInside(candidate.move.to.absolute, preimage.path.absolute, { allowEqual: true })
    );
    let restored = false;
    await run(
      { kind: "restore-preimage", path: preimage.path.relative },
      async () => {
        await ensureSafeParent(state, preimage.path);
        await restorePreimageWithoutOverwrite(state, hooks, preimage);
        restored = true;
      }
    );
    if (move === undefined || restored) continue;
    keptMoves.add(move);
    preserveCreatedDirectoryAncestors(state, move.move.to.absolute);
  }
  for (const move of [...state.appliedMoves].toReversed()) {
    if (move.currentPath === move.preimage.journalPath || keptMoves.has(move)) {
      continue;
    }
    await run(
      { kind: "restore-move", path: move.move.from.relative },
      async () => {
        await rename(move.currentPath, move.preimage.journalPath);
        move.currentPath = move.preimage.journalPath;
      }
    );
    if (move.currentPath === move.preimage.journalPath) continue;
    // The entry never came back to the journal, so there is nothing to put
    // back at the old path until a later recovery undoes this move.
    keptMoves.add(move);
    preserveCreatedDirectoryAncestors(state, move.currentPath);
  }
  for (const copy of [...state.appliedCopies].toReversed()) {
    if (copy.currentPath === copy.stagingPath) {
      continue;
    }
    await run(
      { kind: "restore-copy", path: copy.copy.to.relative },
      async () => {
        if (copy.changed === true) {
          preserveCreatedDirectoryAncestors(state, copy.currentPath);
          throw transactionError(
            `copy no longer matches its source ${copy.copy.from.relative}; it was left in place`
          );
        }
        await rename(copy.currentPath, copy.stagingPath);
        copy.currentPath = copy.stagingPath;
      }
    );
  }
  for (const preimage of [...state.preimages.values()].toReversed()) {
    if (
      state.supersededPreimagePaths.has(preimage.path.relative) ||
      [...keptMoves].some(
        (move) =>
          move.preimage === preimage ||
          // The moved entry still holds this path. Even one with the same
          // content is not this original, which stays in the journal.
          isPathInside(move.move.to.absolute, preimage.path.absolute, { allowEqual: true })
      )
    ) {
      continue;
    }
    await run(
      { kind: "restore-preimage", path: preimage.path.relative },
      async () => {
        await removeCreatedDirectoriesWithin(state, preimage.path.absolute);
        await ensureSafeParent(state, preimage.path);
        if ((await lstatOptional(preimage.journalPath)) !== undefined) {
          await recordReturnedPreimage(state.journalPath, nodePath.basename(preimage.journalPath));
        }
        await restorePreimageWithoutOverwrite(state, hooks, preimage);
      }
    );
  }
  for (const directory of [...state.caseStagingDirectories].toReversed()) {
    await run(
      {
        kind: "remove-created-directory",
        path: nodePath.relative(state.workspaceRoot, directory),
      },
      async () => {
        await removeEmptyDirectory(directory);
      }
    );
  }
  for (const directory of [...state.createdDirectories].toReversed()) {
    if (!state.createdDirectories.includes(directory)) continue;
    await run(
      {
        kind: "remove-created-directory",
        path: nodePath.relative(state.workspaceRoot, directory.path),
      },
      async () => {
        await removeOwnedCreatedDirectory(state, directory);
      }
    );
  }
  if (failures.length > 0) {
    failures.push(
      `recovery journal retained at ${nodePath.relative(
        state.workspaceRoot,
        state.journalPath
      )}`
    );
    return failures;
  }
  await run(
    {
      kind: "remove-created-directory",
      path: nodePath.relative(state.workspaceRoot, state.journalPath),
    },
    async () => {
      // Removing a directory tree is not atomic. The marker tells a later run
      // that nothing is left to restore if this removal stops part-way.
      await publishJournalMarker(state.journalPath, JOURNAL_SETTLED_FILE);
      await removeJournalDirectory(state.journalPath);
    }
  );
  return failures;
}

/** Fresh creations have no preimage to restore over another writer's work. */
async function expectedAbsentWriteOwnership(
  state: TransactionState,
  write: AppliedWrite
): Promise<"owned" | "missing" | "foreign"> {
  const installed = write.installedIdentity;
  const current = await inspectWriteOwnershipEntry(state.workspaceRoot, write.write.path);
  if (current === undefined) return "missing";
  if (current === "foreign" || installed === undefined || !current.isFile()) return "foreign";
  const sameObject =
    installed.dev === current.dev &&
    (installed.ino !== 0
      ? installed.ino === current.ino
      : current.ino === 0 &&
        installed.birthtimeMs !== 0 &&
        Number.isFinite(installed.birthtimeMs) &&
        installed.birthtimeMs === current.birthtimeMs);
  if (
    !sameObject ||
    installed.mode !== current.mode ||
    installed.size !== current.size ||
    installed.mtimeMs !== current.mtimeMs
  ) {
    return "foreign";
  }
  const content = await readFile(write.currentPath);
  return content.equals(Buffer.from(write.write.content)) ? "owned" : "foreign";
}

/** Ownership probes stop at foreign ancestors instead of traversing them. */
async function inspectWriteOwnershipEntry(
  workspaceRoot: string,
  path: NormalizedPath
): Promise<Stats | "foreign" | undefined> {
  let current = workspaceRoot;
  for (const segment of path.relative.split(nodePath.sep)) {
    current = nodePath.join(current, segment);
    const entry = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      if (error instanceof Error && "code" in error && error.code === "ENOTDIR") {
        return "foreign" as const;
      }
      throw error;
    });
    if (entry === undefined || entry === "foreign") return entry;
    if (entry.isSymbolicLink() ||
        (current !== path.absolute && !entry.isDirectory())) return "foreign";
    if (current === path.absolute) return entry;
  }
}

async function restorePreimageWithoutOverwrite(
  state: TransactionState,
  hooks: WorkspaceTransactionTestHooks | undefined,
  preimage: Preimage
): Promise<void> {
  const outcome = await installWithoutReplacing(
    state.journalPath,
    hooks,
    preimage.journalPath,
    preimage.path
  );
  if (outcome === "occupied") {
    if (await entriesHaveSameContent(preimage.journalPath, preimage.path.absolute)) {
      // The path already holds what the journal would put there, for example
      // because the user restored it by hand. The held copy is spare.
      await rm(preimage.journalPath, { force: true, recursive: true });
      return;
    }
    throw transactionError(
      `rollback target is occupied; preserved preimage at ${nodePath.relative(
        state.workspaceRoot,
        preimage.journalPath
      )}`
    );
  }
}

function preserveCreatedDirectoryAncestors(
  state: TransactionState,
  targetPath: string
): void {
  for (
    let index = state.createdDirectories.length - 1;
    index >= 0;
    index -= 1
  ) {
    const directory = state.createdDirectories[index];
    if (directory !== undefined && isPathInside(directory.path, targetPath)) {
      state.createdDirectories.splice(index, 1);
    }
  }
}

async function removeOwnedCreatedDirectory(
  state: TransactionState,
  directory: CreatedDirectory
): Promise<void> {
  const current = await inspectWriteOwnershipEntry(state.workspaceRoot, {
    absolute: directory.path,
    relative: nodePath.relative(state.workspaceRoot, directory.path),
  });
  if (current === undefined) return;
  const before = directory.identity;
  const sameObject = current !== "foreign" && current.isDirectory() &&
    before.dev === current.dev &&
    (before.ino !== 0 ? before.ino === current.ino :
      current.ino === 0 && before.birthtimeMs !== 0 &&
      Number.isFinite(before.birthtimeMs) && before.birthtimeMs === current.birthtimeMs);
  if (!sameObject || before.mode !== current.mode) {
    preserveCreatedDirectoryAncestors(state, directory.path);
    return;
  }
  try {
    await rmdir(directory.path);
  } catch (error) {
    if (isMissing(error)) return;
    if (error instanceof Error && "code" in error &&
        (error.code === "ENOTEMPTY" || error.code === "EEXIST")) {
      preserveCreatedDirectoryAncestors(state, directory.path);
      return;
    }
    throw error;
  }
}

async function removeEmptyDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch (error) {
    if (isMissing(error)) {
      return;
    }
    throw error;
  }
}

async function resolveWorkspaceRoot(workspaceRoot: string): Promise<string> {
  try {
    return await resolveWorkspaceMutationRoot(workspaceRoot);
  } catch (error) {
    throw asTransactionError(error);
  }
}

function asTransactionError(error: unknown): Error {
  if (error instanceof RepositoryMutationError) {
    return new RepositoryMutationError(
      `workspace transaction ${error.message.replace(/^skillset: /u, "")}`,
      {
        cause: error,
        logicalPath: error.logicalPath,
        ...(error.code === undefined ? {} : { code: error.code }),
      }
    );
  }
  return error instanceof Error ? error : transactionError(String(error));
}

function normalizePath(
  workspaceRoot: string,
  candidate: string
): NormalizedPath {
  const absolute = nodePath.resolve(workspaceRoot, candidate);
  const relativePath = nodePath.relative(workspaceRoot, absolute);
  if (!isPathInside(workspaceRoot, absolute)) {
    throw transactionError(`path escapes workspace root: ${candidate}`);
  }
  return { absolute, relative: relativePath };
}

async function inspectPath(workspaceRoot: string, path: NormalizedPath) {
  let current = workspaceRoot;
  for (const segment of path.relative.split(nodePath.sep)) {
    current = nodePath.join(current, segment);
    const entry = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) {
        return;
      }
      throw asTransactionError(
        wrapInspectError(error, logicalDiagnosticPath(workspaceRoot, current))
      );
    });
    if (entry === undefined) {
      return;
    }
    const isLink = entry.isSymbolicLink();
    if (isLink || (current !== path.absolute && !entry.isDirectory())) {
      const logicalPath = logicalDiagnosticPath(workspaceRoot, current);
      const kind = isLink ? "symbolic link" : "non-directory path";
      throw asTransactionError(new RepositoryMutationError(
        `refusing to traverse ${kind}: ${logicalPath}`,
        { logicalPath }
      ));
    }
    if (current === path.absolute) {
      return entry;
    }
  }
}

function assertMovableEntry(
  entry: NonNullable<Awaited<ReturnType<typeof inspectPath>>>,
  path: string
): void {
  if (!entry.isFile() && !entry.isDirectory()) {
    throw transactionError(`path is not a regular file or directory: ${path}`);
  }
}

function isCaseOnlyMove(move: NormalizedMove): boolean {
  return (
    move.from.relative !== move.to.relative &&
    sameCaseInsensitivePath(move.from.relative, move.to.relative)
  );
}

function sameCaseInsensitivePath(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function isWriteUnderMoveTarget(
  left: { readonly path: string; readonly role: string },
  right: { readonly path: string; readonly role: string }
): boolean {
  return (
    (left.role === "move-target" &&
      right.role === "write" &&
      isAncestorPath(left.path, right.path)) ||
    (right.role === "move-target" &&
      left.role === "write" &&
      isAncestorPath(right.path, left.path))
  );
}

function isDeleteUnderMoveTarget(
  left: { readonly path: string; readonly role: string },
  right: { readonly path: string; readonly role: string }
): boolean {
  return (
    (left.role === "move-target" &&
      right.role === "delete" &&
      isAncestorPath(left.path, right.path)) ||
    (right.role === "move-target" &&
      left.role === "delete" &&
      isAncestorPath(right.path, left.path))
  );
}

function isShapeTransitionCandidate(
  left: { readonly path: string; readonly role: string },
  right: { readonly path: string; readonly role: string }
): boolean {
  return (
    (left.role === "delete" && right.role === "write") ||
    (left.role === "write" && right.role === "delete")
  );
}

async function assertDirectoryReplacementIsCovered(
  workspaceRoot: string,
  directory: NormalizedPath,
  deletes: readonly NormalizedDelete[]
): Promise<void> {
  const deleteLeaves = new Set(
    deletes.map((plannedDelete) => plannedDelete.path.relative)
  );
  const deleteAncestors = new Set<string>();
  for (const leaf of deleteLeaves) {
    let ancestor = nodePath.dirname(leaf);
    while (
      ancestor !== directory.relative &&
      isAncestorPath(directory.relative, ancestor)
    ) {
      deleteAncestors.add(ancestor);
      ancestor = nodePath.dirname(ancestor);
    }
  }

  const inspectDirectory = async (absolute: string): Promise<void> => {
    const entries = (await readdir(absolute, { withFileTypes: true }))
      .toSorted((left, right) => compareStrings(left.name, right.name));
    for (const entry of entries) {
      const childAbsolute = nodePath.join(absolute, entry.name);
      const childRelative = nodePath.relative(workspaceRoot, childAbsolute);
      if (entry.isSymbolicLink()) {
        throw transactionError(
          `refusing to replace directory containing symbolic link: ${childRelative}`
        );
      }
      const coveredFile = entry.isFile() && deleteLeaves.has(childRelative);
      if (coveredFile) {
        continue;
      }
      if (entry.isDirectory() && deleteAncestors.has(childRelative)) {
        await inspectDirectory(childAbsolute);
        continue;
      }
      throw transactionError(
        `refusing to replace directory containing unmanaged entry: ${childRelative}`
      );
    }
  };

  await inspectDirectory(directory.absolute);
}

async function removeCreatedDirectoriesWithin(
  state: TransactionState,
  targetPath: string
): Promise<void> {
  for (const directory of [...state.createdDirectories].toReversed()) {
    if (!state.createdDirectories.includes(directory)) continue;
    if (isPathInside(targetPath, directory.path, { allowEqual: true })) {
      await removeOwnedCreatedDirectory(state, directory);
      const index = state.createdDirectories.indexOf(directory);
      if (index !== -1) state.createdDirectories.splice(index, 1);
    }
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
