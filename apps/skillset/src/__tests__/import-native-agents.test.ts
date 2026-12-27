import { expect, test } from "bun:test";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildSkillsetResult } from "@skillset/core/internal/build";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { importSource } from "../import";

const agent = "---\nname: reviewer\ndescription: Reviews changes.\ntools: Read, Grep\ncolor: red\n---\n\nReview carefully.\n";

async function fixture() {
  const root = await createTestFixtureRoot("skillset-native-agents-");
  const sourcePath = join(root, "original");
  await Bun.write(join(sourcePath, ".claude-plugin/plugin.json"), JSON.stringify({ name: "demo", description: "Demo" }));
  await Bun.write(join(sourcePath, "skills/demo-skill/SKILL.md"), "---\nname: demo-skill\ndescription: Demo skill\n---\n\nBody.\n");
  await Bun.write(join(root, "skillset.yaml"), "skillset:\n  name: workspace\ncompile:\n  targets: [claude]\n");
  return { root, sourcePath };
}

test("native plugin agents move to subagents source and ship back to the bundle's agents", async () => {
  const { root, sourcePath } = await fixture();
  await Bun.write(join(sourcePath, "agents/reviewer.md"), agent);
  await Bun.write(join(sourcePath, "agents/research/scout.md"), agent.replace("reviewer", "scout"));
  const report = await importSource({ rootPath: root, sourcePath, kind: "plugin" });
  const pluginRoot = join(root, ".skillset/plugins/demo");
  expect(await readFile(join(pluginRoot, "subagents/reviewer.md"), "utf8")).toBe(agent);
  expect(await lstat(join(pluginRoot, "agents")).catch(() => undefined)).toBeUndefined();
  expect(report.copiedFiles).toEqual(expect.arrayContaining(["subagents/reviewer.md", "subagents/research/scout.md"]));
  expect(report.copiedFiles.some((file) => file.startsWith("agents/"))).toBe(false);
  expect((report.normalizations ?? []).filter((entry) => entry.code === "native.agents-path")).toEqual([
    expect.objectContaining({ dialect: "claude", source: { path: "agents", pointer: "" }, destination: { path: ".skillset/plugins/demo/subagents", pointer: "" }, occurrences: 2, fidelity: "unknown" }),
  ]);
  expect(await readFile(join(sourcePath, "agents/reviewer.md"), "utf8")).toBe(agent);
  expect((await buildSkillsetResult(root)).ok).toBe(true);
  expect(await readFile(join(root, "plugins/demo/agents/reviewer.md"), "utf8")).toContain("Review carefully.");
});

test("a native plugin with both agents and subagents is refused before claim", async () => {
  const { root, sourcePath } = await fixture();
  await Bun.write(join(sourcePath, "agents/reviewer.md"), agent);
  await Bun.write(join(sourcePath, "subagents/other.md"), agent);
  await expect(importSource({ rootPath: root, sourcePath, kind: "plugin" })).rejects.toThrow("both agents/ and subagents/");
  await expect(lstat(join(root, ".skillset/plugins"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a native plugin agents file that is not a directory is refused before claim", async () => {
  const { root, sourcePath } = await fixture();
  await mkdir(sourcePath, { recursive: true });
  await Bun.write(join(sourcePath, "agents"), "not a directory\n");
  await expect(importSource({ rootPath: root, sourcePath, kind: "plugin" })).rejects.toThrow("must be a directory");
  await expect(lstat(join(root, ".skillset/plugins"))).rejects.toMatchObject({ code: "ENOENT" });
});
