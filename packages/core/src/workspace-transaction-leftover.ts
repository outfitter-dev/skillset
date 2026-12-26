/* eslint-disable no-await-in-loop -- Leftover handling walks small directories in a fixed order. */

import { readdir, readFile, readlink, rename, rm } from "node:fs/promises";
import nodePath from "node:path";

import { compareStrings } from "./path";
import { isRecoveryClaim } from "./workspace-transaction-claim";
import {
  JOURNAL_MANIFEST_FILE,
  JOURNAL_SETTLED_FILE,
  listHeldEntries,
  lstatOptional,
  type WorkspaceTransactionJournalFinding,
} from "./workspace-transaction-journal";

/**
 * Removes a journal directory whose transaction is over.
 *
 * Removing a tree is not atomic, so the order matters to a later run that
 * finds the directory half removed. The manifest and the settled marker stay
 * until everything else is gone: until then the directory still reads as a
 * finished transaction. A recovery claim stays as long, so no second process
 * takes over a journal that is being removed. The manifest goes next, and what remains is an empty
 * directory without a record, which the next write removes.
 */
export async function removeJournalDirectory(
  journalPath: string,
  beforeStep?: (name: string) => void
): Promise<void> {
  const names = await readdir(journalPath).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names.toSorted(compareStrings)) {
    if (name === JOURNAL_MANIFEST_FILE || name === JOURNAL_SETTLED_FILE || isRecoveryClaim(name)) continue;
    beforeStep?.(name);
    await rm(nodePath.join(journalPath, name), { force: true, recursive: true });
  }
  beforeStep?.(JOURNAL_MANIFEST_FILE);
  await rm(nodePath.join(journalPath, JOURNAL_MANIFEST_FILE), { force: true });
  await rm(journalPath, { force: true, recursive: true });
}

/**
 * Removes a journal directory that has no usable record and holds no
 * workspace entries. Returns `false`, with the directory back in place, when
 * it turned out to hold entries after all.
 *
 * A directory without a record may belong to a write that is only now
 * starting. The directory is therefore renamed first: from then on its owner
 * can add nothing to it, and what it holds is checked again before anything
 * is deleted. The parked name keeps the journal prefix, so a directory parked
 * by a run that then ended is still found, reported and cleared like any
 * other.
 */
export async function removeAbandonedJournal(journalPath: string): Promise<boolean> {
  const parkedPath = `${journalPath}-removing`;
  try {
    await rename(journalPath, parkedPath);
  } catch (error) {
    // Another run removed or parked it first.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw error;
  }
  if ((await listHeldEntries(parkedPath, undefined)).length > 0) {
    await rename(parkedPath, journalPath);
    return false;
  }
  await rm(parkedPath, { force: true, recursive: true });
  return true;
}

/**
 * Whether two entries hold the same content: regular files with the same
 * bytes and permission bits, symbolic links with the same target, or
 * directories whose entries match by name and content. No link is followed.
 */
export async function entriesHaveSameContent(left: string, right: string): Promise<boolean> {
  const [leftEntry, rightEntry] = await Promise.all([lstatOptional(left), lstatOptional(right)]);
  if (leftEntry === undefined || rightEntry === undefined) return false;
  if (leftEntry.isSymbolicLink() || rightEntry.isSymbolicLink()) {
    return (
      leftEntry.isSymbolicLink() &&
      rightEntry.isSymbolicLink() &&
      (await readlink(left)) === (await readlink(right))
    );
  }
  if ((leftEntry.mode & 0o777) !== (rightEntry.mode & 0o777)) return false;
  if (leftEntry.isFile() && rightEntry.isFile()) {
    if (leftEntry.size !== rightEntry.size) return false;
    const [leftBytes, rightBytes] = await Promise.all([readFile(left), readFile(right)]);
    return leftBytes.equals(rightBytes);
  }
  if (!leftEntry.isDirectory() || !rightEntry.isDirectory()) return false;
  const [leftNames, rightNames] = await Promise.all([readdir(left), readdir(right)]);
  if (leftNames.length !== rightNames.length) return false;
  const expected = new Set(rightNames);
  for (const name of leftNames) {
    if (!expected.has(name)) return false;
    if (!(await entriesHaveSameContent(nodePath.join(left, name), nodePath.join(right, name)))) {
      return false;
    }
  }
  return true;
}

/** A journal that cannot be rolled back automatically and still holds workspace entries. */
export function isBlockingJournal(finding: WorkspaceTransactionJournalFinding): boolean {
  return (
    (finding.state === "unverified" || finding.state === "foreign-host") &&
    finding.entries.length > 0
  );
}

/**
 * Text read from a journal directory, safe to print. A leftover directory can
 * arrive with a checkout, so its names are shown with control and formatting
 * characters spelled out.
 */
export function escapeTerminalText(text: string): string {
  return text.replaceAll(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
  );
}

/**
 * Says what a journal that is not rolled back automatically holds and what
 * the user does about it. `entryLimit` caps the listing for a report that is
 * printed on every command; the refusal of a write lists every entry.
 */
export function describeUnresolvedJournal(
  finding: WorkspaceTransactionJournalFinding,
  options: { readonly entryLimit?: number } = {}
): string {
  const journal = escapeTerminalText(finding.journal);
  const because = escapeTerminalText(finding.reason ?? "its record cannot be verified");
  if (finding.entries.length === 0) {
    return `skillset: ${journal} was left by an unfinished skillset operation and is not rolled back automatically because ${because}\n  it holds no workspace files\n`;
  }
  const limit = options.entryLimit ?? finding.entries.length;
  const listed = finding.entries.slice(0, limit).map((entry) => `    ${escapeTerminalText(entry)}\n`).join("");
  const omitted = finding.entries.length - Math.min(limit, finding.entries.length);
  const more =
    omitted > 0 ? `    and ${omitted} more; a refused write lists every one\n` : "";
  let advice: string;
  if (!finding.pathsRecorded) {
    advice = `  it does not record where its entries came from; compare them with \`git status\`, move back what is missing, then delete ${journal} and run the command again\n`;
  } else if (finding.state === "foreign-host") {
    advice = `  if that operation is still running there, wait for it; otherwise move each entry back to the path shown if it is missing there, then delete ${journal} and run the command again\n`;
  } else {
    advice = `  the paths shown come from a record that could not be verified, so check each one before you use it; move each entry back to its path if it is missing there, then delete ${journal} and run the command again\n`;
  }
  return `skillset: ${journal} holds files that an unfinished skillset operation set aside, and it is not rolled back automatically because ${because}\n  skillset does not write to this workspace until the directory is gone\n  it holds:\n${listed}${more}${advice}`;
}
