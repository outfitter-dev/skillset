import { expect, test } from "bun:test";
import { chmod, rm } from "node:fs/promises";
import path from "node:path";

import {
  buildSkillset,
  diffSkillset,
  parseCurrentGeneratedLock,
  verifySkillset,
} from "@skillset/core";
import { writeReleaseState } from "@skillset/core/internal/release-state";

import { changeCheck } from "../change-entries";
import { changeStatus, collectSourceInventory } from "../change-status";
import { planRelease } from "../release";
import { includesSourceHash } from "../source-hash";
import {
  commitFixture,
  contractFixture,
  sourceInventoryUnit,
  writePendingChange,
} from "./contract-test-helpers";

const folder = ".skillset/plugins/demo/skills/review";
const skill = "plugins/demo/skills/review";
const source = `${folder}/references/guide/note.txt`;
const output = `${skill}/references/guide/note.txt`;

const fixture = () =>
  contractFixture({
    ".skillset/plugins/demo/shared/assets/common.txt": "shared",
    ".skillset/plugins/demo/skillset.yaml": `skillset:
  name: demo
  license: none
`,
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
  });

const selector = "plugin.demo.skill:review";
const readSkill = async (root: string) => {
  const lock = parseCurrentGeneratedLock(
    await Bun.file(path.join(root, "plugins/skillset.lock")).json()
  );
  const record = lock.items.find((item) => item.kind === "plugin-skill");
  if (record === undefined) {
    throw new Error("missing plugin skill");
  }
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
    Promise.all(expected.map((file) => Bun.file(path.join(root, file)).text()));
  const before = await contents();
  await buildSkillset(root);
  expect(await contents()).toEqual(before);
  expect(await diffSkillset(root)).toEqual(clean);
  await Bun.write(path.join(root, source), "new guide\n");
  const after = sourceInventoryUnit(
    await collectSourceInventory(root),
    selector
  );
  expect(after.hash).not.toBe(inventory.hash);
  const changed = await diffSkillset(root);
  expect(changed.changed).toContain(output);
  await buildSkillset(root);
  await rm(path.join(root, output));
  const missing = await diffSkillset(root);
  expect(missing.missing).toEqual([output]);
});
test.skipIf(process.platform === "win32")(
  "a POSIX backslash is distinct from a directory separator",
  async () => {
    const root = await fixture();
    const literal = `${folder}/references/guide\\note.txt`;
    await Bun.write(path.join(root, literal), "different\n");
    const unit = sourceInventoryUnit(
      await collectSourceInventory(root),
      selector
    );
    expect(unit.sourcePaths).toContain(source);
    expect(unit.sourcePaths).toContain(literal);
    await expect(buildSkillset(root)).rejects.toThrow(
      /guide\\note\.txt has a backslash in its name/u
    );
    expect(await Bun.file(path.join(root, output)).exists()).toBe(false);
  }
);
test.skipIf(process.platform === "win32")(
  "the executable bit still changes both provenance records",
  async () => {
    const root = await fixture();
    const file = path.join(root, source);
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

const aggregate = "plugin:demo";

// Replayed a0999f14 with native Windows relative names. The old code sorted
// raw glob results first, so exercise both separator orders on every host.
const legacy = [
  {
    order: "native",
    pluginHash:
      "sha256:bd78a7b0088e92d4f7a3a28c02266888373f91da965089dd7d870ad6a1b160dc",
    scriptPluginHash:
      "sha256:67c7cef6feeb44c8fd5c633d39f9dd4190c2e35a2335cf236112f1bb6e425360",
    skillHash:
      "sha256:5f8718292d6bf74860319a542e0a95b98ee23eee1350867eefcfe56e6159e55a",
  },
  {
    order: "slash",
    pluginHash:
      "sha256:9196d652ba89cc16b1220f998e87bb7f74c3b8861b7b43c143718e696dbdff99",
    scriptPluginHash:
      "sha256:003424d5c88af730a30bd9121653a9f4c76213f53c4d3e70ace8da916a773d2a",
    skillHash:
      "sha256:a946c9ca8658d60d94a9bcbdc143a0934181b9e125089348e18b59fb367ee9f2",
  },
] as const;

for (const { order, skillHash, pluginHash, scriptPluginHash } of legacy) {
  test(`old Windows release records need the original nested files and never rewrite current hashes (${order})`, async () => {
    const root = await fixture();
    await commitFixture(root);
    await writeReleaseState(
      root,
      {
        scopes: {
          [selector]: { sourceHash: skillHash, version: "0.1.1" },
          [aggregate]: { sourceHash: pluginHash, version: "0.1.1" },
        },
      },
      { sourceDir: ".skillset" }
    );
    const status = await changeStatus(root);
    expect(status.sourceChanges).toEqual([]);
    expect(status.sourceUnits.find((u) => u.id === selector)?.hash).toBe(
      "sha256:c35bced2b3e45317ef24e2a785657947a19fca9cb29477156c54293f2a744d85"
    );
    expect(status.sourceUnits.find((u) => u.id === aggregate)?.hash).toBe(
      "sha256:0ee48f07bee8997c707b7f4982b66731fe68c51b8e0242f5ee04da488639b0ff"
    );
    const changed = async () => {
      const next = await changeStatus(root);
      return next.sourceChanges.map((c) => c.id).toSorted();
    };
    const both = [selector, aggregate].toSorted();
    const file = path.join(root, source);
    if (process.platform !== "win32") {
      await chmod(file, 0o755);
      expect(await changed()).toEqual(both);
      await chmod(file, 0o644);
      expect(await changed()).toEqual([]);
      // A POSIX file can spell the old Windows key literally.
      const literal = path.join(root, folder, "references/guide\\note.txt");
      await rm(file);
      await Bun.write(literal, "guide");
      const inventory = await collectSourceInventory(root);
      const child = inventory.units.find((unit) => unit.id === selector);
      const parent = inventory.units.find((unit) => unit.id === aggregate);
      if (!child || !parent) {
        throw new Error("missing plugin inventory");
      }
      expect(includesSourceHash([skillHash], child.hash, child)).toBe(false);
      expect(includesSourceHash([pluginHash], parent.hash, parent)).toBe(false);
      await rm(literal);
    }
    await Bun.write(file, "edited\n");
    expect(await changed()).toEqual(both);
  });

  test(`pending Windows evidence survives an upgrade but never covers a later edit (${order})`, async () => {
    const root = await fixture();
    await commitFixture(root);
    const reasonId = "6965ba3dd2a9";
    const reason = "Keep the nested plugin review instructions in sync.";
    const ledger = path.join(root, ".skillset/changes/ledger.jsonl");
    await writePendingChange(root, `${reasonId}.md`, reason);
    await Bun.write(
      ledger,
      `${JSON.stringify({
        createdAt: "2026-10-12T00:00:00.000Z",
        id: "evt-upgrade",
        payload: {
          bump: "patch",
          reason,
          reasonId,
          sourceUnits: [
            {
              hashSchema: "skillset-source-unit-v3",
              selector,
              sourceHash: skillHash,
            },
          ],
        },
        schemaVersion: 1,
        type: "reason.created",
      })}\n`
    );
    const before = await Bun.file(ledger).text();
    const check = await changeCheck(root);
    expect(check.issues).toEqual([]);
    const plan = await planRelease(root);
    expect(plan.scopes.find((s) => s.scope === selector)?.sourceHash).toBe(
      "sha256:c35bced2b3e45317ef24e2a785657947a19fca9cb29477156c54293f2a744d85"
    );
    expect(await Bun.file(ledger).text()).toEqual(before);
    await Bun.write(path.join(root, source), "changed\n");
    await expect(planRelease(root)).rejects.toThrow("change-evidence-stale");
  });

  test(`the Windows plugin baseline includes companion descendants and current config (${order})`, async () => {
    const root = await fixture();
    const companion = "plugin.demo.companion:scripts";
    const file = path.join(root, ".skillset/plugins/demo/scripts/bin/check.js");
    await Bun.write(file, "console.log('demo')\n");
    await commitFixture(root);
    await writeReleaseState(
      root,
      {
        scopes: {
          [companion]: {
            sourceHash:
              "sha256:aad870edbf15840dda7668bb02288130af4d1cf9286a97179da7fc2328503e7e",
            version: "0.1.1",
          },
          [aggregate]: {
            sourceHash: scriptPluginHash,
            version: "0.1.1",
          },
        },
      },
      { sourceDir: ".skillset" }
    );
    const changed = async () => {
      const status = await changeStatus(root);
      return status.sourceChanges.map((c) => c.id);
    };
    expect(await changed()).toEqual([]);
    const added = path.join(
      root,
      ".skillset/plugins/demo/scripts/bin/extra.js"
    );
    await Bun.write(added, "extra\n");
    expect(await changed()).toEqual(
      expect.arrayContaining([companion, aggregate])
    );
    await rm(added);
    expect(await changed()).toEqual([]);
    const config = path.join(root, ".skillset/plugins/demo/skillset.yaml");
    await Bun.write(
      config,
      `${await Bun.file(config).text()}# changed config\n`
    );
    expect(await changed()).toEqual(
      expect.arrayContaining(["plugin.demo.config:root", aggregate])
    );
    expect(await changed()).not.toContain(companion);
  });
}

test("marketplace hashes sort prefix siblings by logical config path", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/plugins/demo0/skillset.yaml"),
    "skillset:\n  name: demo0\n  license: none\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo0/skills/second/SKILL.md"),
    "---\nname: second\ndescription: Confirm.\n---\n\nConfirm.\n"
  );
  const config = path.join(root, "skillset.yaml");
  const contents = await Bun.file(config).text();
  await Bun.write(config, `${contents.trimEnd()}\n      - plugin: demo0\n`);
  await buildSkillset(root);
  const lock = parseCurrentGeneratedLock(
    await Bun.file(path.join(root, "skillset.lock")).json()
  );
  expect(
    lock.items
      .filter((item) => item.feature === "marketplaces")
      .map((item) => [item.name, item.sourceHash])
  ).toEqual([
    [
      "chatgpt-marketplace",
      "sha256:710c0ccd90f041cc5eaaa3d2e73c4092e7496bce1b62c609d2f0734500a18ba3",
    ],
    [
      "claude-marketplace",
      "sha256:bee78f622bf582c66087ce58e822e597f5752a7220a488c20a11dd8744cea0f4",
    ],
  ]);
});
