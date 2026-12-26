/* eslint-disable no-await-in-loop -- Recovery reads the workspace in the transaction's own strict order. */

import type { Stats } from "node:fs";
import { open, readdir, readFile, rm } from "node:fs/promises";
import nodePath from "node:path";

import { compareStrings, isPathInside } from "./path";
import { dropFinishedCopyRecords, isInterruptedCopy } from "./workspace-transaction-copy-record";
import {
  JOURNAL_STAGED_FILE,
  journalMarkerExists,
  lstatOptional,
  readJournalAppends,
  sha256Hex,
  wasPreimageReturned,
  WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX,
  type JournalAppendRecord,
  type WorkspaceTransactionJournalManifest,
} from "./workspace-transaction-journal";
import { entriesHaveSameContent } from "./workspace-transaction-leftover";

/**
 * What an interrupted transaction had done, read back from the disk.
 *
 * Nothing here trusts a progress counter: each operation is judged by the
 * entries that exist now, so recovery gives the same answer when it is itself
 * interrupted and run again. Indexes refer to the manifest's arrays.
 */
export interface InterruptedJournalAssessment {
  readonly appliedAppends: readonly JournalAppendRecord[];
  /** Copies installed at their destination. */
  readonly appliedCopies: readonly number[];
  /** Moves whose entry left the journal, with the path that holds it now. */
  readonly appliedMoves: readonly { readonly currentPath: string; readonly index: number }[];
  /** Writes installed at their target with the transaction's own bytes. */
  readonly appliedWrites: readonly number[];
  readonly caseStagingDirectories: readonly string[];
  /**
   * Installed copies that no longer match their source: someone edited one of
   * the two since. The copy may hold the only version of that work.
   */
  readonly changedCopies: readonly number[];
  readonly createdDirectories: readonly { readonly identity: Stats; readonly path: string }[];
  /** Preimages still held in the journal. */
  readonly heldPreimages: readonly number[];
  /** Writes whose target was set aside as a late preimage that is still held. */
  readonly latePreimages: readonly number[];
  /** Copies still held in the journal. */
  readonly stagedCopies: readonly number[];
}

export async function assessInterruptedJournal(
  workspaceRoot: string,
  journalPath: string,
  manifest: WorkspaceTransactionJournalManifest
): Promise<InterruptedJournalAssessment> {
  const resolve = (relative: string): string => {
    const absolute = nodePath.resolve(workspaceRoot, relative);
    if (!isPathInside(workspaceRoot, absolute)) {
      throw new Error(
        `skillset: workspace transaction journal names a path outside the workspace: ${relative}`
      );
    }
    return absolute;
  };
  const inspect = (relative: string): Promise<Stats | undefined> =>
    inspectWorkspaceEntry(workspaceRoot, resolve(relative));
  // The entry at a workspace path is the journal's own when it is a second
  // link to the held file or the recorded, unfinished copy of it.
  const isOwnInstall = async (heldPath: string, held: Stats, target: Stats, relative: string) =>
    sameFile(held, target) ||
    (held.isFile() && (await isInterruptedCopy(journalPath, heldPath, resolve(relative), target)));
  await dropFinishedCopyRecords(journalPath);
  // Apply phases start only after every preimage and copy is in the journal.
  const staged = await journalMarkerExists(journalPath, JOURNAL_STAGED_FILE);

  const appliedWrites: number[] = [];
  const latePreimages: number[] = [];
  for (const [index, write] of manifest.writes.entries()) {
    const stagingPath = nodePath.join(journalPath, "writes", write.name);
    const latePath = nodePath.join(journalPath, "late-preimages", write.name);
    const targetPath = resolve(write.path);
    let target = await inspect(write.path);
    let late = await lstatOptional(latePath);
    if (late !== undefined && target !== undefined && sameFile(late, target)) {
      // An earlier rollback restored the late preimage and stopped before
      // dropping the journal's link to it.
      await rm(latePath);
      late = undefined;
    }
    if (
      late !== undefined &&
      target !== undefined &&
      (await isInterruptedCopy(journalPath, latePath, targetPath, target))
    ) {
      await rm(targetPath);
      target = undefined;
    }
    const staging = await lstatOptional(stagingPath);
    if (staging !== undefined && target?.isFile() === true) {
      if (await isOwnInstall(stagingPath, staging, target, write.path)) {
        // The install stopped between taking the target and releasing the
        // staged file. While the two are one file an edit of the target shows
        // in both, so only unchanged bytes are the transaction's to remove.
        const edited =
          sameFile(staging, target) && sha256Hex(await readFile(stagingPath)) !== write.sha256;
        await rm(edited ? stagingPath : targetPath);
        if (!edited) target = undefined;
      }
    } else if (
      staged &&
      staging === undefined &&
      target?.isFile() === true &&
      (!write.replacesInstalledEntry || late !== undefined) &&
      sha256Hex(await readFile(targetPath)) === write.sha256
    ) {
      appliedWrites.push(index);
    }
    if (late !== undefined) latePreimages.push(index);
  }

  const preimageIndexByPath = new Map(
    manifest.preimages.map((preimage, index) => [preimage.path, index] as const)
  );
  const moveCandidates: {
    currentPath: string;
    index: number;
    preimageIndex: number;
    /** The journal still holds a part of this move, so it was applied. */
    proven: boolean;
    target: Stats | undefined;
  }[] = [];
  const caseStagingDirectories: string[] = [];
  for (const [index, move] of manifest.moves.entries()) {
    const preimageIndex = preimageIndexByPath.get(move.from);
    const preimage = preimageIndex === undefined ? undefined : manifest.preimages[preimageIndex];
    if (preimageIndex === undefined || preimage === undefined) {
      throw new Error(
        `skillset: workspace transaction journal has no preimage for moved path: ${move.from}`
      );
    }
    const preimagePath = nodePath.join(journalPath, "preimages", preimage.name);
    const targetPath = resolve(move.to);
    const held = await lstatOptional(preimagePath);
    const target = await inspect(move.to);
    let currentPath: string | undefined;
    if (move.caseOnly) {
      // The install stopped between taking the new name and releasing the
      // entry in the staging directory, which still holds the whole file.
      for (const directory of await listCaseStagingDirectories(nodePath.dirname(targetPath))) {
        caseStagingDirectories.push(directory);
        const stagedEntry = nodePath.join(directory, nodePath.basename(targetPath));
        const stagedHeld = await lstatOptional(stagedEntry);
        if (stagedHeld === undefined) continue;
        currentPath = stagedEntry;
        if (target !== undefined && (await isOwnInstall(stagedEntry, stagedHeld, target, move.to))) {
          await rm(targetPath);
        }
      }
    }
    if (held !== undefined) {
      if (target !== undefined && (await isOwnInstall(preimagePath, held, target, move.to))) {
        await rm(targetPath);
      }
      continue;
    }
    if (!staged) continue;
    // The source left the journal and is back at its own path. Whatever is at
    // the new path since then is not the moved entry.
    if (await wasPreimageReturned(journalPath, preimage.name)) continue;
    // A write that replaces the moved file itself sets that file aside first.
    // The rollback puts it back at the new path before it undoes the move.
    const setAside = latePreimages.some((late) => manifest.writes[late]?.path === move.to);
    const proven = currentPath !== undefined || setAside;
    currentPath ??= target === undefined && !setAside ? undefined : targetPath;
    if (currentPath === undefined) continue;
    moveCandidates.push({ currentPath, index, preimageIndex, proven, target });
  }
  const appliedMoves: { currentPath: string; index: number }[] = [];
  const undoneByMove = new Set<number>();
  for (const { currentPath, index, preimageIndex, proven, target } of moveCandidates) {
    const from = manifest.moves[index]?.from;
    if (from === undefined) continue;
    // An entry at the old path that this transaction did not put there means
    // someone returned the original by hand. The entry at the new path is then
    // theirs, so it is left alone. Where names ignore case, the moved entry
    // itself also answers to its old name.
    const source = await inspect(from);
    if (
      !proven &&
      source !== undefined &&
      !(target !== undefined && sameFile(source, target)) &&
      !moveCandidates.some((other) => other.index !== index && manifest.moves[other.index]?.to === from)
    ) {
      continue;
    }
    appliedMoves.push({ currentPath, index });
    undoneByMove.add(preimageIndex);
  }

  const appliedCopies: number[] = [];
  const changedCopies: number[] = [];
  const stagedCopies: number[] = [];
  for (const [index, copy] of manifest.copies.entries()) {
    const stagingPath = nodePath.join(journalPath, "copies", copy.name);
    const staging = await lstatOptional(stagingPath);
    const target = await inspect(copy.to);
    if (staging !== undefined) {
      if (target !== undefined && (await isOwnInstall(stagingPath, staging, target, copy.to))) {
        // One file under two names: an edit of the copy shows in both.
        if (sameFile(staging, target) && !(await entriesHaveSameContent(resolve(copy.from), stagingPath))) {
          await rm(stagingPath);
          changedCopies.push(index);
          continue;
        }
        await rm(resolve(copy.to));
      }
      stagedCopies.push(index);
    } else if (staged && target !== undefined) {
      const same = await entriesHaveSameContent(resolve(copy.from), resolve(copy.to));
      (same ? appliedCopies : changedCopies).push(index);
    }
  }

  const heldPreimages: number[] = [];
  for (const [index, preimage] of manifest.preimages.entries()) {
    const preimagePath = nodePath.join(journalPath, "preimages", preimage.name);
    const held = await lstatOptional(preimagePath);
    if (held === undefined) {
      if (undoneByMove.has(index)) heldPreimages.push(index);
      continue;
    }
    const original = await inspect(preimage.path);
    if (original !== undefined && held.isFile() && sameFile(held, original)) {
      // An earlier rollback put this entry back and stopped before dropping
      // the journal's link to it.
      await rm(preimagePath);
      continue;
    }
    if (
      original !== undefined &&
      held.isFile() &&
      (await isInterruptedCopy(journalPath, preimagePath, resolve(preimage.path), original))
    ) {
      await rm(resolve(preimage.path));
    }
    heldPreimages.push(index);
  }

  const appliedAppends: JournalAppendRecord[] = [];
  for (const append of await readJournalAppends(journalPath)) {
    if (await appendIsPresent(resolve(append.path), append)) appliedAppends.push(append);
  }

  const createdDirectories: { identity: Stats; path: string }[] = [];
  for (const candidate of manifest.createdDirectoryCandidates) {
    const identity = await inspect(candidate).catch(() => undefined);
    if (identity?.isDirectory() === true) {
      createdDirectories.push({ identity, path: resolve(candidate) });
    }
  }

  return {
    appliedAppends,
    appliedCopies,
    appliedMoves,
    appliedWrites,
    caseStagingDirectories: [...new Set(caseStagingDirectories)],
    changedCopies,
    createdDirectories,
    heldPreimages,
    latePreimages,
    stagedCopies,
  };
}

/** The case-only staging directories a finished or interrupted move left beside its target. */
export async function listCaseStagingDirectories(parent: string): Promise<readonly string[]> {
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith(WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX)
    )
    .map((entry) => nodePath.join(parent, entry.name))
    .toSorted(compareStrings);
}

/**
 * Looks at one workspace path without following a symbolic link in any
 * segment. Recovery refuses to act through a link: the entry it would move
 * may no longer be the workspace's own. A regular file in a parent position
 * means the path does not exist: the operation replaced a directory with a
 * file, or was about to replace a file with a directory.
 */
async function inspectWorkspaceEntry(
  workspaceRoot: string,
  absolute: string
): Promise<Stats | undefined> {
  let current = workspaceRoot;
  for (const segment of nodePath.relative(workspaceRoot, absolute).split(nodePath.sep)) {
    current = nodePath.join(current, segment);
    const entry = await lstatOptional(current);
    if (entry === undefined) return;
    if (entry.isFile() && current !== absolute) return;
    if (entry.isSymbolicLink() || (current !== absolute && !entry.isDirectory())) {
      throw new Error(
        `skillset: workspace transaction recovery refuses to traverse ${nodePath.relative(workspaceRoot, current)}`
      );
    }
    if (current === absolute) return entry;
  }
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.isFile() && right.isFile() && left.ino !== 0 && left.dev === right.dev && left.ino === right.ino;
}

async function appendIsPresent(absolutePath: string, append: JournalAppendRecord): Promise<boolean> {
  const expected = Buffer.from(`${append.lines.join("\n")}\n`, "utf8");
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absolutePath, "r");
  } catch {
    return false;
  }
  try {
    const actual = Buffer.alloc(expected.length);
    const { bytesRead } = await handle.read(actual, 0, expected.length, append.offset);
    return bytesRead === expected.length && actual.equals(expected);
  } finally {
    await handle.close();
  }
}
