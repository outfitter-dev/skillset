import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { expectProcessGone } from "../../../../scripts/test-helpers/process";

const CHILD = join(import.meta.dir, "workspace-write-signals-child.ts");
const SETTINGS = '{ "permissions": { "deny": ["Read(./.env)"] } }\n';

async function waitForFile(path: string): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    if (await Bun.file(path).exists()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${path}`);
}

async function runChild(mode: "idle" | "late" | "write", signals: readonly NodeJS.Signals[]) {
  const fixture = await createTestFixtureRoot("workspace-write-signals-");
  const root = join(fixture, "workspace");
  const ready = join(fixture, "ready");
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(join(root, ".claude/settings.json"), SETTINGS);
  await writeFile(join(root, "a.md"), "a before\n");
  await writeFile(join(root, "b.md"), "b before\n");
  await writeFile(join(root, "stale.md"), "stale\n");
  const child = Bun.spawn([process.execPath, CHILD, mode, root, ready], { stderr: "pipe", stdout: "pipe" });
  await waitForFile(ready);
  const startedAt = performance.now();
  for (const [index, signal] of signals.entries()) {
    if (index > 0) await Bun.sleep(50);
    child.kill(signal);
  }
  const exitCode = await child.exited;
  await expectProcessGone(child.pid);
  return {
    elapsedMs: performance.now() - startedAt,
    exitCode,
    fixture,
    root,
    signalCode: child.signalCode,
    stderr: await new Response(child.stderr).text(),
    stdout: await new Response(child.stdout).text(),
  };
}

async function expectWorkspaceUnchanged(root: string): Promise<void> {
  expect((await readdir(root)).toSorted()).toEqual([".claude", "a.md", "b.md", "stale.md"]);
  expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(SETTINGS);
  expect(await readFile(join(root, "a.md"), "utf8")).toBe("a before\n");
  expect(await readFile(join(root, "b.md"), "utf8")).toBe("b before\n");
  expect(await readFile(join(root, "stale.md"), "utf8")).toBe("stale\n");
}

test("the same interrupt delivered twice during a workspace write rolls it back and ends with that signal", async () => {
  const result = await runChild("write", ["SIGINT", "SIGINT"]);
  try {
    expect({ exitCode: result.exitCode, signalCode: result.signalCode }).toEqual({ exitCode: 130, signalCode: "SIGINT" });
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("interrupted by SIGINT; the unfinished write was rolled back");
    await expectWorkspaceUnchanged(result.root);
  } finally {
    await rm(result.fixture, { force: true, recursive: true });
  }
});

test("a termination request during a workspace write rolls it back and ends with that signal", async () => {
  const result = await runChild("write", ["SIGTERM"]);
  try {
    expect(result.signalCode).toBe("SIGTERM");
    expect(result.stdout).toBe("");
    await expectWorkspaceUnchanged(result.root);
  } finally {
    await rm(result.fixture, { force: true, recursive: true });
  }
});

test("a signal with no workspace write running ends the command at once", async () => {
  const result = await runChild("idle", ["SIGTERM"]);
  try {
    expect(result.signalCode).toBe("SIGTERM");
    expect(result.elapsedMs).toBeLessThan(5_000);
    await expectWorkspaceUnchanged(result.root);
  } finally {
    await rm(result.fixture, { force: true, recursive: true });
  }
});

test("a signal that arrives once a workspace write can no longer stop keeps the write and still ends with that signal", async () => {
  const result = await runChild("late", ["SIGINT"]);
  try {
    expect({ exitCode: result.exitCode, signalCode: result.signalCode }).toEqual({ exitCode: 130, signalCode: "SIGINT" });
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("interrupted by SIGINT; the write had already finished and is kept");
    expect((await readdir(result.root)).toSorted()).toEqual([".claude", "a.md", "b.md"]);
    expect(await readFile(join(result.root, "a.md"), "utf8")).toBe("a after\n");
  } finally {
    await rm(result.fixture, { force: true, recursive: true });
  }
});
