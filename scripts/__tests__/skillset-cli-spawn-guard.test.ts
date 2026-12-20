import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

// SET-629: every test that starts the Skillset CLI goes through
// `skillsetCliArgv` in scripts/test-helpers/skillset-cli.ts, which runs a binary
// compiled once per test sandbox. Tests that genuinely need the source
// entrypoint path import `SKILLSET_SOURCE_ENTRYPOINT` and are listed below with
// the reason, so the source-entrypoint tier stays small and visible.

const repoRoot = resolve(import.meta.dir, "../..");
const HELPER = "scripts/test-helpers/skillset-cli.ts";
const THIS_FILE = "scripts/__tests__/skillset-cli-spawn-guard.test.ts";

/** Files that may name the CLI source entrypoint, each with its reason. */
const SOURCE_ENTRYPOINT_TIER: ReadonlyMap<string, string> = new Map([
  ["apps/skillset/src/__tests__/diff-output-plan.test.ts", "imports the CLI in-process"],
  ["apps/skillset/src/__tests__/hooks-setup.test.ts", "asserts the hook command records the path the CLI ran from"],
  ["apps/skillset/src/__tests__/interactive-cli-pty.test.ts", "PTY driver starts the source entrypoint"],
  ["apps/skillset/src/__tests__/lookup-pty.test.ts", "PTY driver starts the source entrypoint"],
  ["apps/skillset/src/__tests__/marketplace-pty.test.ts", "PTY driver starts the source entrypoint"],
  ["apps/skillset/src/__tests__/reconcile-pty.test.ts", "PTY driver starts the source entrypoint"],
  ["apps/skillset/src/__tests__/status-informational.test.ts", "imports the CLI in-process"],
  ["apps/skillset/src/__tests__/status-workspace-reads.test.ts", "imports the CLI in-process"],
  ["scripts/__tests__/skillset-cli-helper.test.ts", "asserts the helper's source fallback outside a test sandbox"],
]);

/** Files that mention the entrypoint's path without starting the CLI from it. */
const NOT_A_SPAWN: ReadonlyMap<string, string> = new Map([
  ["apps/skillset/src/__tests__/runtime-hooks.test.ts", "writes a stand-in entrypoint into a fixture checkout"],
  ["apps/skillset/src/__tests__/standard-profile-bundle.test.ts", "bundles the entrypoint without running it"],
  ["scripts/__tests__/bootstrap.test.ts", "writes a stand-in entrypoint into a fixture checkout"],
  ["scripts/__tests__/distribution-conformance.test.ts", "proves the shipped package entrypoints, a process boundary of its own"],
]);

// Ways a test can build the path to apps/skillset/src/cli.ts.
// Prose and fixture data that merely mention the path are not matched.
const ENTRYPOINT_PATH = new RegExp(
  [
    String.raw`["']\.\.\/cli\.ts["']`,
    String.raw`["']\.\.["'],\s*["']cli\.ts["']`,
    String.raw`["']src["'],\s*["']cli\.ts["']`,
    String.raw`(?:join|resolve)\([^\n]*?["'](?:\.\/)?apps\/skillset\/src\/cli\.ts["']`,
    String.raw`(?:"bun"|process\.execPath),\s*["'](?:\.\/)?apps\/skillset\/src\/cli\.ts["']`,
  ].join("|")
);

async function testFiles(): Promise<string[]> {
  const files: string[] = [];
  for await (const file of new Bun.Glob("{apps,packages,scripts}/**/*.ts").scan({ cwd: repoRoot })) {
    if (file.includes("node_modules/")) continue;
    if (!file.endsWith(".test.ts") && !file.includes("/__tests__/")) continue;
    files.push(file);
  }
  return files.sort();
}

test("tests start the Skillset CLI through the shared helper", async () => {
  const offenders: string[] = [];
  const tierUsers = new Set<string>();
  for (const file of await testFiles()) {
    if (file === THIS_FILE) continue;
    const text = await readFile(resolve(repoRoot, file), "utf8");
    if (text.includes("SKILLSET_SOURCE_ENTRYPOINT")) {
      tierUsers.add(file);
      if (!SOURCE_ENTRYPOINT_TIER.has(file)) {
        offenders.push(`${file}: uses SKILLSET_SOURCE_ENTRYPOINT outside the source-entrypoint tier; use skillsetCliArgv() or add it to the tier with a reason`);
      }
    }
    if (ENTRYPOINT_PATH.test(text) && !NOT_A_SPAWN.has(file)) {
      offenders.push(`${file}: builds the CLI entrypoint path; use skillsetCliArgv() from ${HELPER}`);
    }
  }
  expect(offenders).toEqual([]);
  // Keep the tier list exact so it shrinks as tests move off the source path.
  expect([...tierUsers].sort()).toEqual([...SOURCE_ENTRYPOINT_TIER.keys()].sort());
});

test("the allowlists name files that still exist", async () => {
  const files = new Set(await testFiles());
  for (const file of [...SOURCE_ENTRYPOINT_TIER.keys(), ...NOT_A_SPAWN.keys()]) {
    expect(files.has(file)).toBe(true);
  }
});

test("the entrypoint pattern catches spawn paths and ignores prose", () => {
  for (const spawn of [
    `join(import.meta.dir, "..", "cli.ts")`,
    `path.join(import.meta.dir, "../cli.ts")`,
    `resolve(import.meta.dir, "../cli.ts")`,
    `["bun", "apps/skillset/src/cli.ts", "--version"]`,
    `[process.execPath, "./apps/skillset/src/cli.ts"]`,
    `join(process.cwd(), "apps/skillset/src/cli.ts")`,
    `join(repoRoot, "apps", "skillset", "src", "cli.ts")`,
  ]) {
    expect(ENTRYPOINT_PATH.test(spawn)).toBe(true);
  }
  for (const prose of [
    `"Run bun ./apps/skillset/src/cli.ts check --ci"`,
    `{ path: "apps/skillset/src/cli.ts", status: "M" }`,
    `"create-cli.ts"`,
    `join(import.meta.dir, "..", "draft-cli.ts")`,
  ]) {
    expect(ENTRYPOINT_PATH.test(prose)).toBe(false);
  }
});
