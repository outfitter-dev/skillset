import { expect, test } from "bun:test";
import { appendFile, link, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { expectProcessGone } from "../../../../scripts/test-helpers/process";
import {
  applyWorkspaceTransaction,
  inspectWorkspaceTransactions,
  recoverWorkspaceTransactions,
  WorkspaceTransactionBlockedError,
  WorkspaceTransactionBusyError,
  WorkspaceTransactionRecoveredError,
  WorkspaceTransactionRecoveryError,
  type WorkspaceTransactionPlan,
} from "../workspace-transaction";
import {
  createWorkspaceTransactionInterrupt,
  runWithWorkspaceTransactionInterrupt,
  WorkspaceTransactionInterruptedError,
} from "../workspace-transaction-interrupt";
import {
  JOURNAL_MANIFEST_FILE,
  publishJournalManifest,
} from "../workspace-transaction-journal";
import {
  crashPlan,
  journalsAt,
  seedCrashWorkspace,
  seedPrefixWorkspace,
  seedRewriteWorkspace,
  seedShapeWorkspace,
  snapshotTree,
  USER_SETTINGS,
  type CrashPoint,
} from "./workspace-transaction-crash-child";

const CHILD = join(import.meta.dir, "workspace-transaction-crash-child.ts");
const OPERATION_COUNT = 11;
const WRITE_COUNT = 6;
const PREIMAGE_COUNT = 6;

async function seededRoot(): Promise<string> {
  const root = await createTestFixtureRoot("transaction-crash-");
  await seedCrashWorkspace(root);
  return root;
}

/** Runs the plan in a child process that is killed with SIGKILL at `point`. */
async function crashAt(root: string, point: CrashPoint): Promise<void> {
  const child = Bun.spawn([process.execPath, CHILD, root, JSON.stringify(point)], {
    stderr: "pipe",
    stdout: "ignore",
  });
  const exitCode = await child.exited;
  if (child.signalCode !== "SIGKILL") {
    throw new Error(
      `child was not killed at ${JSON.stringify(point)}: exit ${exitCode}, ${await new Response(child.stderr).text()}`
    );
  }
  await expectProcessGone(child.pid);
}

async function inBatches<Item>(items: readonly Item[], run: (item: Item) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += 4) {
    await Promise.all(items.slice(start, start + 4).map(run));
  }
}

async function expectRolledBack(point: CrashPoint): Promise<void> {
  const root = await seededRoot();
  try {
    const before = await snapshotTree(root);
    await crashAt(root, point);
    const report = await recoverWorkspaceTransactions(root);
    expect({ point, tree: await snapshotTree(root) }).toEqual({ point, tree: before });
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(USER_SETTINGS);
    expect(report.unresolved).toEqual([]);
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test("the crash plan covers the operation counts the crash points assume", async () => {
  const root = await seededRoot();
  try {
    const seen = { operations: 0, preimages: 0, writes: 0 };
    const report = await applyWorkspaceTransaction(root, crashPlan, {
      testHooks: {
        beforePreimageStage: () => { seen.preimages += 1; },
        beforeWriteInstall: () => { seen.writes += 1; },
      },
    });
    seen.operations = report.operations.length;
    expect(seen).toEqual({ operations: OPERATION_COUNT, preimages: PREIMAGE_COUNT, writes: WRITE_COUNT });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a process killed while entries move into the journal is rolled back by the next run", async () => {
  await inBatches(
    Array.from({ length: PREIMAGE_COUNT }, (_unused, index): CrashPoint => ({ hook: "preimage", index })),
    expectRolledBack
  );
}, 60_000);

test("a process killed before any operation applies is rolled back by the next run", async () => {
  await inBatches(
    Array.from({ length: OPERATION_COUNT }, (_unused, index): CrashPoint => ({ hook: "apply", index })),
    expectRolledBack
  );
}, 60_000);

test("a process killed before the first, a middle and the last file install is rolled back by the next run", async () => {
  await inBatches(
    Array.from({ length: WRITE_COUNT }, (_unused, index): CrashPoint => ({ hook: "write-install", index })),
    expectRolledBack
  );
}, 60_000);

test("a process killed part-way through its own rollback is rolled back by the next run", async () => {
  // The failure lands on the last operation, so the rollback has every kind
  // of entry to restore; the process then dies before each rollback step.
  await inBatches(
    Array.from({ length: 22 }, (_unused, index): CrashPoint => ({
      fail: OPERATION_COUNT - 1,
      hook: "rollback",
      index,
    })),
    async (point) => {
      const root = await seededRoot();
      try {
        const before = await snapshotTree(root);
        const child = Bun.spawn([process.execPath, CHILD, root, JSON.stringify(point)], {
          stderr: "ignore",
          stdout: "ignore",
        });
        await child.exited;
        await expectProcessGone(child.pid);
        // Past the last rollback step the child finishes on its own.
        expect(child.signalCode === "SIGKILL" || child.exitCode === 3).toBe(true);
        await recoverWorkspaceTransactions(root);
        expect({ point, tree: await snapshotTree(root) }).toEqual({ point, tree: before });
        expect(await journalsAt(root)).toEqual([]);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    }
  );
}, 90_000);

test("a process killed after the commit point keeps the new state and the next run removes the journal", async () => {
  const expectedRoot = await seededRoot();
  const root = await seededRoot();
  try {
    await applyWorkspaceTransaction(expectedRoot, crashPlan);
    await crashAt(root, { hook: "journal-removal", index: 0 });
    expect(await journalsAt(root)).toHaveLength(1);
    expect((await inspectWorkspaceTransactions(root)).map((finding) => finding.state)).toEqual(["settled"]);
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack).toEqual([]);
    expect(report.settled).toHaveLength(1);
    expect(await snapshotTree(root)).toEqual(await snapshotTree(expectedRoot));
  } finally {
    await rm(root, { force: true, recursive: true });
    await rm(expectedRoot, { force: true, recursive: true });
  }
});

test("the next transaction rolls an interrupted one back and asks to be run again", async () => {
  const root = await seededRoot();
  try {
    const before = await snapshotTree(root);
    await crashAt(root, { hook: "write-install", index: 3 });
    expect(await readFile(join(root, ".claude/settings.json"), "utf8").catch(() => "missing")).not.toBe(USER_SETTINGS);
    const write = { writes: [{ content: "a later\n", path: "out/a.md" }] };
    await expect(applyWorkspaceTransaction(root, write)).rejects.toBeInstanceOf(
      WorkspaceTransactionRecoveredError
    );
    expect(await snapshotTree(root)).toEqual(before);
    await applyWorkspaceTransaction(root, write);
    expect(await readFile(join(root, "out/a.md"), "utf8")).toBe("a later\n");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("recovery keeps a file that appeared at a target and keeps the journal that holds the original", async () => {
  const root = await seededRoot();
  try {
    await crashAt(root, { hook: "apply", index: 0 });
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(join(root, ".claude/settings.json"), "written after the crash\n");
    const failure = await recoverWorkspaceTransactions(root).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkspaceTransactionRecoveryError);
    const [journal] = await journalsAt(root);
    expect(String((failure as Error).message)).toContain(".claude/settings.json");
    expect(String((failure as Error).message)).toContain(`${journal}/preimages/000000-settings.json`);
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe("written after the crash\n");
    expect(await readFile(join(root, journal ?? "", "preimages/000000-settings.json"), "utf8")).toBe(USER_SETTINGS);
    // Everything else went back, and moving the newer file aside lets the next run finish.
    expect(await readFile(join(root, "skillset.lock"), "utf8")).toBe("lock before\n");
    await rename(join(root, ".claude/settings.json"), join(root, "settings.newer.json"));
    await recoverWorkspaceTransactions(root);
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(USER_SETTINGS);
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a write that swaps a file and a directory is rolled back from every point it can stop at", async () => {
  const points: CrashPoint[] = [
    ...[0, 1, 2, 3].map((index): CrashPoint => ({ hook: "preimage", index, plan: "shape" })),
    ...[0, 1, 2].map((index): CrashPoint => ({ hook: "write-install", index, plan: "shape" })),
    ...[1, 2, 3, 4, 5].map((index): CrashPoint => ({ fail: 5, hook: "rollback", index, plan: "shape" })),
  ];
  await inBatches(points, async (point) => {
    const root = await createTestFixtureRoot("transaction-shape-crash-");
    try {
      await seedShapeWorkspace(root);
      const before = await snapshotTree(root);
      await crashAt(root, point);
      const outcome = await recoverWorkspaceTransactions(root).then(() => "recovered", String);
      expect({ outcome, point, tree: await snapshotTree(root) }).toEqual({ outcome: "recovered", point, tree: before });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
}, 60_000);

async function expectPrefixRolledBack(point: CrashPoint): Promise<void> {
  const root = await createTestFixtureRoot("transaction-prefix-crash-");
  try {
    await seedPrefixWorkspace(root);
    const before = await snapshotTree(root);
    await crashAt(root, { ...point, plan: "prefix" });
    const outcome = await recoverWorkspaceTransactions(root).then(() => "recovered", String);
    expect({ outcome, point, tree: await snapshotTree(root) }).toEqual({ outcome: "recovered", point, tree: before });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test("a restored original that starts like its replacement survives a second interruption", async () => {
  // Three writes and three preimages go back, then the journal is removed.
  await inBatches([0, 1, 2, 3, 4, 5, 6], (index) => expectPrefixRolledBack({ fail: 3, hook: "rollback", index }));
}, 60_000);

test("without hard links, a file copy that stopped part-way is taken back in either direction", async () => {
  const points = [0, 1, 2, 3, 4, 5].flatMap((index) =>
    [false, true].map((partial): CrashPoint => ({ fail: 3, hook: "file-copy", index, partial }))
  );
  await inBatches(points, expectPrefixRolledBack);
}, 60_000);

test("a file created at a vacant target after the interruption is not taken for the transaction's own", async () => {
  await Promise.all(["", "f", "fresh"].map(async (content) => {
    const root = await createTestFixtureRoot("transaction-later-file-");
    try {
      await seedPrefixWorkspace(root);
      const before = await snapshotTree(root);
      await crashAt(root, { hook: "write-install", index: 1, plan: "prefix" });
      await writeFile(join(root, "p/fresh"), content);
      await recoverWorkspaceTransactions(root);
      expect(await snapshotTree(root)).toEqual({ ...before, "p/fresh": content });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }));
});

test("recovery leaves an installed copy that was edited since and finishes once it is moved aside", async () => {
  const root = await seededRoot();
  try {
    const before = await snapshotTree(root);
    await crashAt(root, { hook: "write-install", index: 2 });
    await writeFile(join(root, "source/notes-copy/NOTES.md"), "draft written after the crash\n");
    const failure = await recoverWorkspaceTransactions(root).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkspaceTransactionRecoveryError);
    expect(String(failure)).toContain("source/notes-copy");
    expect(await readFile(join(root, "source/notes-copy/NOTES.md"), "utf8")).toBe("draft written after the crash\n");
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(USER_SETTINGS);
    await rename(join(root, "source/notes-copy"), join(root, "kept-draft"));
    await recoverWorkspaceTransactions(root);
    await rm(join(root, "kept-draft"), { recursive: true });
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("an edit made in place while the target and the staged file are still one file is kept", async () => {
  for (const [index, path] of [[1, "out/a.md"], [3, "out/new/deep/fresh.md"]] as const) {
    const root = await seededRoot();
    try {
      const before = await snapshotTree(root);
      // The process ended after it linked the staged file to the target.
      await crashAt(root, { hook: "write-install", index });
      const [journal = ""] = await journalsAt(root);
      const staged = (await readdir(join(root, journal, "writes"))).find((name) => name.endsWith(basename(path)));
      await link(join(root, journal, "writes", staged ?? ""), join(root, path));
      await appendFile(join(root, path), "edited after the crash\n");
      const edited = await readFile(join(root, path), "utf8");
      const outcome = await recoverWorkspaceTransactions(root).then(() => "recovered", String);
      expect(await readFile(join(root, path), "utf8")).toBe(edited);
      if (before[path] !== undefined) {
        expect(outcome).toContain(path);
        await rm(join(root, path));
        await recoverWorkspaceTransactions(root);
      } else {
        expect(outcome).toBe("recovered");
        await rm(join(root, "out/new"), { recursive: true });
      }
      expect(await snapshotTree(root)).toEqual(before);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }
}, 60_000);

test("a rename that only changes case is undone when it stopped while taking the new name", async () => {
  for (const stage of ["linked", "copying"] as const) {
    const root = await createTestFixtureRoot("transaction-case-crash-");
    try {
      await mkdir(join(root, "docs"));
      await writeFile(join(root, "docs/readme.md"), "readme\n");
      const before = await snapshotTree(root);
      await crashAt(root, { hook: "apply", index: 0, plan: "case" });
      const [journal = ""] = await journalsAt(root);
      const [held = ""] = await readdir(join(root, journal, "preimages"));
      const staging = ".skillset-workspace-case-abc123";
      await mkdir(join(root, "docs", staging));
      await rename(join(root, journal, "preimages", held), join(root, "docs", staging, "README.md"));
      if (stage === "linked") {
        await link(join(root, "docs", staging, "README.md"), join(root, "docs/README.md"));
      } else {
        await mkdir(join(root, journal, "copying"));
        await writeFile(join(root, journal, "copying", `${staging}@README.md`), "");
        await writeFile(join(root, "docs/README.md"), "");
      }
      await recoverWorkspaceTransactions(root);
      expect({ stage, tree: await snapshotTree(root) }).toEqual({ stage, tree: before });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }
});

test("a file that is moved and rewritten goes back to its old name from every point it can stop at", async () => {
  const points: CrashPoint[] = [
    ...[0, 1, 2, 3].map((index): CrashPoint => ({ hook: "apply", index, plan: "rewrite" })),
    ...[0, 1].map((index): CrashPoint => ({ hook: "write-install", index, plan: "rewrite" })),
    ...[0, 1, 2, 3, 4, 5, 6].map((index): CrashPoint => ({ fail: 3, hook: "rollback", index, plan: "rewrite" })),
  ];
  await inBatches(points, async (point) => {
    const root = await createTestFixtureRoot("transaction-rewrite-crash-");
    try {
      await seedRewriteWorkspace(root);
      const before = await snapshotTree(root);
      await crashAt(root, point);
      const outcome = await recoverWorkspaceTransactions(root).then(() => "recovered", String);
      expect({ outcome, point, tree: await snapshotTree(root) }).toEqual({ outcome: "recovered", point, tree: before });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
}, 60_000);

test("a moved and rewritten file that was edited since is kept, and goes back once the edit is moved aside", async () => {
  const root = await createTestFixtureRoot("transaction-rewrite-edit-");
  try {
    await seedRewriteWorkspace(root);
    const before = await snapshotTree(root);
    // Both writes are installed and the second staged file is still to come,
    // so the first one is complete.
    await crashAt(root, { hook: "write-install", index: 1, plan: "rewrite" });
    const edited = (await readdir(join(root, "docs"))).find((name) => name === "README.md" || name === "b.md") ?? "";
    await writeFile(join(root, "docs", edited), "edited after the crash\n");
    const failure = await recoverWorkspaceTransactions(root).catch((error: unknown) => error);
    expect(String(failure)).toContain(`docs/${edited}`);
    expect(await readFile(join(root, "docs", edited), "utf8")).toBe("edited after the crash\n");
    await rm(join(root, "docs", edited));
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a second recovery leaves a file created under the new name after a case-only rename was undone", async () => {
  const root = await createTestFixtureRoot("transaction-case-later-");
  try {
    await seedRewriteWorkspace(root);
    const before = await snapshotTree(root);
    await crashAt(root, { hook: "write-install", index: 1, plan: "rewrite" });
    // Something occupies the other original, so the first recovery keeps the journal.
    await writeFile(join(root, "docs/a.md"), "blocks\n");
    await expect(recoverWorkspaceTransactions(root)).rejects.toBeInstanceOf(WorkspaceTransactionRecoveryError);
    if (await Bun.file(join(root, "docs/README.md")).exists()) return; // Names ignore case here.
    await writeFile(join(root, "docs/README.md"), "a later file\n");
    await rm(join(root, "docs/a.md"));
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual({ ...before, "docs/README.md": "a later file\n" });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a move whose undo failed once is undone by the next recovery", async () => {
  const root = await createTestFixtureRoot("transaction-undo-failed-");
  try {
    await seedRewriteWorkspace(root);
    const before = await snapshotTree(root);
    const plan: WorkspaceTransactionPlan = {
      moves: [
        { from: "docs/a.md", to: "docs/b.md" },
        { from: "docs/readme.md", to: "docs/README.md" },
      ],
      writes: [{ content: "new\n", path: "docs/new.md" }],
    };
    const failure = await applyWorkspaceTransaction(root, plan, {
      testHooks: {
        beforeRollback: (action) => {
          if (action.kind === "restore-move") throw new Error("injected undo failure");
        },
        beforeWriteInstall: () => {
          throw new Error("injected write failure");
        },
      },
    }).catch((error: unknown) => error);
    expect(String(failure)).toContain("injected undo failure");
    expect(await readFile(join(root, "docs/b.md"), "utf8")).toBe("a before\n");
    expect(await journalsAt(root)).toHaveLength(1);
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("an original with the same content as the file moved onto its path is not dropped", async () => {
  const root = await createTestFixtureRoot("transaction-same-content-");
  try {
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "docs/a.md"), "same\n");
    await writeFile(join(root, "docs/b.md"), "same\n");
    const before = await snapshotTree(root);
    const plan: WorkspaceTransactionPlan = {
      moves: [
        { from: "docs/a.md", to: "docs/b.md" },
        { from: "docs/b.md", to: "docs/c.md" },
      ],
      writes: [{ content: "new\n", path: "docs/new.md" }],
    };
    const failure = await applyWorkspaceTransaction(root, plan, {
      testHooks: {
        beforeRollback: (action) => {
          if (action.kind === "restore-move" && action.path === "docs/a.md") {
            throw new Error("injected undo failure");
          }
        },
        beforeWriteInstall: () => {
          throw new Error("injected write failure");
        },
      },
    }).catch((error: unknown) => error);
    expect(String(failure)).toContain("injected undo failure");
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("recovery leaves a file at the new name alone once the original was returned by hand", async () => {
  const root = await createTestFixtureRoot("transaction-returned-by-hand-");
  try {
    await seedRewriteWorkspace(root);
    const before = await snapshotTree(root);
    await crashAt(root, { hook: "write-install", index: 0, plan: "move" });
    await writeFile(join(root, "docs/c.md"), "c before\n");
    await writeFile(join(root, "docs/d.md"), "user work\n");
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual({ ...before, "docs/d.md": "user work\n" });
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a moved directory stays in place while an edited file inside it blocks its original", async () => {
  const root = await seededRoot();
  try {
    const before = await snapshotTree(root);
    await crashAt(root, { hook: "apply", index: OPERATION_COUNT - 1 });
    await writeFile(join(root, "source/audit/SKILL.md"), "edited after the crash\n");
    const failure = await recoverWorkspaceTransactions(root).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkspaceTransactionRecoveryError);
    expect(String(failure)).toContain("source/audit/SKILL.md");
    expect(await readFile(join(root, "source/audit/SKILL.md"), "utf8")).toBe("edited after the crash\n");
    expect(await readdir(join(root, "source"))).not.toContain("review");
    await rm(join(root, "source/audit/SKILL.md"));
    await recoverWorkspaceTransactions(root);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("without hard links, an empty file that replaced an unfinished copy is kept", async () => {
  const root = await createTestFixtureRoot("transaction-empty-file-");
  try {
    await seedPrefixWorkspace(root);
    const before = await snapshotTree(root);
    // The second copy is the new file; its identity is recorded by then.
    await crashAt(root, { hook: "file-copy", index: 1, plan: "prefix" });
    await rename(join(root, "p/fresh"), join(root, "p/partial"));
    await writeFile(join(root, "p/fresh"), "");
    await recoverWorkspaceTransactions(root);
    await rm(join(root, "p/partial"));
    expect(await snapshotTree(root)).toEqual({ ...before, "p/fresh": "" });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a journal without a manifest is reported, never acted on, and stops the next write", async () => {
  const root = await seededRoot();
  try {
    const journal = ".skillset-workspace-transaction-abc123";
    await mkdir(join(root, journal, "preimages"), { recursive: true });
    await writeFile(join(root, journal, "preimages/000004-settings.json"), "stranded\n");
    const before = await snapshotTree(root);
    const report = await recoverWorkspaceTransactions(root);
    expect(report.unresolved).toMatchObject([
      { entries: ["preimages/000004-settings.json"], journal, state: "unverified" },
    ]);
    await expect(
      applyWorkspaceTransaction(root, { writes: [{ content: "a later\n", path: "out/a.md" }] })
    ).rejects.toBeInstanceOf(WorkspaceTransactionBlockedError);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a journal whose manifest this user did not seal is reported with its path mapping and left untouched", async () => {
  const root = await seededRoot();
  try {
    await crashAt(root, { hook: "apply", index: 0 });
    const [journal] = await journalsAt(root);
    const manifestPath = join(root, journal ?? "", JOURNAL_MANIFEST_FILE);
    const document = JSON.parse(await readFile(manifestPath, "utf8")) as { body: { preimages: { path: string }[] } };
    const [first] = document.body.preimages;
    if (first !== undefined) first.path = "redirected.json";
    await writeFile(manifestPath, JSON.stringify(document));
    const before = await snapshotTree(root);
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack).toEqual([]);
    expect(report.unresolved).toMatchObject([{ journal, state: "unverified" }]);
    expect(report.unresolved[0]?.entries[0]).toBe("preimages/000000-settings.json -> redirected.json");
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a journal from another host is reported with its path mapping and left untouched", async () => {
  const root = await seededRoot();
  try {
    await crashAt(root, { hook: "apply", index: 0 });
    const [journal] = await journalsAt(root);
    const [finding] = await inspectWorkspaceTransactions(root);
    if (finding?.manifest === undefined || journal === undefined) throw new Error("expected a sealed manifest");
    // Seal the same manifest again as its owner on another host would have.
    const resolvedRoot = await realpath(root);
    await publishJournalManifest(resolvedRoot, join(resolvedRoot, journal), {
      ...finding.manifest,
      owner: { ...finding.manifest.owner, hostname: "another-host.example" },
    });
    const before = await snapshotTree(root);
    const report = await recoverWorkspaceTransactions(root);
    expect(report.rolledBack).toEqual([]);
    expect(report.unresolved).toMatchObject([{ journal, state: "foreign-host" }]);
    expect(report.unresolved[0]?.entries).toContain("preimages/000000-settings.json -> .claude/settings.json");
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a second writer is refused while the first is running and changes nothing", async () => {
  const root = await seededRoot();
  try {
    let released = (): void => undefined;
    const gate = new Promise<void>((resolve) => { released = resolve; });
    let reached = (): void => undefined;
    const atGate = new Promise<void>((resolve) => { reached = resolve; });
    const first = applyWorkspaceTransaction(root, crashPlan, {
      testHooks: {
        beforeWriteInstall: async (path) => {
          if (path !== "out/b.md") return;
          reached();
          await gate;
        },
      },
    });
    await atGate;
    const during = await snapshotTree(root);
    await expect(
      applyWorkspaceTransaction(root, { writes: [{ content: "second\n", path: "second.md" }] })
    ).rejects.toBeInstanceOf(WorkspaceTransactionBusyError);
    await expect(recoverWorkspaceTransactions(root)).rejects.toBeInstanceOf(WorkspaceTransactionBusyError);
    expect(await snapshotTree(root)).toEqual(during);
    released();
    await first;
    expect(await readFile(join(root, "out/b.md"), "utf8")).toBe("b after\n");
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("an interrupt between operations rolls the transaction back and leaves no journal", async () => {
  for (const hook of ["beforePreimageStage", "beforeWriteInstall"] as const) {
    const root = await seededRoot();
    try {
      const before = await snapshotTree(root);
      const interrupt = createWorkspaceTransactionInterrupt();
      let calls = 0;
      const failure = await runWithWorkspaceTransactionInterrupt(interrupt, () =>
        applyWorkspaceTransaction(root, crashPlan, {
          testHooks: {
            [hook]: () => {
              calls += 1;
              expect(interrupt.activeCount).toBe(1);
              // Asking twice is the same as asking once.
              if (calls === 3) { interrupt.interrupt("SIGINT"); interrupt.interrupt("SIGTERM"); }
            },
          },
        })
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(WorkspaceTransactionInterruptedError);
      expect(String((failure as Error).message)).toContain("SIGINT");
      expect(interrupt.activeCount).toBe(0);
      expect(await snapshotTree(root)).toEqual(before);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }
});

test("an explicit signal stops the transaction, and an interrupt after the commit point does not undo it", async () => {
  const root = await seededRoot();
  try {
    const before = await snapshotTree(root);
    const controller = new AbortController();
    await expect(applyWorkspaceTransaction(root, crashPlan, {
      signal: controller.signal,
      testHooks: { beforeApply: (_operation, index) => { if (index === 4) controller.abort(); } },
    })).rejects.toBeInstanceOf(WorkspaceTransactionInterruptedError);
    expect(await snapshotTree(root)).toEqual(before);

    const late = new AbortController();
    await applyWorkspaceTransaction(root, crashPlan, {
      signal: late.signal,
      testHooks: { beforeJournalRemoval: () => late.abort() },
    });
    expect(await readFile(join(root, "skillset.lock"), "utf8")).toBe("lock after\n");
    expect(await readdir(root)).not.toContain("stale");
    expect(await journalsAt(root)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
