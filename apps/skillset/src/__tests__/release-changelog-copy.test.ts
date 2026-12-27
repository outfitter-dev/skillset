import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset, verifySkillsetResult } from "@skillset/core";

import { addChangeEntry } from "../change-workflow";
import { applyRelease } from "../release";
import { commitFixture, contractFixture } from "./contract-test-helpers";

const SKILL = ".skillset/plugins/alpha/skills/one/SKILL.md";
const skill = (body: string): string => `---\nname: one\ndescription: The one skill.\n---\n\n${body}\n`;

const workspace = async (files: Record<string, string> = {}): Promise<string> => {
  const root = await contractFixture({
    ".skillset/plugins/alpha/skillset.yaml": "skillset:\n  name: alpha\n  version: 0.1.0\n",
    [SKILL]: skill("Before."),
    "skillset.yaml": "skillset:\n  name: changelogs\n  version: 0.1.0\ncompile:\n  targets: [claude, codex, cursor]\n",
    ...files,
  });
  await buildSkillset(root);
  await commitFixture(root);
  return root;
};

const release = async (root: string, reason: string): Promise<void> => {
  await writeFile(join(root, SKILL), skill(reason));
  await addChangeEntry(root, {
    bump: "patch",
    reason: { kind: "inline", value: reason },
    scopes: ["plugin.alpha.skill:one"],
  });
  await applyRelease(root);
};

const read = (root: string, path: string): Promise<string> => readFile(join(root, path), "utf8");

test("SET-1029: a release leaves the plugin package's changelog current", async () => {
  const root = await workspace();

  for (const reason of ["Say what the first release changed for its readers.", "Say what the second release changed for its readers."]) {
    await release(root, reason);
    expect((await verifySkillsetResult(root)).data.failures).toEqual([]);
    const copy = await read(root, "plugins/alpha/CHANGELOG.md");
    expect(copy).toContain(reason);
    expect(copy).toBe(await read(root, ".skillset/plugins/alpha/CHANGELOG.md"));
  }
});

test("SET-1029: a hand-written plugin changelog is copied, and a release refuses to replace it", async () => {
  const written = "# Changes\n\nWritten by hand.\n";
  const root = await workspace({ ".skillset/plugins/alpha/CHANGELOG.md": written });

  expect(await read(root, "plugins/alpha/CHANGELOG.md")).toBe(written);
  expect((await verifySkillsetResult(root)).data.failures).toEqual([]);

  await expect(release(root, "Say what the release would add to the changelog.")).rejects.toThrow("unmanaged-output-collision");
  expect(await read(root, ".skillset/plugins/alpha/CHANGELOG.md")).toBe(written);
});
