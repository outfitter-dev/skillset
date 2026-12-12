import { expect, test } from "bun:test";
import path from "node:path";

import { contractFixture, runSkillsetCli } from "./contract-test-helpers";

const pluginFixture = (pluginName: string): Promise<string> =>
  contractFixture({
    "skillset.yaml": `
skillset:
  name: provider-owned-skill
  license: none
compile:
  targets: [claude, cursor]
  unsupportedDestination: warn
`,
    [`.skillset/plugins/${pluginName}/skillset.yaml`]: `
skillset:
  name: ${pluginName}
  description: Shared provider ownership fixture.
  license: none
`,
    [`.skillset/plugins/${pluginName}/skills/review/SKILL.md`]: `
---
name: review
description: Review changes.
---

Review the change.
`,
  });

const expectSharedSkillCliContract = async (
  root: string,
  pluginName: string,
  expected: { readonly consumers: string; readonly owner: string }
): Promise<void> => {
  const build = await runSkillsetCli(
    "build",
    "--only",
    "plugins",
    "--yes",
    "--root",
    root
  );
  expect(build).toMatchObject({ exitCode: 0 });

  const verify = await runSkillsetCli(
    "check",
    "--only",
    "plugins",
    "--root",
    root
  );
  expect(verify.exitCode).toBe(0);

  const diff = await runSkillsetCli(
    "diff",
    "--only",
    "plugins",
    "--root",
    root
  );
  expect(diff.exitCode).toBe(0);
  expect(diff.stdout).toContain("skillset: no generated changes");

  const sharedSkill = `plugins/${pluginName}/skills/review/SKILL.md`;
  const explain = await runSkillsetCli("explain", sharedSkill, "--root", root);
  expect(explain.exitCode).toBe(0);
  expect(explain.stdout).toContain(`[${expected.consumers}]`);
  expect(explain.stdout).toContain(`    owner: ${expected.owner}`);
  expect(
    await Array.fromAsync(
      new Bun.Glob("plugins/**/skills/review/SKILL.md").scan({
        cwd: root,
        onlyFiles: true,
      })
    )
  ).toEqual([sharedSkill]);
};

test("a supported baseline exposes shared ownership through every CLI reader", async () => {
  const root = await pluginFixture("demo");

  await expectSharedSkillCliContract(root, "demo", {
    consumers: "agent-plugins-1.0 baseline + claude delta + cursor delta",
    owner: "agent-plugins-1.0 baseline",
  });
  const lock = await Bun.file(path.join(root, "plugins/skillset.lock")).json();
  expect(lock.schemaVersion).toBe(5);
});

test("provider consumers share one skill when Agent Plugins is unsupported", async () => {
  const root = await pluginFixture("demo--x");

  await expectSharedSkillCliContract(root, "demo--x", {
    consumers: "claude + cursor",
    owner: "claude",
  });

  const isolatedBuild = await runSkillsetCli(
    "build",
    "--only",
    "plugins",
    "--isolated",
    "--yes",
    "--root",
    root
  );
  expect(isolatedBuild.exitCode).toBe(0);

  const isolatedVerify = await runSkillsetCli(
    "check",
    "--only",
    "plugins",
    "--isolated",
    "--root",
    root
  );
  expect(isolatedVerify.exitCode).toBe(0);

  const isolatedDiff = await runSkillsetCli(
    "diff",
    "--only",
    "plugins",
    "--isolated",
    "--root",
    root
  );
  expect(isolatedDiff.exitCode).toBe(0);
  expect(isolatedDiff.stdout).toContain("skillset: no generated changes");
});
