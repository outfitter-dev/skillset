import { expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  captureManifestScope,
  CLAUDE_PLUGIN_MANIFEST,
  MANIFEST_SCOPE_CHANGED_CODE,
  manifestScopeFindings,
  qualifyManifestScopeSources,
} from "../adoption-manifest-scope";
import { recordImportedFindings } from "../adoption-findings";
import { ISOLATED_OUT_ROOT } from "../build";
import { MIGRATION_STATE_PATH } from "../migration-state";
import type { BuildGraph } from "../types";

const pluginDir = ".skillset/plugins/demo";
const configPath = `${pluginDir}/skillset.yaml`;
const outputRoot = `${ISOLATED_OUT_ROOT}/plugins/demo`;

function skillFiles(...directories: readonly string[]): Record<string, string> {
  return Object.fromEntries(directories.map((directory) => [`${directory}/SKILL.md`, `---\nname: ${directory.split("/").at(-1)}\n---\n`]));
}

async function plugin(skills: unknown, files: Readonly<Record<string, string>>) {
  const root = await createTestFixtureRoot("manifest-scope-");
  const all = { ...files, [CLAUDE_PLUGIN_MANIFEST]: JSON.stringify({ name: "demo", skills }) };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureManifestScope(join(root, pluginDir), Object.keys(all), {
    workspacePath: (path) => `${pluginDir}/${path}`,
    configPath,
  });
  return { root, sources };
}

function graph(root: string): BuildGraph {
  const plugins = [{ id: "demo", configPath, targets: { claude: { enabled: true } } }];
  return { rootPath: root, plugins, root: { outputs: { plugins: { claude: "plugins", codex: "plugins", cursor: "plugins" } } } } as unknown as BuildGraph;
}

/** Each shipped skill names its source directory, as the flattened Claude layout does. */
function shipped(...sourceDirectories: readonly string[]) {
  const data = sourceDirectories.map((directory) => ({
    path: `${outputRoot}/skills/${directory.split("/").at(-1)}/SKILL.md`,
    sourcePath: `${pluginDir}/${directory}/SKILL.md`,
  }));
  return { ok: true, data } as unknown as Parameters<typeof qualifyManifestScopeSources>[2];
}

test("skills Claude loads through the default skills/ scan or the manifest entries are not captured", async () => {
  // Manifest entries add to the default skills/ scan, so skills/b loads although only skills/a is listed.
  expect((await plugin(["./skills/a"], skillFiles("skills/a", "skills/b"))).sources).toEqual([]);
  expect((await plugin("./skills/", skillFiles("skills/a", "skills/b"))).sources).toEqual([]);
  expect((await plugin(undefined, skillFiles("skills/a"))).sources).toEqual([]);
  expect((await plugin(["./extra"], skillFiles("skills/a", "extra/b", "extra/c"))).sources).toEqual([]);
  expect((await plugin("./extra/b", skillFiles("skills/a", "extra/b"))).sources).toEqual([]);
});

test("skills neither scan reaches are captured, and non-literal entries leave the manifest unjudged", async () => {
  const files = skillFiles("skills/core/a", "skills/core/b", "skills/extra/c");
  const { sources } = await plugin(["./skills/core/a", "./skills/core/b"], files);
  expect(sources).toHaveLength(1);
  expect(sources[0]?.listedEntries).toEqual(["skills/core/a", "skills/core/b"]);
  expect(sources[0]?.nativeSkills).toEqual(["skills/core/a", "skills/core/b"]);
  expect(sources[0]?.skillDirectories).toEqual(["skills/core/a", "skills/core/b", "skills/extra/c"]);
  // A listed directory of skills reaches its direct children only.
  expect((await plugin(["./skills/core"], files)).sources[0]?.nativeSkills).toEqual(["skills/core/a", "skills/core/b"]);
  // With no entries, the default scan does not reach nested skills either.
  expect((await plugin(undefined, files)).sources[0]?.nativeSkills).toEqual([]);
  expect((await plugin(["./skills/*"], files)).sources).toEqual([]);
  expect((await plugin(["../elsewhere"], files)).sources).toEqual([]);
  expect((await plugin([42], files)).sources).toEqual([]);
});

test("a symlinked manifest is never read", async () => {
  const root = await createTestFixtureRoot("manifest-scope-link-");
  await mkdir(join(root, pluginDir, ".claude-plugin"), { recursive: true });
  await Bun.write(join(root, "outside.json"), JSON.stringify({ skills: ["./skills/x/a"] }));
  await symlink(join(root, "outside.json"), join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST));
  const files = { ...skillFiles("skills/x/a", "skills/x/b") };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureManifestScope(join(root, pluginDir), [...Object.keys(files), CLAUDE_PLUGIN_MANIFEST], {
    workspacePath: (path) => `${pluginDir}/${path}`, configPath,
  });
  expect(sources).toEqual([]);
});

test("shipping skills Claude would not load widens the plugin's scope", async () => {
  const { root, sources } = await plugin(["./skills/core"], skillFiles("skills/core/a", "skills/extra/b", "skills/extra/c"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/core/a", "skills/extra/b", "skills/extra/c"));
  expect(qualified.map((source) => [source.widened, source.narrowed])).toEqual([[["skills/extra/b", "skills/extra/c"], []]]);
});

test("a skill Claude loads that the package leaves out narrows the plugin's scope", async () => {
  const { root, sources } = await plugin(["./skills/x/a"], skillFiles("skills/x/a", "skills/x/b"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/x/b"));
  expect(qualified.map((source) => [source.widened, source.narrowed])).toEqual([[["skills/x/b"], ["skills/x/a"]]]);
});

test("a package that keeps Claude's membership records nothing, and a failed build judges nothing", async () => {
  const { root, sources } = await plugin(["./skills/x/a"], skillFiles("skills/x/a", "skills/x/b"));
  expect(qualifyManifestScopeSources(sources, graph(root), shipped("skills/x/a"))).toEqual([]);
  const failed = { ok: false, data: [] } as unknown as Parameters<typeof qualifyManifestScopeSources>[2];
  expect(qualifyManifestScopeSources(sources, graph(root), failed)).toEqual([]);
});

test("scope changes are recorded as blocking findings without editing the manifest", async () => {
  const { root, sources } = await plugin(["./skills/x/a"], skillFiles("skills/x/a", "skills/x/b"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/x/b"));
  const manifest = await Bun.file(join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST)).text();
  const flags = manifestScopeFindings(qualified[0]!, manifest);
  expect(flags.map((flag) => [flag.code, flag.severity])).toEqual([
    [MANIFEST_SCOPE_CHANGED_CODE, "error"],
    [MANIFEST_SCOPE_CHANGED_CODE, "error"],
  ]);
  expect(flags[0]?.message).toContain("skills/x/b");
  expect(flags[1]?.message).toContain("skills/x/a");
  expect(() => manifestScopeFindings(qualified[0]!, `${manifest}\n`)).toThrow("changed after manifest scope capture");

  const recorded = await recordImportedFindings(root, { manifestScopes: qualified });
  expect(recorded.flags).toHaveLength(2);
  expect(recorded.writtenPaths).toEqual([MIGRATION_STATE_PATH]);
  expect(await Bun.file(join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST)).text()).toBe(manifest);
  await expect(recordImportedFindings(root, { manifestScopes: qualified })).rejects.toThrow("already has migration records");
});

test("a package that was not emitted judges nothing, while an emitted package without skills narrows", async () => {
  const { root, sources } = await plugin(["./skills/x/a"], skillFiles("skills/x/a", "skills/x/b"));
  const none = { ok: true, data: [{ path: `${ISOLATED_OUT_ROOT}/plugins/other/.claude-plugin/plugin.json` }] } as unknown as Parameters<typeof qualifyManifestScopeSources>[2];
  expect(qualifyManifestScopeSources(sources, graph(root), none)).toEqual([]);
  const empty = { ok: true, data: [{ path: `${outputRoot}/.claude-plugin/plugin.json` }] } as unknown as Parameters<typeof qualifyManifestScopeSources>[2];
  expect(qualifyManifestScopeSources(sources, graph(root), empty).map((source) => source.narrowed)).toEqual([["skills/x/a"]]);
});

test("a nested SKILL.md is a companion of its skill, not a skill of its own", async () => {
  const files = { ...skillFiles("skills/x/a", "skills/x/b"), "skills/x/b/references/example/SKILL.md": "---\nname: example\n---\n" };
  const { root, sources } = await plugin(["./skills/x/a"], files);
  expect(sources[0]?.skillDirectories).toEqual(["skills/x/a", "skills/x/b"]);
  const build = shipped("skills/x/a", "skills/x/b");
  const data = [...(build as unknown as { data: object[] }).data, {
    path: `${outputRoot}/skills/b/references/example/SKILL.md`,
    sourcePath: `${pluginDir}/skills/x/b/references/example/SKILL.md`,
  }];
  const qualified = qualifyManifestScopeSources(sources, graph(root), { ok: true, data } as unknown as Parameters<typeof qualifyManifestScopeSources>[2]);
  expect(qualified.map((source) => [source.widened, source.narrowed])).toEqual([[["skills/x/b"], []]]);
});
