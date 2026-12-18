import { expect, test } from "bun:test";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildSkillsetResult } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { SKILLSET_SOURCE_ENTRYPOINT, skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const cli = SKILLSET_SOURCE_ENTRYPOINT;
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
  const child = Bun.spawn([...skillsetCliArgv(), "diff", "--root", root], {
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
    `+ ${output} [agent-skills baseline + codex delta] — new output`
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
    `~ ${output} [agent-skills baseline + codex delta] — source ahead`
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
    `~ ${output} [agent-skills baseline + codex delta] — output changed`
  );
});

test("diff marks a missing managed file and simultaneous edits as output changes", async () => {
  const root = await fixture();
  const build = await buildSkillsetResult(root);
  expect(build.ok).toBe(true);
  const generated = path.join(root, output);
  await rm(generated);
  const missing = await run(root);
  expect(missing.exitCode).toBe(0);
  expect(missing.stdout).toContain(
    `! ${output} [agent-skills baseline + codex delta] — output changed`
  );

  await appendFile(path.join(root, source), "Source edit.\n");
  await writeFile(generated, "Output edit.\n");
  const bothEdited = await run(root);
  expect(bothEdited.exitCode).toBe(0);
  expect(bothEdited.stdout).toContain(
    `~ ${output} [agent-skills baseline + codex delta] — output changed`
  );
});

test("diff distinguishes a removed source from an edited output pending removal", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/skills/other/SKILL.md"),
    "---\nname: other\ndescription: Other skill\n---\n\nBody.\n"
  );
  const build = await buildSkillsetResult(root);
  expect(build.ok).toBe(true);
  await rm(path.dirname(path.join(root, source)), { recursive: true });
  const removed = await run(root);
  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain(`- ${output} — source ahead`);

  await appendFile(path.join(root, output), "Output edit.\n");
  const edited = await run(root);
  expect(edited.exitCode).toBe(0);
  expect(edited.stdout).toContain(`- ${output} — output changed`);
});

test("diff labels unmanaged collisions, exits nonzero, and does not suggest a refused write", async () => {
  const root = await fixture();
  await Bun.write(path.join(root, output), "Unmanaged authored material.\n");

  const result = await run(root);

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain(
    `~ ${output} [agent-skills baseline + codex delta] — unmanaged collision`
  );
  expect(result.stdout).toContain(
    "resolve the reported blockers before applying"
  );
  expect(result.stdout).toContain(
    "skillset: 1 added, 1 changed, 0 missing, 0 removed"
  );
  expect(result.stdout).not.toContain("run skillset build --yes to apply");
});

test("an empty blocked output plan exits nonzero instead of reporting no changes", async () => {
  const root = await fixture();
  const script = `
    import { mock } from "bun:test";
    const core = await import("@skillset/core");
    mock.module("@skillset/core", () => ({
      ...core,
      diffSkillsetResult: async () => ({
        data: { added: [], changed: [], missing: [], removed: [] },
        diagnostics: [],
        ok: false,
        outputState: {
          blockers: [{ code: "output-derivation-failed" }],
          hasBaseline: false,
          outputChanges: [],
          sourceChanges: [],
          state: "blocked",
        },
        renderResults: [],
        standardProfiles: [],
      }),
    }));
    process.argv = [process.execPath, ${JSON.stringify(cli)}, "diff", "--root", ${JSON.stringify(root)}];
    await import(${JSON.stringify(cli)});
  `;
  const child = Bun.spawnSync([process.execPath, "--eval", script], {
    stderr: "pipe",
    stdout: "pipe",
  });
  const stdout = new TextDecoder().decode(child.stdout);
  const stderr = new TextDecoder().decode(child.stderr);

  expect(child.exitCode).toBe(1);
  expect(stdout).toContain("skillset: output plan");
  expect(stdout).not.toContain("skillset: no generated changes");
  expect(stderr).toContain(
    "skillset: output plan is blocked; no generated changes can be applied"
  );
});
