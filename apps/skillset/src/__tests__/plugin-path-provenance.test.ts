import { expect, test } from "bun:test";
import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  buildSkillset,
  diffSkillset,
  parseCurrentGeneratedLock,
  verifySkillset,
} from "@skillset/core";

import { collectSourceInventory } from "../change-status";
import { contractFixture, sourceInventoryUnit } from "./contract-test-helpers";

const folder = ".skillset/plugins/demo/skills/review";
const skill = "plugins/demo/skills/review";
const source = `${folder}/references/guide/note.txt`;
const output = `${skill}/references/guide/note.txt`;

const fixture = () =>
  contractFixture({
    "skillset.yaml": `skillset:
  name: portable
  license: none
compile:
  session_start_hook: off
  targets: [claude, codex]
marketplaces:
  portable:
    title: Portable
    plugins:
      - plugin: demo
`,
    ".skillset/plugins/demo/skillset.yaml": `skillset:
  name: demo
  license: none
`,
    [`${folder}/SKILL.md`]: `---
name: review
description: Review changes.
resources:
  assets:
    - plugin:assets/common.txt
---

Review the [guide](references/guide/note.txt).
`,
    [source]: "guide",
    [`${folder}/references/guide0.txt`]: "neighbor",
    ".skillset/plugins/demo/shared/assets/common.txt": "shared",
  });

const selector = "plugin.demo.skill:review";
const readSkill = async (root: string) => {
  const lock = parseCurrentGeneratedLock(
    await Bun.file(join(root, "plugins/skillset.lock")).json()
  );
  const record = lock.items.find((item) => item.kind === "plugin-skill");
  if (record === undefined) throw new Error("missing plugin skill");
  return record;
};

test("nested plugin source and output identities survive write, check and repeat", async () => {
  const root = await fixture();
  const first = await buildSkillset(root);
  const expected = [
    ".agents/plugins/marketplace.json",
    ".claude-plugin/marketplace.json",
    "plugins/README.md",
    "plugins/demo/.claude-plugin/plugin.json",
    "plugins/demo/plugin.json",
    "plugins/demo/shared/assets/common.txt",
    `${skill}/SKILL.md`,
    `${skill}/assets/common.txt`,
    output,
    `${skill}/references/guide0.txt`,
    "plugins/skillset.lock",
    "skillset.lock",
  ];
  expect(first.map((file) => file.path)).toEqual(expected);
  const inventory = sourceInventoryUnit(
    await collectSourceInventory(root),
    selector
  );
  expect(inventory.sourcePaths).toContain(source);
  // Pinned on POSIX with these exact LF inputs. A host separator in an
  // inventory or a different sort order must break the Windows control.
  expect(inventory.hash).toBe(
    "sha256:c35bced2b3e45317ef24e2a785657947a19fca9cb29477156c54293f2a744d85"
  );
  const record = await readSkill(root);
  expect(record.sourcePath).toBe(`${folder}/SKILL.md`);
  expect(record.sourceHash).toBe(
    "sha256:027616a4d955529659f122759b34a666da0d53e90d60664af9330e0d27d39b7b"
  );
  expect(record.outputHash).toBe(
    "sha256:458c27dc582439313641b48d7004b6e028b5e667abe4898348fbad1a9a26f0f5"
  );
  const clean = { added: [], changed: [], missing: [], removed: [] };
  expect(await diffSkillset(root)).toEqual(clean);
  expect(await verifySkillset(root)).toMatchObject({
    checkedFiles: expected.length,
    failures: [],
  });
  const contents = () =>
    Promise.all(expected.map((file) => Bun.file(join(root, file)).text()));
  const before = await contents();
  await buildSkillset(root);
  expect(await contents()).toEqual(before);
  expect(await diffSkillset(root)).toEqual(clean);
  await Bun.write(join(root, source), "new guide\n");
  const after = sourceInventoryUnit(
    await collectSourceInventory(root),
    selector
  );
  expect(after.hash).not.toBe(inventory.hash);
  const changed = await diffSkillset(root);
  expect(changed.changed).toContain(output);
  await buildSkillset(root);
  await rm(join(root, output));
  const missing = await diffSkillset(root);
  expect(missing.missing).toEqual([output]);
});
test.skipIf(process.platform === "win32")(
  "a POSIX backslash is distinct from a directory separator",
  async () => {
    const root = await fixture();
    const literal = `${folder}/references/guide\\note.txt`;
    await Bun.write(join(root, literal), "different\n");
    const unit = sourceInventoryUnit(
      await collectSourceInventory(root),
      selector
    );
    expect(unit.sourcePaths).toContain(source);
    expect(unit.sourcePaths).toContain(literal);
    await expect(buildSkillset(root)).rejects.toThrow(
      /would overwrite generated skill file/u
    );
    expect(await Bun.file(join(root, output)).exists()).toBe(false);
  }
);
test.skipIf(process.platform === "win32")(
  "the executable bit still changes both provenance records",
  async () => {
    const root = await fixture();
    const file = join(root, source);
    await chmod(file, 0o644);
    await buildSkillset(root);
    const initial = await readSkill(root);
    const unit = sourceInventoryUnit(
      await collectSourceInventory(root),
      selector
    );
    await chmod(file, 0o755);
    await buildSkillset(root);
    const changed = await readSkill(root);
    expect(changed.sourceHash).not.toBe(initial.sourceHash);
    expect(changed.outputHash).not.toBe(initial.outputHash);
    expect(
      sourceInventoryUnit(await collectSourceInventory(root), selector).hash
    ).not.toBe(unit.hash);
  }
);
