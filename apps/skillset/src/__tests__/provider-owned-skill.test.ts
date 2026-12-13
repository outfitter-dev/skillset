import { expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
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

const repairTarget = "plugins/notes/skills/index/SKILL.md";
const isRetainedPlugin = (entry: { plugin?: string }) =>
  entry.plugin === "demo--x";

const repairFixture = async (shared: boolean) => {
  const root = await pluginFixture("demo--x");
  const source = path.join(
    root,
    ".skillset/plugins/demo--x/skills/review/SKILL.md"
  );
  const selectCursor = (enabled: boolean) =>
    Bun.write(
      source,
      `---\nname: review\ndescription: Review changes.\ncursor: ${enabled}\n---\nReview.\n`
    );
  await selectCursor(shared);
  await Bun.write(
    path.join(root, ".skillset/plugins/notes/skillset.yaml"),
    "skillset:\n  name: notes\n  license: none\n"
  );
  await Bun.write(
    path.join(root, ".skillset", repairTarget),
    "---\nname: index\ndescription: Read the index.\n---\nIndex.\n"
  );
  const build = (...flags: string[]) =>
    runSkillsetCli("build", ...flags, "--yes", "--root", root);
  expect(await build()).toMatchObject({ exitCode: 0 });
  const lock = () => Bun.file(path.join(root, "plugins/skillset.lock")).json();
  const before = await lock();
  await unlink(path.join(root, repairTarget));
  return { before, build, lock, root, selectCursor };
};

for (const shared of [true, false]) {
  test(`named repair keeps the out-of-scope ${shared ? "shared" : "single"} skill readable`, async () => {
    const { before, build, lock, root, selectCursor } =
      await repairFixture(shared);
    await selectCursor(!shared);
    expect(await build("--repair", repairTarget)).toMatchObject({
      exitCode: 0,
    });
    expect(await Bun.file(path.join(root, repairTarget)).exists()).toBe(true);
    const repaired = await lock();
    expect(repaired.schemaVersion).toBe(shared ? 6 : 5);
    const retained = before.items.filter(isRetainedPlugin);
    expect(retained.length).toBeGreaterThan(0);
    expect(repaired.items.filter(isRetainedPlugin)).toEqual(retained);
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await lock()).toMatchObject({ schemaVersion: shared ? 5 : 6 });
  });
}

test("named repair refuses an out-of-scope shared consumer that is no longer selected", async () => {
  const { before, build, lock, root } = await repairFixture(true);
  const config = path.join(root, "skillset.yaml");
  const text = await Bun.file(config).text();
  await Bun.write(config, text.replace("[claude, cursor]", "[claude]"));
  const attempt = await build("--repair", repairTarget);
  expect(attempt.exitCode).not.toBe(0);
  expect(attempt.stderr).toContain("selected targets");
  expect(await lock()).toEqual(before);
  expect(await Bun.file(path.join(root, repairTarget)).exists()).toBe(false);
});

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
