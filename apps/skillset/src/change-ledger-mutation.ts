import { createHash, randomBytes } from "node:crypto";

import {
  appendOwnedJsonlRecords,
  nextJsonlTimestamp,
  rollbackOwnedJsonlRecords,
} from "@skillset/core/internal/change-ledger-write";
import type { ChangeLedgerEventType } from "@skillset/core/internal/change-ledger";
import { MISSING_PATH_ENOENT, pathExists } from "@skillset/core/internal/fs-existence";
import { resolveInside } from "@skillset/core/internal/path";
import {
  pendingLedgerEventFile,
  readChangeLedgerTailTimestamp,
} from "@skillset/core/internal/pending-ledger-events";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import type { JsonRecord } from "@skillset/core/internal/types";

import {
  withChangeLedgerLock,
  type ChangeLedgerLockOptions,
} from "./change-ledger-lock";

export type { ChangeLedgerLockOptions } from "./change-ledger-lock";

export interface ChangeLedgerEventInput {
  readonly payload: JsonRecord;
  readonly type: ChangeLedgerEventType;
}

export interface ChangeLedgerMutation {
  readonly appendJsonl: (
    relativePath: string,
    records: readonly object[]
  ) => Promise<readonly string[]>;
  /**
   * Record ledger events in this mutation's own pending event file (ADR-0045).
   * The first call names the file; later calls in the same mutation append to
   * it. Returns that file and the lines written by this call.
   */
  readonly appendLedger: (
    events: readonly ChangeLedgerEventInput[]
  ) => Promise<{ readonly lines: readonly string[]; readonly path: string }>;
  readonly assertOwned: () => Promise<void>;
}

/**
 * One owner-fenced mutation boundary for every production change-ledger writer.
 * The lock is held across read, plan, append, and rollback. Failure removes
 * only the JSONL records this transaction appended.
 */
export async function withChangeLedgerMutation<T>(
  rootPath: string,
  sourceDir: string | undefined,
  input: ChangeLedgerLockOptions | undefined,
  operation: (mutation: ChangeLedgerMutation) => Promise<T>
): Promise<T> {
  return withChangeLedgerLock(rootPath, sourceDir, input, async (lock) => {
    const owned = new Map<string, string[]>();
    let pendingPath: string | undefined;
    const mutation: ChangeLedgerMutation = {
      assertOwned: lock.assertOwned,
      appendJsonl: async (relativePath, records) => {
        await lock.assertOwned();
        const absolutePath = resolveInside(rootPath, relativePath);
        await prepareRepositoryMutationPath(rootPath, absolutePath);
        const lines = await appendOwnedJsonlRecords(absolutePath, records);
        // Keep every appended line, duplicates included: rollback removes one
        // occurrence per owned line.
        owned.set(relativePath, [...(owned.get(relativePath) ?? []), ...lines]);
        return lines;
      },
      appendLedger: async (events) => {
        const createdAt = nextJsonlTimestamp(
          await readChangeLedgerTailTimestamp(rootPath, sourceDir)
        );
        const records = events.map((event) => ({
          createdAt,
          id: ledgerEventId(event.type),
          payload: event.payload,
          schemaVersion: 1,
          type: event.type,
        }));
        const first = records[0];
        if (first === undefined) {
          return { lines: [], path: pendingPath ?? "" };
        }
        if (pendingPath === undefined) {
          const candidate = pendingLedgerEventFile(sourceDir, createdAt, first.id);
          if (await pathExists(resolveInside(rootPath, candidate), {
            missing: MISSING_PATH_ENOENT,
            probe: "lstat",
          })) {
            throw new Error(`skillset: pending change ledger event file ${candidate} already exists`);
          }
          pendingPath = candidate;
        }
        return { lines: await mutation.appendJsonl(pendingPath, records), path: pendingPath };
      },
    };

    try {
      return await operation(mutation);
    } catch (error) {
      const rollbackFailures: string[] = [];
      // Newest first: a release writes its ledger event before the records
      // that repeat it, so whatever is left if this stops midway is covered.
      for (const [relativePath, lines] of [...owned].toReversed()) {
        try {
          await rollbackOwnedJsonlRecords(resolveInside(rootPath, relativePath), lines);
        } catch (rollbackError) {
          rollbackFailures.push(`${relativePath}: ${errorMessage(rollbackError)}`);
        }
      }
      if (rollbackFailures.length > 0) {
        throw new Error(
          `skillset: change-ledger mutation failed and rollback failed for ${rollbackFailures.join("; ")}; original error: ${errorMessage(error)}`,
          { cause: error }
        );
      }
      throw error;
    }
  });
}

function ledgerEventId(type: ChangeLedgerEventType): string {
  const hash = createHash("sha256");
  hash.update(type);
  hash.update("\0");
  hash.update(String(Date.now()));
  hash.update("\0");
  hash.update(randomBytes(16));
  return `evt-${hash.digest("hex").slice(0, 16)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
