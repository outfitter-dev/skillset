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

test("a manifest that lists every skill, or uses the default directory scope, is not captured", async () => {
  const files = skillFiles("skills/a", "skills/b");
  expect((await plugin(["./skills/a/", "./skills/b"], files)).sources).toEqual([]);
  expect((await plugin("./skills/", files)).sources).toEqual([]);
  expect((await plugin(undefined, files)).sources).toEqual([]);
  expect((await plugin(["./skills"], files)).sources).toEqual([]);
});

test("unlisted skills are captured, and non-literal entries leave the manifest unjudged", async () => {
  const files = skillFiles("skills/core/a", "skills/core/b", "skills/extra/c");
  const { sources } = await plugin(["./skills/core/a", "./skills/core/b"], files);
  expect(sources).toHaveLength(1);
  expect(sources[0]?.listedEntries).toEqual(["skills/core/a", "skills/core/b"]);
  expect(sources[0]?.skillDirectories).toEqual(["skills/core/a", "skills/core/b", "skills/extra/c"]);
  expect((await plugin(["./skills/*"], files)).sources).toEqual([]);
  expect((await plugin(["../elsewhere"], files)).sources).toEqual([]);
  expect((await plugin([42], files)).sources).toEqual([]);
});

test("a symlinked manifest is never read", async () => {
  const root = await createTestFixtureRoot("manifest-scope-link-");
  await mkdir(join(root, pluginDir, ".claude-plugin"), { recursive: true });
  await Bun.write(join(root, "outside.json"), JSON.stringify({ skills: ["./skills/a"] }));
  await symlink(join(root, "outside.json"), join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST));
  const files = { ...skillFiles("skills/a", "skills/b") };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureManifestScope(join(root, pluginDir), [...Object.keys(files), CLAUDE_PLUGIN_MANIFEST], {
    workspacePath: (path) => `${pluginDir}/${path}`, configPath,
  });
  expect(sources).toEqual([]);
});

test("shipping unlisted skills widens the curated scope", async () => {
  const { root, sources } = await plugin(["./skills/core"], skillFiles("skills/core/a", "skills/extra/b", "skills/extra/c"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/core/a", "skills/extra/b", "skills/extra/c"));
  expect(qualified.map((source) => [source.widened, source.narrowed])).toEqual([[["skills/extra/b", "skills/extra/c"], []]]);
});

test("a listed skill the package leaves out narrows the curated scope", async () => {
  const { root, sources } = await plugin(["./skills/a"], skillFiles("skills/a", "skills/b"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/b"));
  expect(qualified.map((source) => [source.widened, source.narrowed])).toEqual([[["skills/b"], ["skills/a"]]]);
});

test("a package that keeps the curated list records nothing, and a failed build judges nothing", async () => {
  const { root, sources } = await plugin(["./skills/a"], skillFiles("skills/a", "skills/b"));
  expect(qualifyManifestScopeSources(sources, graph(root), shipped("skills/a"))).toEqual([]);
  const failed = { ok: false, data: [] } as unknown as Parameters<typeof qualifyManifestScopeSources>[2];
  expect(qualifyManifestScopeSources(sources, graph(root), failed)).toEqual([]);
});

test("scope changes are recorded as blocking findings without editing the manifest", async () => {
  const { root, sources } = await plugin(["./skills/a"], skillFiles("skills/a", "skills/b"));
  const qualified = qualifyManifestScopeSources(sources, graph(root), shipped("skills/b"));
  const manifest = await Bun.file(join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST)).text();
  const flags = manifestScopeFindings(qualified[0]!, manifest);
  expect(flags.map((flag) => [flag.code, flag.severity])).toEqual([
    [MANIFEST_SCOPE_CHANGED_CODE, "error"],
    [MANIFEST_SCOPE_CHANGED_CODE, "error"],
  ]);
  expect(flags[0]?.message).toContain("skills/b");
  expect(flags[1]?.message).toContain("skills/a");
  expect(() => manifestScopeFindings(qualified[0]!, `${manifest}\n`)).toThrow("changed after manifest scope capture");

  const recorded = await recordImportedFindings(root, { manifestScopes: qualified });
  expect(recorded.flags).toHaveLength(2);
  expect(recorded.writtenPaths).toEqual([MIGRATION_STATE_PATH]);
  expect(await Bun.file(join(root, pluginDir, CLAUDE_PLUGIN_MANIFEST)).text()).toBe(manifest);
  await expect(recordImportedFindings(root, { manifestScopes: qualified })).rejects.toThrow("already has migration records");
});
