/* eslint-disable no-await-in-loop -- Records are few and read in a fixed order. */

import type { Stats } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import {
  lstatOptional,
  WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX,
} from "./workspace-transaction-journal";

/**
 * Copy records, for volumes without hard links.
 *
 * There a file is installed by creating its destination exclusively and
 * copying the held bytes into it, so a process that ends mid-copy leaves part
 * of a file at a workspace path. Content cannot say whose file that is: an
 * empty file, or a short one that starts the same way, may be the user's own.
 * The journal therefore records each copy before the destination is created,
 * and the created file's identity before the first byte is written to it.
 */
const COPY_RECORDS_DIRECTORY = "copying";
const SEPARATOR = "@";

export async function recordCopyIntent(journalPath: string, heldPath: string): Promise<void> {
  await mkdir(nodePath.join(journalPath, COPY_RECORDS_DIRECTORY), { recursive: true });
  await writeFile(copyRecordPath(journalPath, heldPath), "");
}

export async function recordCopyTarget(
  journalPath: string,
  heldPath: string,
  target: Stats
): Promise<void> {
  await writeFile(copyRecordPath(journalPath, heldPath), targetIdentity(target));
}

export async function clearCopyRecord(journalPath: string, heldPath: string): Promise<void> {
  await rm(copyRecordPath(journalPath, heldPath), { force: true });
}

/**
 * Whether `target` is the unfinished copy of `heldPath` that this journal
 * recorded. Before its identity is recorded such a file has no content yet;
 * afterwards the identity and the bytes written so far must both match, also
 * for an empty file.
 */
export async function isInterruptedCopy(
  journalPath: string,
  heldPath: string,
  targetPath: string,
  target: Stats
): Promise<boolean> {
  if (!target.isFile()) return false;
  const record = await readFile(copyRecordPath(journalPath, heldPath), "utf8").catch(() => undefined);
  if (record === undefined) return false;
  if (record === "") return target.size === 0;
  if (target.ino === 0 || record !== targetIdentity(target)) return false;
  const [written, held] = await Promise.all([readFile(targetPath), readFile(heldPath)]);
  return written.length <= held.length && held.subarray(0, written.length).equals(written);
}

/**
 * Drops the records of copies that finished: the held entry is gone, so the
 * destination is a complete file. A rollback may bring an entry back under
 * the same journal name, and the old record must not speak for it. The entry
 * of a case-only move is held beside its target, not in the journal, under a
 * directory name that is never used twice, so its record is kept.
 */
export async function dropFinishedCopyRecords(journalPath: string): Promise<void> {
  const directory = nodePath.join(journalPath, COPY_RECORDS_DIRECTORY);
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (name.startsWith(WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX)) continue;
    const separator = name.indexOf(SEPARATOR);
    const held = nodePath.join(journalPath, name.slice(0, separator), name.slice(separator + 1));
    if (separator < 0 || (await lstatOptional(held)) === undefined) {
      await rm(nodePath.join(directory, name), { force: true });
    }
  }
}

function copyRecordPath(journalPath: string, heldPath: string): string {
  const holder = nodePath.basename(nodePath.dirname(heldPath));
  return nodePath.join(
    journalPath,
    COPY_RECORDS_DIRECTORY,
    `${holder}${SEPARATOR}${nodePath.basename(heldPath)}`
  );
}

function targetIdentity(target: Stats): string {
  return `${target.dev}:${target.ino}`;
}
