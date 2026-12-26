import { expect, test } from "bun:test";
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { expectProcessGone } from "../../../../scripts/test-helpers/process";
import { readProcessStart } from "../process-start";
import {
  applyWorkspaceTransaction,
  inspectWorkspaceTransactions,
  recoverWorkspaceTransactions,
  WorkspaceTransactionBlockedError,
  WorkspaceTransactionBusyError,
} from "../workspace-transaction";
import { claimJournalRecovery } from "../workspace-transaction-claim";
import {
  JOURNAL_MANIFEST_FILE,
  JOURNAL_SETTLED_FILE,
  publishJournalManifest,
  type WorkspaceTransactionJournalOwner,
} from "../workspace-transaction-journal";
import { removeAbandonedJournal, removeJournalDirectory } from "../workspace-transaction-leftover";
import {
  journalsAt,
  seedCrashWorkspace,
  snapshotTree,
  USER_SETTINGS,
  type CrashPoint,
} from "./workspace-transaction-crash-child";

const CHILD = join(import.meta.dir, "workspace-transaction-crash-child.ts");
const LATER_WRITE = { writes: [{ content: "a later\n", path: "out/a.md" }] };

/** A workspace whose write was killed with SIGKILL at `point`. */
async function interruptedRoot(point: CrashPoint): Promise<{ readonly before: Record<string, string>; readonly journal: string; readonly root: string }> {
  const root = await createTestFixtureRoot("transaction-leftover-");
  await seedCrashWorkspace(root);
  const before = await snapshotTree(root);
  const child = Bun.spawn([process.execPath, CHILD, root, JSON.stringify(point)], { stderr: "ignore", stdout: "ignore" });
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
  await expectProcessGone(child.pid);
  const [journal] = await journalsAt(root);
  if (journal === undefined) throw new Error("expected a leftover directory");
  return { before, journal, root };
}

/** Publishes the record again, sealed, as if `owner` had written it. */
async function resealWithOwner(root: string, journal: string, change: Partial<WorkspaceTransactionJournalOwner>): Promise<void> {
  const [finding] = await inspectWorkspaceTransactions(root);
  if (finding?.manifest === undefined) throw new Error("expected a sealed manifest");
  const resolvedRoot = await realpath(root);
  await publishJournalManifest(resolvedRoot, join(resolvedRoot, journal), {
    ...finding.manifest,
    owner: { ...finding.manifest.owner, ...change },
  });
}

async function expectBlocked(root: string, journal: string): Promise<string> {
  const during = await snapshotTree(root);
  const failure = await applyWorkspaceTransaction(root, LATER_WRITE).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(WorkspaceTransactionBlockedError);
  const message = String((failure as Error).message);
  expect(message).toContain(journal);
  expect(message).toContain(`delete ${journal}`);
  expect(message).toContain("run the command again");
  expect(await snapshotTree(root)).toEqual(during);
  return message;
}

test("a leftover whose record cannot be verified stops the next write while it holds files", async () => {
  const { journal, root } = await interruptedRoot({ hook: "apply", index: 0 });
  try {
    const manifestPath = join(root, journal, JOURNAL_MANIFEST_FILE);
    const document = JSON.parse(await readFile(manifestPath, "utf8")) as { seal?: string };
    document.seal = "00".repeat(32);
    await writeFile(manifestPath, JSON.stringify(document));
    const message = await expectBlocked(root, journal);
    // Every held file is named, not only the first few.
    expect(message).toContain("preimages/000000-settings.json -> .claude/settings.json");
    expect(message.match(/preimages\/\d{6}-/gu)?.length).toBe(6);
    expect(message).toContain("could not be verified");
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack).toEqual([]);
    expect(report.unresolved).toMatchObject([{ journal, pathsRecorded: true, state: "unverified" }]);
    // The way forward the message gives: deal with the files, delete the directory.
    await rm(join(root, journal), { recursive: true });
    await applyWorkspaceTransaction(root, { writes: [{ content: "later\n", path: "later.md" }] });
    expect(await readFile(join(root, "later.md"), "utf8")).toBe("later\n");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("recovery diagnostics name held files with portable separators", async () => {
  const { journal, root } = await interruptedRoot({ hook: "apply", index: 0 });
  try {
    const manifestPath = join(root, journal, JOURNAL_MANIFEST_FILE);
    const document = JSON.parse(await readFile(manifestPath, "utf8")) as {
      body: {
        copies: { from: string; to: string }[];
        createdDirectoryCandidates: string[];
        moves: { from: string; to: string }[];
        preimages: { path: string }[];
        writes: { path: string }[];
      };
    };
    const recorded = [
      ...document.body.preimages.map((entry) => entry.path),
      ...document.body.writes.map((entry) => entry.path),
      ...document.body.copies.flatMap((entry) => [entry.from, entry.to]),
      ...document.body.moves.flatMap((entry) => [entry.from, entry.to]),
      ...document.body.createdDirectoryCandidates,
    ];
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.every((path) => !path.includes("\\"))).toBe(true);
    expect(recorded).toContain(".claude/settings.json");

    const [finding] = await inspectWorkspaceTransactions(root);
    if (finding?.manifest === undefined) throw new Error("expected a sealed manifest");
    const native = (path: string): string =>
      process.platform === "win32" ? path.replaceAll("/", "\\") : path;
    const resolvedRoot = await realpath(root);
    await publishJournalManifest(resolvedRoot, join(resolvedRoot, journal), {
      ...finding.manifest,
      copies: finding.manifest.copies.map((copy) => ({
        ...copy,
        from: native(copy.from),
        to: native(copy.to),
      })),
      createdDirectoryCandidates: finding.manifest.createdDirectoryCandidates.map(native),
      moves: finding.manifest.moves.map((move) => ({
        ...move,
        from: native(move.from),
        to: native(move.to),
      })),
      owner: { ...finding.manifest.owner, hostname: "another-host.example" },
      preimages: finding.manifest.preimages.map((preimage) => ({
        ...preimage,
        path: native(preimage.path),
      })),
      writes: finding.manifest.writes.map((write) => ({
        ...write,
        path: native(write.path),
      })),
    });

    const message = await expectBlocked(root, journal);
    expect(message).toContain("preimages/000000-settings.json -> .claude/settings.json");
    expect(message).not.toContain(".claude\\settings.json");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover without a record stops the next write while it holds files", async () => {
  const root = await createTestFixtureRoot("transaction-leftover-");
  try {
    await seedCrashWorkspace(root);
    const journal = ".skillset-workspace-transaction-abc123";
    await mkdir(join(root, journal, "preimages"), { recursive: true });
    await writeFile(join(root, journal, "preimages/000004-settings.json"), "stranded\n");
    const message = await expectBlocked(root, journal);
    expect(message).toContain("preimages/000004-settings.json");
    expect(message).toContain("git status");
    expect(await readFile(join(root, journal, "preimages/000004-settings.json"), "utf8")).toBe("stranded\n");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover written on another host stops the next write while it holds files", async () => {
  const { journal, root } = await interruptedRoot({ hook: "apply", index: 0 });
  try {
    await resealWithOwner(root, journal, { hostname: "another-host.example" });
    expect(await expectBlocked(root, journal)).toContain("another-host.example");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover that holds nothing and has no usable record is removed by the next write", async () => {
  const root = await createTestFixtureRoot("transaction-leftover-");
  try {
    await seedCrashWorkspace(root);
    const before = await snapshotTree(root);
    // Killed before the record was written, and killed while a finished write removed its directory.
    await mkdir(join(root, ".skillset-workspace-transaction-empty1"));
    await mkdir(join(root, ".skillset-workspace-transaction-empty2/preimages"), { recursive: true });
    await writeFile(join(root, ".skillset-workspace-transaction-empty2", JOURNAL_SETTLED_FILE), "");
    expect((await inspectWorkspaceTransactions(root)).map((finding) => finding.entries)).toEqual([[], []]);
    expect(await snapshotTree(root)).not.toEqual(before);
    await applyWorkspaceTransaction(root, LATER_WRITE);
    expect(await journalsAt(root)).toEqual([]);
    expect(await snapshotTree(root)).toEqual({ ...before, "out/a.md": "a later\n" });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover that gained files while it was being removed is put back with them", async () => {
  const root = await createTestFixtureRoot("transaction-leftover-");
  try {
    const journal = join(root, ".skillset-workspace-transaction-start1");
    // What a second run sees when a write that had no record yet stages its first file.
    await mkdir(join(journal, "preimages"), { recursive: true });
    await writeFile(join(journal, "preimages/000000-settings.json"), USER_SETTINGS);
    expect(await removeAbandonedJournal(journal)).toBe(false);
    expect(await readFile(join(journal, "preimages/000000-settings.json"), "utf8")).toBe(USER_SETTINGS);
    await rm(join(journal, "preimages/000000-settings.json"));
    expect(await removeAbandonedJournal(journal)).toBe(true);
    expect(await journalsAt(root)).toEqual([]);
    // A second run that finds it already gone has nothing left to do.
    expect(await removeAbandonedJournal(journal)).toBe(true);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("removing a leftover directory takes its record last", async () => {
  const { journal, root } = await interruptedRoot({ hook: "journal-removal", index: 0 });
  try {
    const steps: string[] = [];
    await removeJournalDirectory(join(root, journal), (name) => { steps.push(name); });
    expect(steps.at(-1)).toBe(JOURNAL_MANIFEST_FILE);
    expect(steps).toContain("preimages");
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("held files whose paths already hold the same content count as restored", async () => {
  const { before, root } = await interruptedRoot({ hook: "apply", index: 0 });
  try {
    // The user put every missing file back by hand, for example from version control.
    await seedCrashWorkspace(root);
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack.length).toBe(1);
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(USER_SETTINGS);
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("an ended owner whose process id now belongs to another program does not block the next write", async () => {
  const { before, journal, root } = await interruptedRoot({ hook: "write-install", index: 2 });
  const other = Bun.spawn(["sleep", "30"], { stderr: "ignore", stdout: "ignore" });
  try {
    const otherStart = readProcessStart(other.pid);
    if (otherStart === undefined) return; // No way to tell two processes apart on this host.
    // The same record, had the ended owner's process id been handed to `other`.
    await resealWithOwner(root, journal, { pid: other.pid, processStart: `${otherStart}-earlier` });
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack).toEqual([journal]);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    other.kill("SIGKILL");
    await other.exited;
    await rm(root, { force: true, recursive: true });
  }
});

test("an owner that is still the same running process blocks the next write and the message says what to do", async () => {
  const { journal, root } = await interruptedRoot({ hook: "write-install", index: 2 });
  const other = Bun.spawn(["sleep", "30"], { stderr: "ignore", stdout: "ignore" });
  try {
    const processStart = readProcessStart(other.pid);
    await resealWithOwner(root, journal, { pid: other.pid, ...(processStart === undefined ? {} : { processStart }) });
    const failure = await applyWorkspaceTransaction(root, LATER_WRITE).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkspaceTransactionBusyError);
    const message = String((failure as Error).message);
    expect(message).toContain(`process ${other.pid}`);
    expect(message).toContain("is not a skillset command");
    expect(message).toContain(`delete ${journal}`);
  } finally {
    other.kill("SIGKILL");
    await other.exited;
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover whose held files cannot be listed is reported and never removed", async () => {
  const root = await createTestFixtureRoot("transaction-leftover-");
  try {
    await seedCrashWorkspace(root);
    const journal = ".skillset-workspace-transaction-damaged";
    await mkdir(join(root, journal));
    // Listing this fails the same way for every user, unlike a permission bit.
    await writeFile(join(root, journal, "preimages"), "");
    const message = await expectBlocked(root, journal);
    expect(message).toContain("preimages (cannot be listed: ENOTDIR)");
    expect(await journalsAt(root)).toEqual([journal]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a finished write stays in place when its journal cannot be removed", async () => {
  const root = await createTestFixtureRoot("transaction-leftover-");
  try {
    await seedCrashWorkspace(root);
    const aside = join(root, "journal-moved-aside");
    const report = await applyWorkspaceTransaction(root, LATER_WRITE, {
      testHooks: {
        beforeJournalRemoval: async () => {
          const [journal] = await journalsAt(root);
          if (journal === undefined) throw new Error("expected a journal");
          // Removal now fails: the path is no longer a directory.
          await rename(join(root, journal), aside);
          await writeFile(join(root, journal), "");
        },
      },
    });
    expect(report.operations).toHaveLength(1);
    expect(await readFile(join(root, "out/a.md"), "utf8")).toBe("a later\n");
    expect(await readdir(aside)).toContain(JOURNAL_SETTLED_FILE);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("only one of several recoveries takes over from a holder that ended", async () => {
  const root = await createTestFixtureRoot("transaction-claim-");
  try {
    const ended = Bun.spawn([process.execPath, "-e", ""]);
    await ended.exited;
    const owner = { hostname: "host", pid: ended.pid, startedAt: "2026-01-01T00:00:00.000Z", token: "ended" };
    await writeFile(join(root, "recovering-1"), JSON.stringify(owner));

    const claims = await Promise.all(Array.from({ length: 12 }, () => claimJournalRecovery(root)));
    const held = claims.filter((claim) => claim.kind === "claimed");
    expect(held).toHaveLength(1);
    expect(claims.filter((claim) => claim.kind === "held")).toHaveLength(11);

    await held[0]?.release();
    const next = await claimJournalRecovery(root);
    expect(next.kind).toBe("claimed");

    // A claim that is still being written has no content yet.
    await writeFile(join(root, "recovering-3"), "");
    expect((await claimJournalRecovery(root)).kind).toBe("held");
    expect((await claimJournalRecovery(join(root, "removed"))).kind).toBe("gone");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
