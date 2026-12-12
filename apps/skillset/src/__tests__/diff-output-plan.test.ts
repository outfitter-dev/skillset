import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildSkillsetResult } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

const cli = path.join(import.meta.dir, "../cli.ts");
const source = ".skillset/skills/demo/SKILL.md";
const output = ".agents/skills/demo/SKILL.md";

const fixture = async (): Promise<string> => {
  const root = await createTestFixtureRoot("diff-output-plan-");
  await Bun.write(
    path.join(root, "skillset.yaml"),
    "compile:\n  targets: [codex]\n  session_start_hook: off\n"
  );
  await Bun.write(
    path.join(root, source),
    "---\nname: demo\ndescription: Demo skill\n---\n\nBody.\n"
  );
  return root;
};

const run = async (
  root: string
): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> => {
  const child = Bun.spawn([process.execPath, cli, "diff", "--root", root], {
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stderr, stdout };
};

test("diff presents new, source-ahead, and output-changed paths from output-state authority", async () => {
  const root = await fixture();

  const first = await run(root);
  expect(first.exitCode).toBe(0);
  expect(first.stderr).toBe("");
  expect(first.stdout).toContain("skillset: output plan");
  expect(first.stdout).toContain(
    `new output: ${output} [agent-skills baseline + codex delta]`
  );
  expect(first.stdout).toContain("standards: active agent-skills (repo)");
  expect(first.stdout).toContain(
    "skillset: 2 added, 0 changed, 0 missing, 0 removed"
  );

  const initialBuild = await buildSkillsetResult(root);
  expect(initialBuild.ok).toBe(true);
  await writeFile(
    path.join(root, source),
    `${await readFile(path.join(root, source), "utf-8")}Source edit.\n`,
    "utf-8"
  );
  const sourceAhead = await run(root);
  expect(sourceAhead.exitCode).toBe(0);
  expect(sourceAhead.stdout).toContain(
    `source ahead: ${output} [agent-skills baseline + codex delta]`
  );

  const sourceBuild = await buildSkillsetResult(root);
  expect(sourceBuild.ok).toBe(true);
  await writeFile(
    path.join(root, output),
    `${await readFile(path.join(root, output), "utf-8")}Output edit.\n`,
    "utf-8"
  );
  const outputChanged = await run(root);
  expect(outputChanged.exitCode).toBe(0);
  expect(outputChanged.stdout).toContain(
    `output changed: ${output} [agent-skills baseline + codex delta]`
  );
});

test("diff labels unmanaged collisions, exits nonzero, and does not suggest a refused write", async () => {
  const root = await fixture();
  await Bun.write(path.join(root, output), "Unmanaged authored material.\n");

  const result = await run(root);

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain(
    `unmanaged collision: ${output} [agent-skills baseline + codex delta]`
  );
  expect(result.stdout).toContain(
    "resolve the reported blockers before applying"
  );
  expect(result.stdout).toContain(
    "skillset: 1 added, 1 changed, 0 missing, 0 removed"
  );
  expect(result.stdout).not.toContain("run skillset build --yes to apply");
});
