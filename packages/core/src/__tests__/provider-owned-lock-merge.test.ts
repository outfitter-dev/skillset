import { expect, test } from "bun:test";
import path from "node:path";

import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
  runTestGit,
} from "../../../../scripts/test-helpers/git-remote";
import { buildSkillsetResult, verifySkillsetResult } from "../build";
import { parseCurrentGeneratedLock } from "../generated-lock";
import { hasValidLockProvenance } from "../lock-provenance";

const useCursor = async (root: string, plugin: string, enabled: boolean) => {
  await Bun.write(
    path.join(root, ".skillset/plugins", plugin, "skills/review/SKILL.md"),
    `---\nname: review\ndescription: Review changes.\ncursor: ${enabled}\n---\nReview.\n`
  );
};

const mergeEdits = async (bothShared: boolean) => {
  const parent = await createTestGitFixtureRoot(
    "skillset-provider-lock-merge-"
  );
  const root = path.join(parent, "repo");
  await Bun.write(
    path.join(root, "skillset.yaml"),
    "skillset:\n  name: example\n  license: none\ncompile:\n  targets: [claude, cursor]\n  unsupportedDestination: warn\n"
  );
  await Promise.all(
    ["alpha--x", "zulu--x"].map((plugin) =>
      Bun.write(
        path.join(root, ".skillset/plugins", plugin, "skillset.yaml"),
        `skillset:\n  name: ${plugin}\n  license: none\n`
      )
    )
  );
  await useCursor(root, "alpha--x", true);
  await useCursor(root, "zulu--x", bothShared);
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  const git = (...args: string[]) => runTestGit(root, ...args);
  await initializeTestGitRepository(root, { disposableRoot: parent });
  await git("checkout", "-b", "unshare-alpha");
  await useCursor(root, "alpha--x", false);
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  await git("commit", "--all", "-m", "unshare alpha");
  await git("checkout", "main");
  await useCursor(root, "zulu--x", !bothShared);
  expect(await buildSkillsetResult(root)).toMatchObject({ ok: true });
  await git("commit", "--all", "-m", "change zulu");
  await git("merge", "--no-edit", "unshare-alpha");
  return root;
};

for (const bothShared of [true, false]) {
  test(`a clean text merge normalizes the plugin header after ${bothShared ? "removing both shares" : "moving the last share"}`, async () => {
    const root = await mergeEdits(bothShared);
    const lock = () =>
      Bun.file(path.join(root, "plugins/skillset.lock")).json();
    const merged = await lock();
    expect(merged.schemaVersion).toBe(bothShared ? 6 : 5);
    expect(hasValidLockProvenance(merged)).toBe(true);
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    expect(result.writes.deletedPaths).toEqual([]);
    const repaired = parseCurrentGeneratedLock(await lock());
    expect(repaired.schemaVersion).toBe(bothShared ? 5 : 6);
    expect(await verifySkillsetResult(root)).toMatchObject({ ok: true });
  });
}
