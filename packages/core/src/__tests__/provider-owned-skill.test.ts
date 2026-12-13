import { expect, test } from "bun:test";
import nodePath from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  buildSkillsetResult,
  diffSkillset,
  verifySkillsetResult,
} from "../build";
import {
  parseCurrentGeneratedLock,
  parseGeneratedLock,
} from "../generated-lock";
import { withLockProvenance } from "../lock-provenance";
import { renderValidatedJson } from "../structured-output";
import type { JsonRecord } from "../types";

const { join } = nodePath;
const anchor = "demo--x/skills/review/SKILL.md";
const skillPath = `plugins/${anchor}`;
const claude = { phase: "delta", target: "claude" };
const cursor = { phase: "delta", target: "cursor" };
const consumers = [claude, cursor];
const owner = { target: "claude" };

const configure = async (root: string, targets: string[]) => {
  await Bun.write(
    join(root, "skillset.yaml"),
    `skillset:
  name: provider-owned
  license: none
compile:
  unsupportedDestination: warn
${targets.length ? `  targets: [${targets.join(", ")}]` : "claude: false\ncodex: false\ncursor: false"}
`
  );
};

const fixture = async (frontmatter = "") => {
  const root = await createTestFixtureRoot("skillset-provider-owned-");
  await configure(root, ["cursor", "claude"]);
  await Bun.write(
    join(root, ".skillset/plugins/demo--x/skillset.yaml"),
    "skillset:\n  name: demo--x\n  license: none\n"
  );
  await Bun.write(
    join(root, ".skillset", skillPath),
    `---
name: review
description: Review changes.
${frontmatter}
---

Review the change.
`
  );
  return root;
};

const pluginLock = (root: string) =>
  Bun.file(join(root, "plugins/skillset.lock")).json();
const build = async (root: string) => {
  const result = await buildSkillsetResult(root, { scopes: ["plugins"] });
  expect(result.ok).toBe(true);
  return result;
};

test("one provider-owned bundle has stable consumers and visible unsupported standard evidence", async () => {
  const root = await fixture();
  const first = await build(root);
  expect(first.data.filter((file) => file.path === skillPath)).toHaveLength(1);
  expect(first.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "unsupported-destination-warn",
      featureId: "plugin-manifests",
      message: expect.stringContaining("Agent Plugins 1.0 name contract"),
    })
  );
  const read = async () => {
    const lock = parseCurrentGeneratedLock(await pluginLock(root));
    expect(lock.schemaVersion).toBe(6);
    const skills = lock.items.filter((item) => item.kind === "plugin-skill");
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      consumers,
      outputPath: anchor,
      owner,
      role: "bundle",
    });
    return skills[0];
  };
  const original = await read();
  await configure(root, ["claude", "cursor"]);
  await build(root);
  expect(await read()).toEqual(original);
  const verification = await verifySkillsetResult(root, {
    scopes: ["plugins"],
  });
  expect(verification.ok).toBe(true);
  expect(await diffSkillset(root, { scopes: ["plugins"] })).toEqual({
    added: [],
    changed: [],
    missing: [],
    removed: [],
  });
});

test("only a shared provider bundle needs v6 across a one, two, one, zero lifecycle", async () => {
  const root = await fixture();
  await configure(root, ["claude"]);
  await build(root);
  const path = Bun.file(join(root, skillPath));
  const bytes = await path.text();
  const single = await pluginLock(root);
  expect(single.schemaVersion).toBe(5);
  await configure(root, ["claude", "cursor"]);
  await build(root);
  const shared = await pluginLock(root);
  expect(shared.schemaVersion).toBe(6);
  await configure(root, ["cursor"]);
  const retained = await build(root);
  expect(retained.writes.deletedPaths).not.toContain(skillPath);
  expect(await path.text()).toBe(bytes);
  const lock = parseCurrentGeneratedLock(await pluginLock(root));
  expect(lock.schemaVersion).toBe(5);
  expect(lock.items.find((item) => item.kind === "plugin-skill")).toMatchObject(
    {
      consumers: [cursor],
      owner: { target: "cursor" },
    }
  );
  await configure(root, []);
  // An entirely unsupported build still cannot delete output under warn.
  await expect(build(root)).rejects.toThrow("no usable target output");
  expect(await path.text()).toBe(bytes);
  // Drop the last skill consumer while the package manifest remains active.
  await configure(root, ["cursor"]);
  const source = Bun.file(join(root, ".skillset", skillPath));
  const content = await source.text();
  await Bun.write(
    source,
    content.replace("name: review", "name: review\ncursor: false")
  );
  const last = await build(root);
  expect(last.writes.deletedPaths).toContain(skillPath);
  expect(await Bun.file(join(root, skillPath)).exists()).toBe(false);
  const remaining = parseCurrentGeneratedLock(await pluginLock(root));
  expect(remaining.schemaVersion).toBe(5);
  expect(remaining.items.some((item) => item.kind === "plugin-skill")).toBe(
    false
  );
  expect(
    await Bun.file(
      join(root, "plugins/demo--x/.cursor-plugin/plugin.json")
    ).exists()
  ).toBe(true);
});

test("a verified v4 document can upgrade directly to per-entry shared ownership", async () => {
  const root = await fixture();
  await configure(root, ["cursor"]);
  await build(root);
  const { headerHash: _header, items, ...single } = await pluginLock(root);
  const legacy = withLockProvenance({
    ...single,
    items: items.map(
      ({ provenanceHash: _hash, ...item }: Record<string, unknown>) => item
    ),
    schemaVersion: 4,
  });
  const lockFile = join(root, "plugins/skillset.lock");
  await Bun.write(
    lockFile,
    renderValidatedJson(legacy, "plugins/skillset.lock")
  );
  await configure(root, ["cursor", "claude"]);
  await build(root);
  const upgraded = await pluginLock(root);
  expect(parseCurrentGeneratedLock(upgraded).schemaVersion).toBe(6);
  expect(upgraded.provenanceHash).toBeUndefined();
  expect(upgraded.headerHash).toMatch(/^sha256:/u);
  const skill = upgraded.items.find(
    (item: { kind: string }) => item.kind === "plugin-skill"
  );
  expect(skill.provenanceHash).toMatch(/^sha256:/u);
  skill.owner.target = "cursor";
  expect(() => parseCurrentGeneratedLock(upgraded)).toThrow("provenanceHash");
});

test("a provider-only lock cannot grant this sharing to older formats or other output kinds", () => {
  const item = {
    consumers,
    fileModes: { [anchor]: "0644" },
    files: [anchor],
    kind: "plugin-skill",
    name: "review",
    outputPath: anchor,
    owner,
    plugin: "demo--x",
    role: "bundle",
  };
  const lock = (schemaVersion: number, changes: JsonRecord = {}) =>
    withLockProvenance({
      generatedBy: "skillset@0.1.0",
      items: [
        {
          ...item,
          ...(schemaVersion === 6 ? { minSchemaVersion: 6 } : {}),
          ...changes,
          ...(schemaVersion === 3 ? { role: undefined } : {}),
        },
      ],
      outputRoot: "plugins",
      schemaVersion,
      selectedStandards: [],
      selectedTargets: ["claude", "cursor"],
      standardProfileEvidence: {},
      target: "workspace",
    });
  for (const version of [3, 4, 5]) {
    expect(() => parseGeneratedLock(lock(version))).toThrow(
      "standards baseline"
    );
  }
  expect(parseCurrentGeneratedLock(lock(6)).schemaVersion).toBe(6);
  // A fresh v5 header may be combined with an independently checksummed v6
  // entry. Neither the label alone nor a damaged checksum grants ownership.
  const merged = lock(5, { minSchemaVersion: 6 });
  expect(parseCurrentGeneratedLock(merged).schemaVersion).toBe(6);
  for (const changes of [
    { headerHash: "damaged" },
    { items: [{ ...item, minSchemaVersion: 6 }] },
  ]) {
    expect(() =>
      parseGeneratedLock({ ...merged, ...changes }, "merge", {
        provenance: "inspect",
      })
    ).toThrow();
  }
  for (const changes of [
    { consumers: [cursor, claude] },
    { owner: { target: "cursor" } },
    { kind: "standalone-skill" },
  ]) {
    expect(() =>
      parseCurrentGeneratedLock(lock(5, { ...changes, minSchemaVersion: 6 }))
    ).toThrow();
  }
  expect(() =>
    parseCurrentGeneratedLock(lock(4, { minSchemaVersion: 6 }))
  ).toThrow();
  expect(() =>
    parseCurrentGeneratedLock(lock(6, { minSchemaVersion: 5 }))
  ).toThrow();
  expect(() =>
    parseCurrentGeneratedLock(
      withLockProvenance({ ...lock(6), selectedTargets: ["claude"] })
    )
  ).toThrow("selected");
  expect(() =>
    parseCurrentGeneratedLock(
      withLockProvenance({ ...lock(6), outputRoot: ".claude/skills" })
    )
  ).toThrow("plugin");
  for (const changes of [
    {
      fileModes: { [`nested/${anchor}`]: "0644" },
      files: [`nested/${anchor}`],
      outputPath: `nested/${anchor}`,
      plugin: "nested/demo--x",
    },
    { fileModes: { "unrelated.txt": "0644" }, files: ["unrelated.txt"] },
    { plugin: "different" },
    { consumers: [claude] },
    { kind: "standalone-skill" },
    { role: "project-use" },
    { owner: { target: "cursor" } },
    { owner: { target: "codex" } },
    { consumers: [cursor, claude] },
    { consumers: [claude, claude] },
  ]) {
    expect(() => parseCurrentGeneratedLock(lock(6, changes))).toThrow();
  }
});

test("incompatible provider frontmatter fails before creating a shared package", async () => {
  const root = await fixture(
    "claude:\n  frontmatter:\n    metadata:\n      shared: first\ncursor:\n  frontmatter:\n    metadata:\n      shared: second"
  );
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    "conflicts at metadata.shared"
  );
  expect(await Bun.file(join(root, skillPath)).exists()).toBe(false);
  expect(await Bun.file(join(root, "plugins/skillset.lock")).exists()).toBe(
    false
  );
});
