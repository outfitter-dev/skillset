import { expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  journalsAt,
  seedCrashWorkspace,
  snapshotTree,
  USER_SETTINGS,
} from "../../../../packages/core/src/__tests__/workspace-transaction-crash-child";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { expectProcessGone } from "../../../../scripts/test-helpers/process";
import { WorkspaceTransactionBlockedError } from "@skillset/core/internal/workspace-transaction";

import { parseCliRequest } from "../cli-args";
import { settleInterruptedWorkspaceWrites } from "../workspace-recovery";

const CRASH_CHILD = join(
  import.meta.dir,
  "../../../../packages/core/src/__tests__/workspace-transaction-crash-child.ts"
);

/** A workspace whose last write was killed after every replaced file had left its path. */
async function interruptedWorkspace(): Promise<{ readonly before: Record<string, string>; readonly root: string }> {
  const root = await createTestFixtureRoot("workspace-recovery-");
  await seedCrashWorkspace(root);
  const before = await snapshotTree(root);
  const child = Bun.spawn(
    [process.execPath, CRASH_CHILD, root, JSON.stringify({ hook: "write-install", index: 2 })],
    { stderr: "ignore", stdout: "ignore" }
  );
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
  await expectProcessGone(child.pid);
  return { before, root };
}

function capture(): { readonly text: () => string; readonly write: (chunk: string) => boolean } {
  let text = "";
  return { text: () => text, write: (chunk) => { text += chunk; return true; } };
}

test("a read-only command reports an interrupted write with its path mapping and changes nothing", async () => {
  const { root } = await interruptedWorkspace();
  try {
    const during = await snapshotTree(root);
    const [journal] = await journalsAt(root);
    const stderr = capture();
    const args = ["status", "--root", root];
    const summary = await settleInterruptedWorkspaceWrites(parseCliRequest(args), args, stderr);
    expect(summary).toEqual({ pending: true });
    expect(stderr.text()).toContain(`${journal} holds the files it had set aside`);
    expect(stderr.text()).toContain("preimages/000000-settings.json -> .claude/settings.json");
    expect(stderr.text()).toContain("skillset build --yes");
    expect(await snapshotTree(root)).toEqual(during);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a confirmed write rolls the interrupted write back before it starts and says so", async () => {
  const { before, root } = await interruptedWorkspace();
  try {
    const stderr = capture();
    const args = ["build", "--yes", "--root", root];
    const summary = await settleInterruptedWorkspaceWrites(parseCliRequest(args), args, stderr);
    expect(summary).toEqual({ pending: false });
    expect(stderr.text()).toContain("rolled back an interrupted skillset operation");
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(USER_SETTINGS);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover without a record is reported by read-only commands and stops a confirmed write", async () => {
  const root = await createTestFixtureRoot("workspace-recovery-");
  try {
    await seedCrashWorkspace(root);
    const journal = ".skillset-workspace-transaction-older1";
    await mkdir(join(root, journal, "preimages"), { recursive: true });
    await writeFile(join(root, journal, "preimages/000251-settings.json"), "stranded\n");
    const before = await snapshotTree(root);
    const stderr = capture();
    const status = ["status", "--root", root];
    expect(await settleInterruptedWorkspaceWrites(parseCliRequest(status), status, stderr)).toEqual({ pending: true });
    expect(stderr.text()).toContain(`${journal} holds files that an unfinished skillset operation set aside`);
    expect(stderr.text()).toContain("it has no manifest");
    expect(stderr.text()).toContain("preimages/000251-settings.json");
    expect(stderr.text()).toContain("git status");
    const build = ["build", "--yes", "--root", root];
    const failure = await settleInterruptedWorkspaceWrites(parseCliRequest(build), build, capture()).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(WorkspaceTransactionBlockedError);
    expect(String((failure as Error).message)).toContain(`delete ${journal} and run the command again`);
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover whose record cannot be verified stops a confirmed write and names every held file", async () => {
  const { root } = await interruptedWorkspace();
  try {
    const [journal] = await journalsAt(root);
    const manifestPath = join(root, journal ?? "", "journal.json");
    const document = JSON.parse(await readFile(manifestPath, "utf8")) as { seal?: string };
    delete document.seal;
    await writeFile(manifestPath, JSON.stringify(document));
    const during = await snapshotTree(root);
    const stderr = capture();
    const check = ["check", "--root", root];
    expect(await settleInterruptedWorkspaceWrites(parseCliRequest(check), check, stderr)).toEqual({ pending: true });
    expect(stderr.text()).toContain("skillset does not write to this workspace until the directory is gone");
    const build = ["build", "--yes", "--root", root];
    const failure = await settleInterruptedWorkspaceWrites(parseCliRequest(build), build, capture()).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(WorkspaceTransactionBlockedError);
    const message = String((failure as Error).message);
    expect(message).toContain("preimages/000000-settings.json -> .claude/settings.json");
    expect(message).toContain("could not be verified, so check each one");
    expect(await snapshotTree(root)).toEqual(during);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("a leftover that holds nothing is removed by a confirmed write without a report", async () => {
  const root = await createTestFixtureRoot("workspace-recovery-");
  try {
    await seedCrashWorkspace(root);
    const before = await snapshotTree(root);
    await mkdir(join(root, ".skillset-workspace-transaction-empty1"));
    const stderr = capture();
    const build = ["build", "--yes", "--root", root];
    expect(await settleInterruptedWorkspaceWrites(parseCliRequest(build), build, stderr)).toEqual({ pending: false });
    expect(stderr.text()).toBe("");
    expect(await snapshotTree(root)).toEqual(before);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
