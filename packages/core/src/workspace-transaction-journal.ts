/* eslint-disable no-await-in-loop -- Journal inspection reads a handful of small files in a fixed order. */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile } from "node:fs/promises";
import { hostname } from "node:os";
import nodePath from "node:path";

import { publishAtomicFile } from "./atomic-file-publication";
import { compareStrings } from "./path";
import { resolveSkillsetXdgPaths } from "./xdg";

/**
 * On-disk record of one workspace transaction.
 *
 * A transaction moves the entries it replaces into a private journal directory
 * at the workspace root. The manifest is published before the first entry
 * moves and maps every journal name back to its workspace path, so a later
 * run can put the workspace back after the owning process died.
 *
 * Journal layout:
 * - `journal.json`      the sealed manifest (this module)
 * - `staged`            every preimage and copy is in the journal
 * - `appends/<n>.json`  one record per stream append, written before it
 * - `settled`           the transaction committed or was rolled back in full;
 *                       only the journal's own removal remains
 * - `preimages/`, `late-preimages/`, `copies/`, `writes/`  staged entries
 *
 * The manifest is sealed with a key kept in the user's Skillset state
 * directory. A journal directory that arrives with a checkout, or one copied
 * from another account, cannot carry a valid seal, so it is reported and
 * never acted on.
 */
export const WORKSPACE_TRANSACTION_JOURNAL_PREFIX = ".skillset-workspace-transaction-";
export const WORKSPACE_TRANSACTION_CASE_STAGING_PREFIX = ".skillset-workspace-case-";
export const JOURNAL_MANIFEST_FILE = "journal.json";
export const JOURNAL_STAGED_FILE = "staged";
export const JOURNAL_SETTLED_FILE = "settled";
export const JOURNAL_APPENDS_DIRECTORY = "appends";
const JOURNAL_SCHEMA_VERSION = 1;
const SEAL_KEY_FILE = "workspace-transaction.key";
const LISTED_ENTRY_LIMIT = 10;

export interface WorkspaceTransactionJournalOwner {
  readonly hostname: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly token: string;
}

export interface JournalPreimageRecord {
  readonly name: string;
  readonly path: string;
}

export interface JournalCopyRecord {
  readonly from: string;
  readonly name: string;
  readonly to: string;
}

export interface JournalMoveRecord {
  readonly caseOnly: boolean;
  readonly from: string;
  readonly to: string;
}

export interface JournalWriteRecord {
  readonly expectedAbsent: boolean;
  readonly name: string;
  readonly path: string;
  /**
   * The target sits inside a move or copy destination and its source entry
   * existed, so the write first sets that entry aside as a late preimage.
   */
  readonly replacesInstalledEntry: boolean;
  readonly sha256: string;
}

export interface JournalAppendRecord {
  readonly lines: readonly string[];
  /** Byte length of the stream before this append. */
  readonly offset: number;
  readonly path: string;
}

export interface WorkspaceTransactionJournalManifest {
  readonly copies: readonly JournalCopyRecord[];
  /** Directories that did not exist before the transaction, parents first. */
  readonly createdDirectoryCandidates: readonly string[];
  readonly moves: readonly JournalMoveRecord[];
  readonly owner: WorkspaceTransactionJournalOwner;
  readonly preimages: readonly JournalPreimageRecord[];
  readonly schemaVersion: number;
  readonly writes: readonly JournalWriteRecord[];
}

/**
 * - `active`: the owning process is still running on this host.
 * - `settled`: committed or fully rolled back; the journal only needs removing.
 * - `interrupted`: the owner is gone; the journal can be rolled back.
 * - `foreign-host`: written on another host, so the owner cannot be probed.
 * - `unverified`: no manifest, an unreadable one, or one this user did not seal.
 */
export type WorkspaceTransactionJournalState =
  | "active"
  | "foreign-host"
  | "interrupted"
  | "settled"
  | "unverified";

export interface WorkspaceTransactionJournalFinding {
  /** Files the journal holds, as `journal name -> workspace path` when known. */
  readonly entries: readonly string[];
  /** Entries left out of `entries` because the list is capped. */
  readonly entriesOmitted: number;
  /** Journal directory name, relative to the workspace root. */
  readonly journal: string;
  readonly manifest?: WorkspaceTransactionJournalManifest;
  readonly owner?: WorkspaceTransactionJournalOwner;
  readonly reason?: string;
  readonly state: WorkspaceTransactionJournalState;
}

/** Tokens of transactions this process is running right now. */
const inFlightTokens = new Set<string>();

export function createJournalOwner(): WorkspaceTransactionJournalOwner {
  const owner = {
    hostname: hostname(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    token: randomBytes(16).toString("hex"),
  };
  inFlightTokens.add(owner.token);
  return owner;
}

export function releaseJournalOwner(owner: WorkspaceTransactionJournalOwner): void {
  inFlightTokens.delete(owner.token);
}

export function journalEntryName(index: number, absolutePath: string): string {
  return `${String(index).padStart(6, "0")}-${nodePath.basename(absolutePath)}`;
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function publishJournalManifest(
  workspaceRoot: string,
  journalPath: string,
  manifest: Omit<WorkspaceTransactionJournalManifest, "schemaVersion">
): Promise<void> {
  const body = { ...manifest, schemaVersion: JOURNAL_SCHEMA_VERSION };
  const key = await readSealKey("create");
  const document = {
    body,
    ...(key === undefined
      ? {}
      : { seal: sealManifest(key, workspaceRoot, journalPath, JSON.stringify(body)) }),
  };
  await publishAtomicFile(
    nodePath.join(journalPath, JOURNAL_MANIFEST_FILE),
    `${JSON.stringify(document)}\n`
  );
  // A leftover journal must never be swept into a commit by `git add -A`.
  await publishAtomicFile(nodePath.join(journalPath, ".gitignore"), "*\n");
}

export async function publishJournalMarker(
  journalPath: string,
  marker: typeof JOURNAL_SETTLED_FILE | typeof JOURNAL_STAGED_FILE
): Promise<void> {
  await publishAtomicFile(nodePath.join(journalPath, marker), "");
}

export async function publishJournalAppend(
  journalPath: string,
  index: number,
  record: JournalAppendRecord
): Promise<void> {
  await publishAtomicFile(
    nodePath.join(journalPath, JOURNAL_APPENDS_DIRECTORY, `${String(index).padStart(6, "0")}.json`),
    `${JSON.stringify(record)}\n`
  );
}

export async function readJournalAppends(
  journalPath: string
): Promise<readonly JournalAppendRecord[]> {
  const directory = nodePath.join(journalPath, JOURNAL_APPENDS_DIRECTORY);
  const names = (await readdir(directory).catch(() => [] as string[]))
    .filter((name) => /^\d{6}\.json$/u.test(name))
    .toSorted(compareStrings);
  const records: JournalAppendRecord[] = [];
  for (const name of names) {
    const parsed: unknown = JSON.parse(await readFile(nodePath.join(directory, name), "utf8"));
    if (
      !isRecord(parsed) ||
      typeof parsed.path !== "string" ||
      typeof parsed.offset !== "number" ||
      !isStringArray(parsed.lines)
    ) {
      throw new Error(`skillset: workspace transaction journal append record is malformed: ${name}`);
    }
    records.push({ lines: parsed.lines, offset: parsed.offset, path: parsed.path });
  }
  return records;
}

export async function journalMarkerExists(
  journalPath: string,
  marker: typeof JOURNAL_SETTLED_FILE | typeof JOURNAL_STAGED_FILE
): Promise<boolean> {
  return (await lstatOptional(nodePath.join(journalPath, marker)))?.isFile() === true;
}

/**
 * Lists the transaction journals at a workspace root and classifies each one.
 * Read-only: nothing in the workspace or the user's state directory changes.
 */
export async function inspectWorkspaceTransactionJournals(
  workspaceRoot: string
): Promise<readonly WorkspaceTransactionJournalFinding[]> {
  const names = (await readdir(workspaceRoot, { withFileTypes: true }).catch(() => []))
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith(WORKSPACE_TRANSACTION_JOURNAL_PREFIX)
    )
    .map((entry) => entry.name)
    .toSorted(compareStrings);
  const findings: WorkspaceTransactionJournalFinding[] = [];
  for (const name of names) {
    findings.push(await inspectJournal(workspaceRoot, name));
  }
  return findings;
}

async function inspectJournal(
  workspaceRoot: string,
  journal: string
): Promise<WorkspaceTransactionJournalFinding> {
  const journalPath = nodePath.join(workspaceRoot, journal);
  const read = await readSealedManifest(workspaceRoot, journalPath);
  const held = await listHeldEntries(journalPath, read.manifest);
  if (read.manifest === undefined || read.reason !== undefined) {
    return {
      ...held,
      journal,
      ...(read.manifest === undefined ? {} : { owner: read.manifest.owner }),
      reason: read.reason ?? "it has no manifest",
      state: "unverified",
    };
  }
  const { manifest } = read;
  const base = { ...held, journal, manifest, owner: manifest.owner };
  if (manifest.owner.hostname !== hostname()) {
    return {
      ...base,
      reason: `it was written on host ${manifest.owner.hostname}`,
      state: "foreign-host",
    };
  }
  if (isJournalOwnerAlive(manifest.owner)) {
    return { ...base, state: "active" };
  }
  if (await journalMarkerExists(journalPath, JOURNAL_SETTLED_FILE)) {
    return { ...base, state: "settled" };
  }
  return { ...base, state: "interrupted" };
}

function isJournalOwnerAlive(owner: WorkspaceTransactionJournalOwner): boolean {
  if (owner.pid === process.pid) {
    // A journal this process left behind after a failed rollback has no
    // running transaction behind it any more.
    return inFlightTokens.has(owner.token);
  }
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

async function readSealedManifest(
  workspaceRoot: string,
  journalPath: string
): Promise<{ readonly manifest?: WorkspaceTransactionJournalManifest; readonly reason?: string }> {
  const manifestPath = nodePath.join(journalPath, JOURNAL_MANIFEST_FILE);
  const entry = await lstatOptional(manifestPath);
  if (entry === undefined) return {};
  if (!entry.isFile()) return { reason: "its manifest is not a regular file" };
  let document: unknown;
  try {
    document = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    return { reason: "its manifest is not valid JSON" };
  }
  const manifest = isRecord(document) ? parseManifest(document.body) : undefined;
  if (manifest === undefined || !isRecord(document)) {
    return { reason: "its manifest has an unknown shape or version" };
  }
  const key = await readSealKey("read");
  if (key === undefined || typeof document.seal !== "string") {
    return { manifest, reason: "its manifest carries no seal this user can check" };
  }
  const expected = Buffer.from(
    sealManifest(key, workspaceRoot, journalPath, JSON.stringify(document.body)),
    "hex"
  );
  const actual = Buffer.from(document.seal, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { manifest, reason: "its manifest was not sealed by this user for this workspace path" };
  }
  return { manifest };
}

function sealManifest(
  key: Buffer,
  workspaceRoot: string,
  journalPath: string,
  body: string
): string {
  return createHmac("sha256", key)
    .update(workspaceRoot)
    .update("\0")
    .update(nodePath.basename(journalPath))
    .update("\0")
    .update(body)
    .digest("hex");
}

/**
 * The seal key lives outside every workspace. Without a usable state
 * directory the journal is still written, only unsealed: an interrupted
 * transaction is then reported with its path mapping and not rolled back
 * automatically.
 */
async function readSealKey(mode: "create" | "read"): Promise<Buffer | undefined> {
  try {
    const directory = resolveSkillsetXdgPaths().state;
    const keyPath = nodePath.join(directory, SEAL_KEY_FILE);
    const existing = await readKeyFile(keyPath);
    if (existing !== undefined || mode === "read") return existing;
    await mkdir(directory, { recursive: true });
    try {
      const handle = await open(keyPath, "wx", 0o600);
      try {
        await handle.writeFile(randomBytes(32).toString("hex"), "utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    return await readKeyFile(keyPath);
  } catch {
    return undefined;
  }
}

async function readKeyFile(keyPath: string): Promise<Buffer | undefined> {
  const text = await readFile(keyPath, "utf8").catch(() => undefined);
  return text !== undefined && /^[0-9a-f]{64}$/u.test(text) ? Buffer.from(text, "hex") : undefined;
}

async function listHeldEntries(
  journalPath: string,
  manifest: WorkspaceTransactionJournalManifest | undefined
): Promise<{ readonly entries: readonly string[]; readonly entriesOmitted: number }> {
  const known = new Map<string, string>();
  for (const preimage of manifest?.preimages ?? []) {
    known.set(`preimages/${preimage.name}`, preimage.path);
  }
  for (const write of manifest?.writes ?? []) {
    known.set(`late-preimages/${write.name}`, write.path);
  }
  const entries: string[] = [];
  // Only these two directories hold entries taken out of the workspace; the
  // rest of the journal is staged new content.
  for (const directory of ["preimages", "late-preimages"]) {
    const names = (await readdir(nodePath.join(journalPath, directory)).catch(() => [] as string[]))
      .toSorted(compareStrings);
    for (const name of names) {
      const held = `${directory}/${name}`;
      const original = known.get(held);
      entries.push(original === undefined ? held : `${held} -> ${original}`);
    }
  }
  return {
    entries: entries.slice(0, LISTED_ENTRY_LIMIT),
    entriesOmitted: Math.max(0, entries.length - LISTED_ENTRY_LIMIT),
  };
}

function parseManifest(value: unknown): WorkspaceTransactionJournalManifest | undefined {
  if (!isRecord(value) || value.schemaVersion !== JOURNAL_SCHEMA_VERSION) return;
  const { owner } = value;
  if (
    !isRecord(owner) ||
    typeof owner.hostname !== "string" ||
    typeof owner.pid !== "number" ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid <= 0 ||
    typeof owner.startedAt !== "string" ||
    typeof owner.token !== "string"
  ) {
    return;
  }
  const preimages = parseRecords(value.preimages, (record) =>
    isEntryName(record.name) && typeof record.path === "string"
      ? { name: record.name, path: record.path }
      : undefined
  );
  const copies = parseRecords(value.copies, (record) =>
    isEntryName(record.name) && typeof record.from === "string" && typeof record.to === "string"
      ? { from: record.from, name: record.name, to: record.to }
      : undefined
  );
  const moves = parseRecords(value.moves, (record) =>
    typeof record.caseOnly === "boolean" &&
    typeof record.from === "string" &&
    typeof record.to === "string"
      ? { caseOnly: record.caseOnly, from: record.from, to: record.to }
      : undefined
  );
  const writes = parseRecords(value.writes, (record) =>
    isEntryName(record.name) &&
    typeof record.path === "string" &&
    typeof record.sha256 === "string" &&
    typeof record.expectedAbsent === "boolean" &&
    typeof record.replacesInstalledEntry === "boolean"
      ? {
          expectedAbsent: record.expectedAbsent,
          name: record.name,
          path: record.path,
          replacesInstalledEntry: record.replacesInstalledEntry,
          sha256: record.sha256,
        }
      : undefined
  );
  if (
    preimages === undefined ||
    copies === undefined ||
    moves === undefined ||
    writes === undefined ||
    !isStringArray(value.createdDirectoryCandidates)
  ) {
    return;
  }
  return {
    copies,
    createdDirectoryCandidates: value.createdDirectoryCandidates,
    moves,
    owner: {
      hostname: owner.hostname,
      pid: owner.pid,
      startedAt: owner.startedAt,
      token: owner.token,
    },
    preimages,
    schemaVersion: JOURNAL_SCHEMA_VERSION,
    writes,
  };
}

function parseRecords<Parsed>(
  value: unknown,
  parse: (record: Record<string, unknown>) => Parsed | undefined
): readonly Parsed[] | undefined {
  if (!Array.isArray(value)) return;
  const parsed: Parsed[] = [];
  for (const item of value) {
    const record = isRecord(item) ? parse(item) : undefined;
    if (record === undefined) return;
    parsed.push(record);
  }
  return parsed;
}

/** Journal names are single path segments; a manifest can never point elsewhere. */
function isEntryName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export async function lstatOptional(path: string): Promise<Stats | undefined> {
  return lstat(path).catch((error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return undefined;
    }
    throw error;
  });
}
