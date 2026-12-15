import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { expect, test } from "bun:test";

import { gitSafeEnv } from "@skillset/core/internal/git-env";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
  runTestGit,
} from "../test-helpers/git-remote";

const comparison = resolve(import.meta.dir, "../compare-terminology.ts");

async function preview(cwd: string) {
  const child = Bun.spawn([process.execPath, comparison], {
    cwd,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output: stdout + stderr };
}

test("the terminology comparison only reads indexed paths, even when none qualify", async () => {
  const disposableRoot = await createTestGitFixtureRoot("skillset-terminology-");
  const root = join(disposableRoot, "repo");
  await mkdir(root);
  await writeFile(join(root, "ropes.toml"), `pilot = 0
[markdown]
enabled = false
preset = false
[toml]
enabled = false
[terminology]
enabled = true
[[terminology.rules]]
id = "retired-name"
term = "oldName"
replacement = "currentName"
`);
  await initializeTestGitRepository(root, { disposableRoot });
  const path = "with spaces.ts";
  await writeFile(join(root, path), "const oldName = true;\n");
  expect((await preview(root)).code).toBe(0);

  await runTestGit(root, "add", "--", path);
  const staged = await preview(root);
  expect(staged.code).toBe(1);
  expect(staged.output).toContain(path);
  expect(staged.output).toContain("currentName");

  // Both checks read current contents, even if the index still has the old spelling.
  await writeFile(join(root, path), "const currentName = true;\n");
  await writeFile(join(root, "other.ts"), "const oldName = true;\n");
  expect((await preview(root)).code).toBe(0);
});
