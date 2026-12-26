import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";

import {
  createWorkspaceTransactionInterrupt,
  runWithWorkspaceTransactionInterrupt,
} from "@skillset/core/internal/workspace-transaction-interrupt";

import { buildSkillset } from "@skillset/core";

import { addChangeEntry } from "../change-workflow";
import { applyRelease, planRelease } from "../release";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
} from "../../../../scripts/test-helpers/git-remote";

const CHANGES = ".skillset/changes";
// The ended process cannot release its ledger lock; a short lease lets the
// rerun take it over without waiting out the default one.
const lock = { leaseMs: 1 };

test("release apply rerun after an ended process records the release once", async () => {
  const root = await releaseFixture();
  const added = await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "Pending change applied by a release whose process ended early." },
    scopes: ["skill:demo"],
  });

  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");
  expect(exitCode).not.toBe(0);
  // The records are on disk and the pending file is still there.
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);
  expect(await Bun.file(join(root, added.entry.path)).exists()).toBe(true);

  const plan = await planRelease(root);
  expect(plan.entries).toEqual([]);
  expect(plan.scopes).toEqual([]);

  await Bun.sleep(20);
  const report = await applyRelease(root, { lock });
  expect(report.files).toContain(added.entry.path);
  expect(report.renderedFiles).toBeGreaterThan(0);

  expect(await Bun.file(join(root, added.entry.path)).exists()).toBe(false);
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);
  expect(await jsonl(root, "history.jsonl")).toHaveLength(1);
  const ledger = await jsonl(root, "ledger.jsonl");
  expect(ledger.filter((event) => event.type === "release.applied")).toHaveLength(1);
  expect(await pendingEventFiles(root)).toEqual([]);
  expect(await readFile(join(root, CHANGES, "state.json"), "utf8")).toContain('"0.1.1"');
  expect(await readFile(join(root, CHANGES, "state.json"), "utf8")).not.toContain('"0.1.2"');

  // Nothing is left to apply, and a third run changes nothing.
  const settled = await applyRelease(root, { lock });
  expect(settled.files).toEqual([]);
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);
}, 120_000);

test.each(["build", "restore"])("release apply rerun builds the output of a release that ended during its %s", async (stage) => {
  const root = await releaseFixture();
  await buildSkillset(root);
  await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "Pending change whose release ended during its build." },
    scopes: ["skill:demo"],
  });
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root, stage],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");
  const output = join(root, ".claude/skills/demo/SKILL.md");
  expect(await readFile(output, "utf8")).not.toContain("0.1.1");

  await Bun.sleep(20);
  const report = await applyRelease(root, { lock });
  expect(report.files).toContain(".claude/skills/demo/SKILL.md");
  expect(await readFile(output, "utf8")).toContain("0.1.1");
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);

  // Finished: a later run neither builds nor records anything.
  await writeFile(join(root, ".skillset/skills/demo/SKILL.md"), skill("Edited after the release."), "utf8");
  expect((await applyRelease(root, { lock })).files).toEqual([]);
  expect(await readFile(output, "utf8")).not.toContain("Edited after the release.");
}, 120_000);

test.each(["ledger", "history", "state"])("release apply rerun completes the records of a run that ended after %s", async (stage) => {
  const root = await releaseFixture();
  const active = await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "Pending change whose release ended between its records." },
    scopes: ["skill:demo"],
  });
  const planned = await planRelease(root);
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root, stage],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");
  expect(await jsonl(root, "releases.jsonl")).toEqual([]);

  await Bun.sleep(20);
  await applyRelease(root, { lock });
  const [event, ...more] = (await jsonl(root, "ledger.jsonl")).filter((record) => record.type === "release.applied");
  expect(more).toEqual([]);
  expect((await jsonl(root, "history.jsonl")).map((record) => record.id)).toEqual([active.entry.id]);
  expect(await jsonl(root, "releases.jsonl")).toMatchObject([{
    appliedAt: event?.createdAt,
    entries: [active.entry.id],
    id: planned.releaseId,
    scopes: planned.scopes.map((scope) => ({
      bump: "patch",
      entries: [active.entry.id],
      nextVersion: "0.1.1",
      previousVersion: "0.1.0",
      scope: scope.scope,
      sourceHash: scope.sourceHash,
    })),
  }]);
  const state = await readFile(join(root, CHANGES, "state.json"), "utf8");
  expect(state).toContain('"0.1.1"');
  expect(state).not.toContain('"0.1.2"');
}, 120_000);

test("release apply rerun keeps the one release record that a stopped rollback left without its ledger event", async () => {
  const root = await releaseFixture();
  await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "Pending change whose release was being taken back." },
    scopes: ["skill:demo"],
  });
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root, "releases"],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");
  const ledger = join(root, CHANGES, "ledger.jsonl");
  const lines = (await readFile(ledger, "utf8")).split("\n");
  await writeFile(ledger, lines.filter((line) => !line.includes('"release.applied"')).join("\n"));
  // Back to where the release started, except for its history and release records.
  await rm(join(root, CHANGES, "state.json"));

  await Bun.sleep(20);
  await applyRelease(root, { lock });
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(1);
  expect(await jsonl(root, "history.jsonl")).toHaveLength(1);
  expect((await jsonl(root, "ledger.jsonl")).filter((event) => event.type === "release.applied")).toHaveLength(1);
}, 120_000);

test("release apply rerun applies a change added after the ended run and still records the first one once", async () => {
  const root = await releaseFixture();
  const first = await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "First pending change, applied by the run that ended early." },
    scopes: ["skill:demo"],
  });
  const child = Bun.spawn({
    cmd: [process.execPath, join(import.meta.dir, "release-apply-crash-child.ts"), root],
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(child.signalCode, stderr).toBe("SIGKILL");

  await Bun.sleep(20);
  await writeFile(join(root, ".skillset/skills/demo/SKILL.md"), skill("Changed again after the ended run."), "utf8");
  const second = await addChangeEntry(root, {
    bump: "minor",
    lock,
    reason: { kind: "inline", value: "Second pending change, added after the run that ended early." },
    scopes: ["skill:demo"],
  });

  const plan = await planRelease(root);
  expect(plan.entries.map((entry) => entry.id)).toEqual([second.entry.id]);

  await applyRelease(root, { lock });
  expect(await Bun.file(join(root, first.entry.path)).exists()).toBe(false);
  expect(await Bun.file(join(root, second.entry.path)).exists()).toBe(false);
  const history = await jsonl(root, "history.jsonl");
  expect(history.map((record) => record.id)).toEqual([first.entry.id, second.entry.id]);
  expect(await jsonl(root, "releases.jsonl")).toHaveLength(2);
  expect(await readFile(join(root, CHANGES, "state.json"), "utf8")).toContain('"0.2.0"');
}, 120_000);

async function releaseFixture(): Promise<string> {
  const disposableRoot = await createTestGitFixtureRoot("skillset-release-interrupted-");
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  await mkdir(join(root, ".skillset/skills/demo"), { recursive: true });
  await writeFile(join(root, "skillset.yaml"), "skillset:\n  name: release-interrupted\nclaude: true\ncodex: false\n", "utf8");
  await writeFile(join(root, ".skillset/skills/demo/SKILL.md"), skill("Changed before the release."), "utf8");
  await initializeTestGitRepository(root, { disposableRoot });
  return root;
}

async function jsonl(root: string, name: string): Promise<readonly { readonly createdAt?: string; readonly id?: string; readonly type?: string }[]> {
  const file = Bun.file(join(root, CHANGES, name));
  if (!(await file.exists())) return [];
  return (await file.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line): { readonly id?: string; readonly type?: string } => JSON.parse(line));
}

async function pendingEventFiles(root: string): Promise<readonly string[]> {
  try {
    return await readdir(join(root, CHANGES, "events"));
  } catch {
    return [];
  }
}

function skill(body: string): string {
  return `---\nname: demo\ndescription: Demo.\n---\n\n${body}\n`;
}

test("release apply asked to stop between steps restores the pending change and its records", async () => {
  const root = await releaseFixture();
  const added = await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: "Pending change whose release is asked to stop midway." },
    scopes: ["skill:demo"],
  });
  const interrupt = createWorkspaceTransactionInterrupt();

  await expect(runWithWorkspaceTransactionInterrupt(interrupt, () => applyRelease(root, {
    afterAppend: async () => {
      expect(interrupt.activeCount).toBe(1);
      interrupt.interrupt("SIGINT");
      interrupt.interrupt("SIGINT");
    },
  }))).rejects.toThrow("workspace transaction interrupted by SIGINT");

  expect(interrupt.activeCount).toBe(0);
  expect(await Bun.file(join(root, added.entry.path)).exists()).toBe(true);
  expect(await jsonl(root, "releases.jsonl")).toEqual([]);
  expect(await jsonl(root, "history.jsonl")).toEqual([]);
  expect((await planRelease(root)).entries.map((entry) => entry.id)).toEqual([added.entry.id]);
}, 120_000);
