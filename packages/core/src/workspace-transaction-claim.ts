import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import {
  createJournalOwner,
  isJournalOwnerAlive,
  parseJournalOwner,
  releaseJournalOwner,
} from "./workspace-transaction-journal";

const CLAIM_PREFIX = "recovering-";
/** How long a claim without readable content counts as still being written. */
const UNREADABLE_CLAIM_GRACE_MS = 5000;

export type JournalRecoveryClaim =
  | { readonly kind: "claimed"; readonly release: () => Promise<void> }
  | { readonly kind: "gone" }
  | { readonly kind: "held" };

export function isRecoveryClaim(name: string): boolean {
  return name.startsWith(CLAIM_PREFIX);
}

/**
 * Lets one process at a time recover a journal.
 *
 * Claims are numbered and the highest number holds the journal. A claim whose
 * holder ended stays where it is and is superseded by creating the next
 * number exclusively. Nobody ever deletes another process's claim, so of two
 * processes that find the same ended holder exactly one gets the journal.
 */
export async function claimJournalRecovery(journalPath: string): Promise<JournalRecoveryClaim> {
  const names = await readdir(journalPath).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (names === undefined) return { kind: "gone" };
  const latest = Math.max(
    0,
    ...names
      .filter(isRecoveryClaim)
      .map((name) => Number(name.slice(CLAIM_PREFIX.length)))
      .filter((value) => Number.isSafeInteger(value))
  );
  if (latest > 0 && (await claimIsHeld(claimPath(journalPath, latest)))) return { kind: "held" };

  const path = claimPath(journalPath, latest + 1);
  const owner = createJournalOwner();
  try {
    await writeFile(path, JSON.stringify(owner), { flag: "wx" });
  } catch (error) {
    releaseJournalOwner(owner);
    if (hasCode(error, "EEXIST")) return { kind: "held" };
    if (hasCode(error, "ENOENT")) return { kind: "gone" };
    throw error;
  }
  return {
    kind: "claimed",
    release: async () => {
      releaseJournalOwner(owner);
      await rm(path, { force: true });
    },
  };
}

function claimPath(journalPath: string, number: number): string {
  return nodePath.join(journalPath, `${CLAIM_PREFIX}${number}`);
}

async function claimIsHeld(path: string): Promise<boolean> {
  try {
    const owner = parseJournalOwner(parseJson(await readFile(path, "utf8")));
    if (owner !== undefined) return isJournalOwnerAlive(owner);
    return Math.abs(Date.now() - (await stat(path)).mtimeMs) < UNREADABLE_CLAIM_GRACE_MS;
  } catch (error) {
    // Its holder let go between the listing and this read. Others may be
    // claiming the same number now, so this attempt gives way.
    if (hasCode(error, "ENOENT")) return true;
    throw error;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
