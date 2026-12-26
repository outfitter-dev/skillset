import { readFile, rm, stat } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";

import { buildSkillsetResult, SkillsetBuildBlockedError } from "@skillset/core";
import { nextJsonlTimestampForPaths } from "@skillset/core/internal/change-ledger-write";
import { changeCheck, movedAwaySourceMoves, readPendingChangeEntries, type ChangeBump, type PendingChangeEntry } from "./change-entries";
import {
  withChangeLedgerMutation,
  type ChangeLedgerLockOptions,
  type ChangeLedgerMutation,
} from "./change-ledger-mutation";
import {
  clearUnfinishedReleaseBuild,
  markUnfinishedReleaseBuild,
  releaseBuildIsUnfinished,
} from "./release-build-marker";
import { resolveChangeReason, type ChangeReasonInput } from "./change-workflow";
import { detectWorkspaceOptions, SOURCE_HASH_SCHEMA } from "./change-status";
import { CliUsageError } from "./cli-output";
import { compareStrings, resolveInside } from "@skillset/core/internal/path";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import { publishAtomicFile } from "@skillset/core/internal/atomic-file-publication";
import { trackInterruptibleWork } from "@skillset/core/internal/workspace-transaction-interrupt";
import { readChangeLedger, type ChangeLedgerEvent, type ReleaseAppliedLedgerEvent } from "@skillset/core/internal/change-ledger";
import { listPendingLedgerEventFiles } from "@skillset/core/internal/pending-ledger-events";
import { readReleaseState, writeReleaseState } from "@skillset/core/internal/release-state";
import { latestSourceMoveCursor, sourceIdentityMappings } from "@skillset/core/internal/source-identity-mapping";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import {
  historicalRuleSelector,
  pluginIdForSelector,
  pluginScopeFromSourceUnit,
  sourceUnitSelector,
} from "@skillset/core/internal/source-unit-selector";
import type { BuildGraph, JsonRecord, ReleaseScopeState, ReleaseState, SkillsetOptions, SourcePlugin } from "@skillset/core/internal/types";
import { pluginVersion, rootVersion, skillVersion } from "@skillset/core/internal/versioning";
import { workspaceChangeFile } from "@skillset/core";

export type ReleaseSubcommand = "amend" | "apply" | "audit" | "plan";

export interface ReleaseEntryPlan {
  readonly bump: ChangeBump;
  readonly id: string;
  readonly ignored: boolean;
  readonly path: string;
  readonly reason: string;
  readonly ref: string;
  readonly scopes: readonly string[];
}

export interface ReleaseScopePlan {
  readonly bump: ChangeBump;
  readonly currentVersion: string;
  readonly entries: readonly string[];
  readonly nextVersion: string;
  readonly removed: boolean;
  readonly scope: string;
  readonly sourceHash?: string;
}

export interface ReleasePlanReport {
  readonly baselineScopes: readonly ReleaseScopePlan[];
  readonly entries: readonly ReleaseEntryPlan[];
  readonly ignoredEntries: readonly ReleaseEntryPlan[];
  readonly releaseId?: string;
  readonly scopes: readonly ReleaseScopePlan[];
}

export interface ReleaseApplyReport {
  readonly files: readonly string[];
  readonly plan: ReleasePlanReport;
  readonly renderedFiles: number;
}

export interface ReleaseApplyOptions extends SkillsetOptions {
  /** @internal Test seam after owned JSONL records are appended. */
  readonly afterAppend?: () => Promise<void>;
  /** @internal Test seam immediately before generated-output build. */
  readonly beforeBuild?: () => Promise<void>;
  /** @internal Test seam after each release record reaches the disk. */
  readonly afterRecord?: (record: ReleaseRecordStep) => Promise<void>;
  /** @internal Test seam before each file is put back after a failed apply. */
  readonly beforeRestore?: (path: string) => Promise<void>;
  /** @internal Test seam before each applied pending file is removed. */
  readonly beforePendingRemoval?: (path: string) => Promise<void>;
  readonly lock?: ChangeLedgerLockOptions;
}

/** The records one release writes, in order. */
export type ReleaseRecordStep = "ledger" | "history" | "state" | "releases";

export interface ReleaseAmendOptions extends SkillsetOptions {
  readonly lock?: ChangeLedgerLockOptions;
  readonly reason: ChangeReasonInput;
  readonly ref: string;
}

export interface ReleaseRecordView {
  readonly appliedAt?: string;
  readonly entries: readonly string[];
  readonly id: string;
  readonly notes?: string;
  readonly path: string;
  readonly ref: string;
  readonly scopes: readonly ReleaseRecordScope[];
}

export interface ReleaseAmendReport {
  readonly amendmentPath: string;
  readonly release: ReleaseRecordView;
}

export interface ReleaseRecordScope {
  readonly bump?: ChangeBump;
  readonly entries: readonly string[];
  readonly nextVersion?: string;
  readonly previousVersion?: string;
  readonly scope: string;
  readonly sourceHash?: string;
}

interface ReleaseScopeAccumulator {
  bump: ChangeBump;
  entries: Set<string>;
}

interface FileSnapshot {
  readonly content?: Uint8Array;
  /** Permission bits at snapshot time, so a restore does not reset them. */
  readonly mode?: number;
  readonly path: string;
}

const HISTORY_FILE = "history.jsonl";
const RELEASES_FILE = "releases.jsonl";
const RELEASE_AMENDMENTS_FILE = "release-amendments.jsonl";
const LEDGER_FILE = "ledger.jsonl";
const STATE_FILE = "state.json";
const MIN_REF_LENGTH = 6;
const BUMP_WEIGHT: Readonly<Record<ChangeBump, number>> = {
  none: 0,
  patch: 1,
  minor: 2,
  major: 3,
};

export async function planRelease(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<ReleasePlanReport> {
  const releaseOptions = await detectWorkspaceOptions(rootPath, options);
  const graph = await loadBuildGraph(rootPath, releaseOptions);
  const pending = await readPendingChangeEntries(rootPath, releaseOptions);
  if (pending.length === 0) return { baselineScopes: [], entries: [], ignoredEntries: [], scopes: [] };

  const check = await changeCheck(rootPath, releaseOptions);
  const events = await readChangeLedger(rootPath, releaseOptions);
  // A pending file whose id a recorded release already names was applied by
  // a run that ended before it could remove the file. It is not released a
  // second time, and its evidence is no longer checked against later source;
  // `applyRelease` only finishes that run's remaining steps.
  const released = releasedChangeIds(events);
  const releasedPaths = new Set(check.entries.flatMap((entry) => entry.id !== undefined && released.has(entry.id) ? [entry.path] : []));
  const errors = check.issues.filter((issue) => issue.severity === "error" && !(issue.path !== undefined && releasedPaths.has(issue.path)));
  if (errors.length > 0) {
    throw new Error(
      `skillset: release plan requires valid pending change entries\n` +
        errors.map((issue) => `${issue.path ?? "change"}: ${issue.code}: ${issue.message}`).join("\n")
    );
  }

  const sourceUnits = new Map(check.status.sourceUnits.map((unit) => [unit.id, unit]));
  const sourceChanges = new Map(check.status.sourceChanges.map((change) => [change.id, change]));
  const entries = check.entries.flatMap((entry) => releaseEntryPlan(entry)).filter((entry) => !released.has(entry.id));
  const activeEntries = entries.filter((entry) => !entry.ignored);
  const ignoredEntries = entries.filter((entry) => entry.ignored);
  const scopes = releaseScopePlans(graph, sourceUnits, sourceChanges, activeEntries, { bumpEntries: true, events });
  const baselineScopes = mergeScopePlans(
    releaseScopePlans(graph, sourceUnits, sourceChanges, ignoredEntries, { bumpEntries: false, events }),
    scopes
  );
  return {
    baselineScopes,
    entries,
    ignoredEntries,
    ...(scopes.length === 0 ? {} : { releaseId: releaseIdFor(scopes) }),
    scopes,
  };
}

export async function applyRelease(
  rootPath: string,
  options: ReleaseApplyOptions = {}
): Promise<ReleaseApplyReport> {
  const releaseOptions = await detectWorkspaceOptions(rootPath, options);
  // Interruptible work: a request to stop is honoured between steps, inside
  // the `try` below, so it takes the same restore path as any other failure.
  return withChangeLedgerMutation(rootPath, releaseOptions.sourceDir, options.lock, (mutation) => trackInterruptibleWork(undefined, async (checkInterrupt) => {
    const plan = await planRelease(rootPath, releaseOptions);
    // Without a pending change entry there is nothing to release or to
    // finish, and the change check, which needs a baseline, is not run.
    // The one exception is a run that ended during its build: the release is
    // recorded and only the generated output is behind.
    if ((await readPendingChangeEntries(rootPath, releaseOptions)).length === 0) {
      if (!(await releaseBuildIsUnfinished(rootPath, releaseOptions))) {
        return { files: [], plan, renderedFiles: 0 };
      }
      checkInterrupt();
      const build = await buildSkillsetResult(rootPath, releaseOptions);
      if (!build.ok) throw new SkillsetBuildBlockedError(build);
      await clearUnfinishedReleaseBuild(rootPath, releaseOptions);
      const { backupManifestPath, paths } = build.writes;
      const files = [...paths, ...(backupManifestPath === undefined ? [] : [backupManifestPath])];
      return { files: files.toSorted(compareStrings), plan, renderedFiles: build.data.length };
    }
    const pending = (await changeCheck(rootPath, releaseOptions)).entries;
    // Pending files the plan leaves out were applied by an earlier run that
    // ended before removing them. Its ledger event is the release; this run
    // writes whichever of the other records are missing, removes the files
    // and rebuilds.
    const planned = new Set(plan.entries.map((entry) => entry.id));
    const unapplied = pending.filter((entry) => entry.id !== undefined && planned.has(entry.id));
    if (pending.length === 0 || (plan.entries.length === 0 && unapplied.length === pending.length)) {
      return { files: [], plan, renderedFiles: 0 };
    }
    const unfinished = unfinishedReleases(await readChangeLedger(rootPath, releaseOptions), pending);
    const recordedReleases = new Set((await readReleaseRecords(rootPath, releaseOptions)).map((record) => record.id));
    const writesState = plan.baselineScopes.length > 0 || unfinished.length > 0;

    const pendingEventFiles = await listPendingLedgerEventFiles(rootPath, releaseOptions.sourceDir);
    const now = await nextJsonlTimestampForPaths([
      resolveInside(rootPath, workspaceChangeFile(releaseOptions.sourceDir, LEDGER_FILE)),
      resolveInside(rootPath, workspaceChangeFile(releaseOptions.sourceDir, HISTORY_FILE)),
      resolveInside(rootPath, workspaceChangeFile(releaseOptions.sourceDir, RELEASES_FILE)),
      ...pendingEventFiles.map((path) => resolveInside(rootPath, path)),
    ]);
    const files = new Set<string>();
    const statePath = workspaceChangeFile(releaseOptions.sourceDir, STATE_FILE);
    // Restored in this order. The pending files come first: once one is back,
    // a rerun knows that this release still has to be finished.
    const ownedFiles = [
      ...await Promise.all(pending.map((entry) => snapshotFile(rootPath, entry.path))),
      ...await Promise.all(pendingEventFiles.map((path) => snapshotFile(rootPath, path))),
      ...(writesState ? [await snapshotFile(rootPath, statePath)] : []),
    ];
    let renderedFiles = 0;
    try {
      checkInterrupt();
      // Fold pending event files into ledger.jsonl first, in fold order, so
      // release.applied follows the events it covers (ADR-0045).
      await foldPendingLedgerEvents(rootPath, releaseOptions.sourceDir, pendingEventFiles, files, mutation);
      // The ledger event comes first because it alone decides that the
      // release happened: it names the changes, versions and hashes the other
      // records repeat, so a run that ends after it can be finished from it.
      if (plan.baselineScopes.length > 0) {
        await appendReleaseAppliedLedgerEvent(rootPath, releaseOptions.sourceDir, plan, now, files, mutation);
      }
      await options.afterRecord?.("ledger");
      for (const release of unfinished) {
        await appendHistory(rootPath, releaseOptions.sourceDir, release.pending, release.event.createdAt, files, mutation);
      }
      await appendHistory(rootPath, releaseOptions.sourceDir, unapplied, now, files, mutation);
      await options.afterRecord?.("history");
      if (writesState) {
        const state = await readReleaseState(rootPath, releaseOptions);
        files.add(await writeReleaseState(rootPath, nextReleaseState(state, plan.baselineScopes, now), releaseOptions));
      }
      await options.afterRecord?.("state");
      for (const release of unfinished) {
        const { releaseId } = release.event.payload;
        if (recordedReleases.has(releaseId)) continue;
        await appendReleaseRecord(rootPath, releaseOptions.sourceDir, releaseRecordFromEvent(release), files, mutation);
      }
      if (plan.releaseId === undefined || !recordedReleases.has(plan.releaseId)) {
        await appendReleaseRecord(rootPath, releaseOptions.sourceDir, {
          appliedAt: now,
          entries: plan.entries.filter((entry) => !entry.ignored).map((entry) => entry.id).sort(compareStrings),
          id: plan.releaseId,
          scopes: plan.scopes,
        }, files, mutation);
      }
      await options.afterRecord?.("releases");

      await markUnfinishedReleaseBuild(rootPath, releaseOptions);
      // Every fallible source-side step runs before the build: the build
      // publishes generated output and must be the last step that can fail,
      // so a failure anywhere earlier restores state.json, the pending files,
      // and the owned records while generated output is still untouched.
      for (const entry of pending) {
        checkInterrupt();
        await options.beforePendingRemoval?.(entry.path);
        const absolutePath = resolveInside(rootPath, entry.path);
        await prepareRepositoryMutationPath(rootPath, absolutePath, {
          createParents: false,
          replacesLeaf: true,
        });
        await rm(absolutePath, { force: true });
        files.add(entry.path);
      }

      await mutation.assertOwned();
      await options.afterAppend?.();
      await mutation.assertOwned();
      await options.beforeBuild?.();
      checkInterrupt();
      const build = await buildSkillsetResult(rootPath, releaseOptions);
      if (!build.ok) throw new SkillsetBuildBlockedError(build);
      renderedFiles = build.data.length;
      for (const path of build.writes.paths) files.add(path);
      if (build.writes.backupManifestPath !== undefined) {
        files.add(build.writes.backupManifestPath);
      }
      await clearUnfinishedReleaseBuild(rootPath, releaseOptions);
    } catch (error) {
      // The marker stays until the pending files are back: until then it is
      // all that tells a rerun about the missing build.
      const restoreFailures: string[] = [];
      for (const snapshot of ownedFiles) {
        try {
          await options.beforeRestore?.(snapshot.path);
          await restoreFile(rootPath, snapshot);
        } catch (restoreError) {
          restoreFailures.push(`${snapshot.path}: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
        }
      }
      if (restoreFailures.length === 0) {
        await clearUnfinishedReleaseBuild(rootPath, releaseOptions);
      } else {
        throw new Error(
          `skillset: release apply failed and restore failed for ${restoreFailures.join("; ")}; original error: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        );
      }
      throw error;
    }

    return { files: [...files].sort(compareStrings), plan, renderedFiles };
  }));
}

export async function amendReleaseRecord(
  rootPath: string,
  options: ReleaseAmendOptions
): Promise<ReleaseAmendReport> {
  const storageOptions = await detectWorkspaceOptions(rootPath, options);
  // Read the reason (possibly from stdin) before taking the writer lock.
  const notes = await resolveChangeReason(rootPath, options.reason);
  return withChangeLedgerMutation(rootPath, storageOptions.sourceDir, options.lock, async (mutation) => {
    const records = await readReleaseRecords(rootPath, storageOptions);
    const amendments = await readReleaseAmendments(rootPath, storageOptions);
    const release = releaseView(resolveReleaseRef(records, options.ref), releaseRefIndex(records), amendments);
    const amendmentPath = workspaceChangeFile(storageOptions.sourceDir, RELEASE_AMENDMENTS_FILE);
    const now = await nextJsonlTimestampForPaths([resolveInside(rootPath, amendmentPath)]);
    await mutation.appendJsonl(amendmentPath, [{
      amendedAt: now,
      id: release.id,
      notes,
      ...(release.notes === undefined ? {} : { previousNotes: release.notes }),
      source: release.path,
    }]);
    const updatedAmendments = await readReleaseAmendments(rootPath, storageOptions);
    return {
      amendmentPath,
      release: releaseView(resolveReleaseRef(records, release.id), releaseRefIndex(records), updatedAmendments),
    };
  });
}

function releasedChangeIds(events: readonly ChangeLedgerEvent[]): ReadonlySet<string> {
  return new Set(events.flatMap((event) => event.type === "release.applied" ? event.payload.changeIds : []));
}

interface UnfinishedRelease {
  readonly event: ReleaseAppliedLedgerEvent;
  /** The release's changes whose pending files are still there. */
  readonly pending: readonly PendingChangeEntry[];
}

/** Releases the ledger records whose run ended before it removed every pending file. */
function unfinishedReleases(
  events: readonly ChangeLedgerEvent[],
  pending: readonly PendingChangeEntry[]
): readonly UnfinishedRelease[] {
  return events.flatMap((event) => {
    if (event.type !== "release.applied") return [];
    const changeIds = new Set(event.payload.changeIds);
    const left = pending.filter((entry) => entry.id !== undefined && changeIds.has(entry.id));
    return left.length === 0 ? [] : [{ event, pending: left }];
  });
}

/**
 * The record a release would have written, read back from its ledger event.
 * Pending files are removed only after the record exists, so a release that
 * lacks one still has all of them and they say which changes were ignored.
 */
function releaseRecordFromEvent({ event, pending }: UnfinishedRelease): NewReleaseRecord {
  const ignored = new Set(pending.flatMap((entry) => entry.ignored && entry.id !== undefined ? [entry.id] : []));
  const entries = event.payload.changeIds.filter((id) => !ignored.has(id));
  return {
    appliedAt: event.createdAt,
    entries,
    id: event.payload.releaseId,
    scopes: event.payload.scopes
      .filter((scope) => scope.changeIds.some((id) => !ignored.has(id)))
      .map((scope) => ({
        bump: scope.bump ?? "none",
        currentVersion: scope.previousVersion ?? scope.version,
        entries: scope.changeIds,
        nextVersion: scope.version,
        scope: scope.selector,
        ...(scope.sourceHash === undefined ? {} : { sourceHash: scope.sourceHash }),
      })),
  };
}

function releaseEntryPlan(entry: PendingChangeEntry): readonly ReleaseEntryPlan[] {
  if (entry.id === undefined || entry.bump === undefined) return [];
  return [{
    bump: entry.bump,
    id: entry.id,
    ignored: entry.ignored,
    path: entry.path,
    reason: entry.reason,
    ref: `@${entry.id.slice(0, 6)}`,
    scopes: entry.scopes.map(sourceUnitSelector),
  }];
}

function releaseScopePlans(
  graph: BuildGraph,
  sourceUnits: ReadonlyMap<string, { readonly hash: string }>,
  sourceChanges: ReadonlyMap<string, { readonly baselineHash?: string; readonly currentHash?: string; readonly id: string; readonly status: string }>,
  entries: readonly ReleaseEntryPlan[],
  options: { readonly bumpEntries: boolean; readonly events: readonly ChangeLedgerEvent[] }
): readonly ReleaseScopePlan[] {
  const accumulators = new Map<string, ReleaseScopeAccumulator>();
  // Replay moved the old selector's release state to its destination, so a
  // retired selector reads its version from where the unit lives now.
  const versionScopes = new Map<string, string>();
  for (const entry of entries) {
    // A reason that follows a move also retires the moved-away selector.
    const movedAway = movedAwaySourceMoves([...sourceChanges.values()], entry.scopes, options.events);
    for (const move of movedAway) versionScopes.set(move.change.id, move.to);
    for (const scope of [...entry.scopes, ...movedAway.map((move) => move.change.id)]) {
      addScope(accumulators, scope, entry, options);
      const aggregate = aggregateScope(scope);
      if (aggregate !== undefined && aggregate !== scope) addScope(accumulators, aggregate, entry, options);
    }
  }

  return [...accumulators.entries()]
    .map(([scope, item]): ReleaseScopePlan => {
      const currentVersion = versionForScope(graph, versionScopes.get(scope) ?? scope);
      const nextVersion = bumpVersion(currentVersion, item.bump);
      const change = sourceChanges.get(scope);
      const sourceHash = sourceUnits.get(scope)?.hash ?? change?.currentHash ?? change?.baselineHash;
      const removed = change?.status === "removed";
      return {
        bump: item.bump,
        currentVersion,
        entries: [...item.entries].sort(compareStrings),
        nextVersion,
        removed,
        scope,
        ...(removed || sourceHash === undefined ? {} : { sourceHash }),
      };
    })
    .sort((left, right) => compareStrings(left.scope, right.scope));
}

function addScope(
  accumulators: Map<string, ReleaseScopeAccumulator>,
  scope: string,
  entry: ReleaseEntryPlan,
  options: { readonly bumpEntries: boolean }
): void {
  const bump = options.bumpEntries ? entry.bump : "none";
  const current = accumulators.get(scope);
  if (current === undefined) {
    accumulators.set(scope, { bump, entries: new Set([entry.id]) });
    return;
  }
  current.bump = maxBump(current.bump, bump);
  current.entries.add(entry.id);
}

function mergeScopePlans(
  left: readonly ReleaseScopePlan[],
  right: readonly ReleaseScopePlan[]
): readonly ReleaseScopePlan[] {
  const scopes = new Map<string, ReleaseScopePlan>();
  for (const scope of left) scopes.set(scope.scope, scope);
  for (const scope of right) scopes.set(scope.scope, scope);
  return [...scopes.values()].sort((a, b) => compareStrings(a.scope, b.scope));
}

function aggregateScope(scope: string): string | undefined {
  return pluginScopeFromSourceUnit(scope);
}

function maxBump(left: ChangeBump, right: ChangeBump): ChangeBump {
  return BUMP_WEIGHT[right] > BUMP_WEIGHT[left] ? right : left;
}

function bumpVersion(version: string, bump: ChangeBump): string {
  const match = version.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(.*)$/);
  if (match === null || bump === "none") return version;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function versionForScope(graph: BuildGraph, scope: string): string {
  const selector = sourceUnitSelector(scope);
  const releaseScope = graph.releaseState.scopes[selector];
  const releasedVersion = releaseScope?.removed === true ? undefined : releaseScope?.version;
  if (releasedVersion !== undefined) return releasedVersion;
  if (selector === "config:root") return rootVersion(graph);
  if (selector.startsWith("skill:")) {
    const skill = graph.standaloneSkills.find((item) => item.id === selector.slice("skill:".length));
    if (skill !== undefined) return skillVersion(graph, undefined, skill);
  }
  if (selector.startsWith("plugin:")) {
    const plugin = pluginForScope(graph, selector);
    if (plugin !== undefined) return pluginVersion(graph, plugin);
  }
  const pluginSkill = selector.match(/^plugin\.([^.]+)\.skill:(.+)$/);
  if (pluginSkill !== null) {
    const [, pluginId, skillId] = pluginSkill;
    const plugin = pluginId === undefined ? undefined : graph.plugins.find((item) => item.id === pluginId);
    const skill = plugin?.skills.find((item) => item.id === skillId);
    if (plugin !== undefined && skill !== undefined) return skillVersion(graph, plugin, skill);
  }
  const pluginId = pluginIdForSelector(selector);
  if (pluginId !== undefined) {
    const plugin = graph.plugins.find((item) => item.id === pluginId);
    if (plugin !== undefined) return pluginVersion(graph, plugin);
  }
  return rootVersion(graph);
}

function pluginForScope(graph: BuildGraph, scope: string): SourcePlugin | undefined {
  const pluginId = pluginIdForSelector(scope);
  return pluginId === undefined ? undefined : graph.plugins.find((plugin) => plugin.id === pluginId);
}

function nextReleaseState(
  state: ReleaseState,
  scopesToWrite: readonly ReleaseScopePlan[],
  updatedAt: string
): ReleaseState {
  const scopes: Record<string, ReleaseScopeState> = { ...state.scopes };
  for (const scope of scopesToWrite) {
    scopes[sourceUnitSelector(scope.scope)] = {
      ...(scope.removed ? { removed: true } : {}),
      ...(scope.sourceHash === undefined ? {} : { sourceHash: scope.sourceHash }),
      updatedAt,
      version: scope.nextVersion,
    };
  }
  return { scopes };
}

async function appendHistory(
  rootPath: string,
  sourceDir: string | undefined,
  entries: readonly PendingChangeEntry[],
  appliedAt: string,
  files: Set<string>,
  mutation: ChangeLedgerMutation
): Promise<void> {
  const relativePath = workspaceChangeFile(sourceDir, HISTORY_FILE);
  // A run that ended early may have written some of these already.
  const written = await recordIds(resolveInside(rootPath, relativePath));
  const sourceMoveCursor = latestSourceMoveCursor(sourceIdentityMappings(await readChangeLedger(rootPath, sourceDir === undefined ? {} : { sourceDir })));
  const records = entries.flatMap((entry) => entry.id === undefined || entry.bump === undefined || written.has(entry.id) ? [] : [{
    appliedAt,
    sourceMoveCursor,
    bump: entry.bump,
    ...(entry.group === undefined ? {} : { group: groupJson(entry.group) }),
    id: entry.id,
    ...(entry.ignored ? { ignored: true } : {}),
    reason: entry.reason,
    scopes: [...entry.scopes],
    evidence: historyEvidence(entry),
  }]);
  if (records.length === 0) return;
  await mutation.appendJsonl(relativePath, records);
  files.add(relativePath);
}

interface NewReleaseRecord {
  readonly appliedAt: string;
  readonly entries: readonly string[];
  readonly id: string | undefined;
  readonly scopes: readonly Omit<ReleaseScopePlan, "removed">[];
}

async function appendReleaseRecord(
  rootPath: string,
  sourceDir: string | undefined,
  release: NewReleaseRecord,
  files: Set<string>,
  mutation: ChangeLedgerMutation
): Promise<void> {
  if (release.scopes.length === 0) return;
  const relativePath = workspaceChangeFile(sourceDir, RELEASES_FILE);
  await mutation.appendJsonl(relativePath, [{
    appliedAt: release.appliedAt,
    baseline: { hashSchema: SOURCE_HASH_SCHEMA, kind: "source-hashes" },
    entries: release.entries,
    id: release.id,
    scopes: release.scopes.map((scope) => ({
      bump: scope.bump,
      entries: [...scope.entries],
      nextVersion: scope.nextVersion,
      previousVersion: scope.currentVersion,
      scope: scope.scope,
      ...(scope.sourceHash === undefined ? {} : { sourceHash: scope.sourceHash }),
    })),
  }]);
  files.add(relativePath);
}

async function foldPendingLedgerEvents(
  rootPath: string,
  sourceDir: string | undefined,
  pendingEventFiles: readonly string[],
  files: Set<string>,
  mutation: ChangeLedgerMutation
): Promise<void> {
  if (pendingEventFiles.length === 0) return;
  const ledgerPath = workspaceChangeFile(sourceDir, LEDGER_FILE);
  // An event file a run folded but ended before removing is not folded again.
  const folded = await recordIds(resolveInside(rootPath, ledgerPath));
  for (const path of pendingEventFiles) {
    const records = (await readFile(resolveInside(rootPath, path), "utf8"))
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as object)
      .filter((record) => !("id" in record && typeof record.id === "string" && folded.has(record.id)));
    if (records.length > 0) await mutation.appendJsonl(ledgerPath, records);
  }
  files.add(ledgerPath);
  for (const path of pendingEventFiles) {
    const absolutePath = resolveInside(rootPath, path);
    await prepareRepositoryMutationPath(rootPath, absolutePath, {
      createParents: false,
      replacesLeaf: true,
    });
    await rm(absolutePath, { force: true });
    files.add(path);
  }
}

/** The ids of every record in a JSONL file; none when the file is missing. */
async function recordIds(filePath: string): Promise<ReadonlySet<string>> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return new Set();
    throw error;
  }
  const ids = new Set<string>();
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    const record: unknown = JSON.parse(line);
    if (typeof record === "object" && record !== null && "id" in record && typeof record.id === "string") ids.add(record.id);
  }
  return ids;
}

async function appendReleaseAppliedLedgerEvent(
  rootPath: string,
  sourceDir: string | undefined,
  plan: ReleasePlanReport,
  appliedAt: string,
  files: Set<string>,
  mutation: ChangeLedgerMutation
): Promise<void> {
  const relativePath = workspaceChangeFile(sourceDir, LEDGER_FILE);
  const releaseId = plan.releaseId ?? releaseIdFor(plan.baselineScopes);
  await mutation.appendJsonl(relativePath, [{
    createdAt: appliedAt,
    id: ledgerEventId("release.applied", releaseId),
    payload: {
      changeIds: plan.entries.map((entry) => entry.id).sort(compareStrings),
      releaseId,
      scopes: ledgerReleaseScopes(plan.baselineScopes),
      sourceUnits: ledgerSourceUnits(plan.baselineScopes),
    },
    schemaVersion: 1,
    type: "release.applied",
  }]);
  files.add(relativePath);
}

function ledgerReleaseScopes(scopes: readonly ReleaseScopePlan[]): readonly JsonRecord[] {
  return scopes.map((scope) => ({
    bump: scope.bump,
    changeIds: [...scope.entries].sort(compareStrings),
    hashSchema: SOURCE_HASH_SCHEMA,
    previousVersion: scope.currentVersion,
    ...(scope.removed ? { removed: true } : {}),
    selector: sourceUnitSelector(scope.scope),
    ...(scope.sourceHash === undefined ? {} : { sourceHash: scope.sourceHash }),
    version: scope.nextVersion,
  }));
}

function ledgerSourceUnits(scopes: readonly ReleaseScopePlan[]): readonly JsonRecord[] {
  return scopes.map((scope) => ({
    hashSchema: SOURCE_HASH_SCHEMA,
    selector: sourceUnitSelector(scope.scope),
    ...(scope.sourceHash === undefined ? {} : { sourceHash: scope.sourceHash }),
  }));
}

function ledgerEventId(type: string, releaseId: string): string {
  const hash = createHash("sha256");
  hash.update(type);
  hash.update("\0");
  hash.update(releaseId);
  hash.update("\0");
  hash.update(String(Date.now()));
  hash.update("\0");
  hash.update(randomBytes(16));
  return `evt-${hash.digest("hex").slice(0, 16)}`;
}

async function snapshotFile(rootPath: string, path: string): Promise<FileSnapshot> {
  const absolutePath = resolveInside(rootPath, path);
  if (!(await exists(absolutePath))) return { path };
  const { mode } = await stat(absolutePath);
  return { content: await readFile(absolutePath), mode: mode & 0o777, path };
}

async function restoreFile(rootPath: string, snapshot: FileSnapshot): Promise<void> {
  const absolutePath = resolveInside(rootPath, snapshot.path);
  if (snapshot.content === undefined) {
    await prepareRepositoryMutationPath(rootPath, absolutePath, {
      createParents: false,
      replacesLeaf: true,
    });
    await rm(absolutePath, { force: true });
    return;
  }
  await prepareRepositoryMutationPath(rootPath, absolutePath, { replacesLeaf: true });
  await publishAtomicFile(absolutePath, snapshot.content, {
    ...(snapshot.mode === undefined ? {} : { mode: snapshot.mode }),
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function historyEvidence(entry: PendingChangeEntry): readonly JsonRecord[] {
  const evidence: JsonRecord[] = [];
  for (const scope of entry.scopes) {
    const selector = sourceUnitSelector(scope);
    for (const sourceHash of entry.sourceHashes.get(selector) ?? entry.sourceHashes.get(scope) ?? []) {
      evidence.push({ scope: selector, sourceHash });
    }
  }
  return evidence;
}

function groupJson(group: NonNullable<PendingChangeEntry["group"]>): JsonRecord {
  return {
    id: group.id,
    ...(group.provider === undefined ? {} : { provider: group.provider }),
  };
}

function releaseIdFor(scopes: readonly ReleaseScopePlan[]): string {
  const hash = createHash("sha256");
  hash.update("skillset-release-v1\0");
  for (const scope of scopes) {
    hash.update(scope.scope);
    hash.update("\0");
    hash.update(scope.nextVersion);
    hash.update("\0");
    hash.update(scope.entries.join("\0"));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

interface ReleaseRecord {
  readonly appliedAt?: string;
  readonly entries: readonly string[];
  readonly id: string;
  readonly path: string;
  readonly scopes: readonly ReleaseRecordScope[];
}

interface ReleaseAmendmentRecord {
  readonly amendedAt?: string;
  readonly id: string;
  readonly notes: string;
}

async function readReleaseRecords(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<readonly ReleaseRecord[]> {
  const path = workspaceChangeFile(options.sourceDir, RELEASES_FILE);
  const absolutePath = resolveInside(rootPath, path);
  if (!(await exists(absolutePath))) return [];
  const records: ReleaseRecord[] = [];
  const lines = (await readFile(absolutePath, "utf8")).split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    const parsed = parseJsonLine(line, `${path}:${index + 1}`);
    const id = readStringField(parsed, "id", `${path}:${index + 1}`);
    const entries = readStringArrayField(parsed, "entries", `${path}:${index + 1}`);
    const scopes = readReleaseScopeArray(parsed, `${path}:${index + 1}`);
    records.push({
      ...(typeof parsed.appliedAt === "string" ? { appliedAt: parsed.appliedAt } : {}),
      entries,
      id,
      path,
      scopes,
    });
  }
  return records;
}

async function readReleaseAmendments(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<ReadonlyMap<string, ReleaseAmendmentRecord>> {
  const path = workspaceChangeFile(options.sourceDir, RELEASE_AMENDMENTS_FILE);
  const absolutePath = resolveInside(rootPath, path);
  if (!(await exists(absolutePath))) return new Map();
  const amendments = new Map<string, ReleaseAmendmentRecord>();
  const lines = (await readFile(absolutePath, "utf8")).split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    const parsed = parseJsonLine(line, `${path}:${index + 1}`);
    const id = readStringField(parsed, "id", `${path}:${index + 1}`);
    const notes = readStringField(parsed, "notes", `${path}:${index + 1}`);
    amendments.set(id, {
      ...(typeof parsed.amendedAt === "string" ? { amendedAt: parsed.amendedAt } : {}),
      id,
      notes,
    });
  }
  return amendments;
}

function resolveReleaseRef(records: readonly ReleaseRecord[], ref: string): ReleaseRecord {
  const normalized = ref.startsWith("@") ? ref.slice(1) : ref;
  if (normalized.length < MIN_REF_LENGTH) {
    throw new CliUsageError(`skillset: release ref ${ref} must include at least ${MIN_REF_LENGTH} characters`);
  }
  const matches = records.filter((record) => record.id === normalized || record.id.startsWith(normalized));
  if (matches.length === 0) throw new Error(`skillset: unknown release ref ${ref}`);
  if (matches.length > 1) {
    throw new Error(`skillset: ambiguous release ref ${ref}; matches ${matches.map((record) => `@${record.id.slice(0, MIN_REF_LENGTH)}`).join(", ")}`);
  }
  const [record] = matches;
  if (record === undefined) throw new Error(`skillset: unknown release ref ${ref}`);
  return record;
}

function releaseRefIndex(records: readonly ReleaseRecord[]): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  for (const record of records) refs.set(record.id, `@${record.id.slice(0, MIN_REF_LENGTH)}`);
  return refs;
}

function releaseView(
  record: ReleaseRecord,
  refs: ReadonlyMap<string, string>,
  amendments: ReadonlyMap<string, ReleaseAmendmentRecord>
): ReleaseRecordView {
  const notes = amendments.get(record.id)?.notes;
  return {
    ...(record.appliedAt === undefined ? {} : { appliedAt: record.appliedAt }),
    entries: record.entries,
    id: record.id,
    ...(notes === undefined ? {} : { notes }),
    path: record.path,
    ref: refs.get(record.id) ?? `@${record.id}`,
    scopes: record.scopes,
  };
}

function readReleaseScopeArray(record: JsonRecord, location: string): readonly ReleaseRecordScope[] {
  if (!Array.isArray(record.scopes)) throw new Error(`skillset: release record ${location} scopes must be an array`);
  return record.scopes.map((item, index): ReleaseRecordScope => {
    const scopeLocation = `${location}.scopes[${index}]`;
    if (!isRecord(item)) throw new Error(`skillset: release record ${scopeLocation} must be an object`);
    const recordedScope = readStringField(item, "scope", scopeLocation);
    // Release records are append-only; rule scopes recorded before ADR-0039 are translated on read.
    const scope = historicalRuleSelector(recordedScope) ?? recordedScope;
    return {
      ...(isChangeBump(item.bump) ? { bump: item.bump } : {}),
      entries: Array.isArray(item.entries) ? item.entries.filter((entry): entry is string => typeof entry === "string") : [],
      ...(typeof item.nextVersion === "string" ? { nextVersion: item.nextVersion } : {}),
      ...(typeof item.previousVersion === "string" ? { previousVersion: item.previousVersion } : {}),
      scope,
      ...(typeof item.sourceHash === "string" ? { sourceHash: item.sourceHash } : {}),
    };
  });
}

function readStringArrayField(record: JsonRecord, field: string, location: string): readonly string[] {
  const value = record[field];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`skillset: release record ${location} ${field} must be an array of strings`);
  }
  return value.map((item) => String(item));
}

function readStringField(record: JsonRecord, field: string, location: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`skillset: release record ${location} ${field} must be a string`);
  }
  return value;
}

function parseJsonLine(line: string, location: string): JsonRecord {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (isRecord(parsed)) return parsed;
  } catch {
    // Throw the uniform error below.
  }
  throw new Error(`skillset: invalid release JSON in ${location}`);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChangeBump(value: unknown): value is ChangeBump {
  return value === "major" || value === "minor" || value === "patch" || value === "none";
}
