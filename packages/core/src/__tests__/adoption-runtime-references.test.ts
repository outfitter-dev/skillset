import { expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  captureRuntimeReferences,
  dynamicPackageReferences,
  qualifyRuntimeReferenceSources,
  RUNTIME_REFERENCE_DYNAMIC_CODE,
  RUNTIME_REFERENCE_OMITTED_CODE,
  runtimeReferenceFindings,
  type RuntimeReferenceSource,
} from "../adoption-runtime-references";
import { recordImportedFindings } from "../adoption-findings";
import { ISOLATED_OUT_ROOT } from "../build";
import { MIGRATION_STATE_PATH } from "../migration-state";
import type { BuildGraph } from "../types";

const pluginDir = ".skillset/plugins/demo";
const configPath = `${pluginDir}/skillset.yaml`;
const outputRoot = `${ISOLATED_OUT_ROOT}/plugins/demo`;

async function plugin(files: Readonly<Record<string, string>>) {
  const root = await createTestFixtureRoot("runtime-references-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureRuntimeReferences(join(root, pluginDir), Object.keys(files), {
    workspacePath: (path) => `${pluginDir}/${path}`,
    configPath,
  });
  return { root, sources };
}

function referenced(sources: readonly RuntimeReferenceSource[]): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(sources.map((source) => [source.pluginPath, source.referencedPaths]));
}

function graph(root: string, enabled: readonly string[] = ["claude"]): BuildGraph {
  const targets = Object.fromEntries(["claude", "codex", "cursor"].map((target) => [target, { enabled: enabled.includes(target) }]));
  const plugins = [{ id: "demo", configPath, targets }];
  return { rootPath: root, plugins, root: { outputs: { plugins: { claude: "plugins", codex: "plugins", cursor: "plugins" } } } } as unknown as BuildGraph;
}

function emitted(...paths: readonly (string | { readonly path: string; readonly sourcePath: string })[]) {
  const data = paths.map((entry) => typeof entry === "string"
    ? { path: `${outputRoot}/${entry}` }
    : { path: `${outputRoot}/${entry.path}`, sourcePath: entry.sourcePath });
  return { ok: true, data } as unknown as Parameters<typeof qualifyRuntimeReferenceSources>[2];
}

test("only whole path tokens in non-documentation files count as references", async () => {
  const { sources } = await plugin({
    "index.js": "export {};",
    "index.json": "{}",
    "scripts/start.sh": "node \"${CLAUDE_PLUGIN_ROOT}/index.js\"\n",
    "scripts/vendored.sh": "cd \"$CLAUDE_PLUGIN_ROOT\" && node vendor/index.js && cat index.json && node my-index.js\n",
    "README.md": "Run index.js to start.",
    "notes.TXT": "index.js",
    "_claude/hooks/hooks.json": JSON.stringify({ command: "${CLAUDE_PLUGIN_ROOT}/scripts/start.sh" }),
    "skillset.yaml": "name: index.js\n",
  });
  expect(referenced(sources)).toEqual({
    "_claude/hooks/hooks.json": ["scripts/start.sh"],
    "scripts/start.sh": ["index.js"],
    "scripts/vendored.sh": ["index.json"],
  });
});

test("symlinked files are never read as references", async () => {
  const root = await createTestFixtureRoot("runtime-references-link-");
  await mkdir(join(root, pluginDir, "scripts"), { recursive: true });
  await Bun.write(join(root, "outside.sh"), "node index.js");
  await Bun.write(join(root, pluginDir, "index.js"), "");
  await symlink(join(root, "outside.sh"), join(root, pluginDir, "scripts/start.sh"));
  const sources = await captureRuntimeReferences(join(root, pluginDir), ["index.js", "scripts/start.sh"], {
    workspacePath: (path) => `${pluginDir}/${path}`, configPath,
  });
  expect(sources).toEqual([]);
});

test("only a successful render that ships the referencing file establishes an omission", async () => {
  const { root, sources } = await plugin({ "index.js": "", "scripts/start.sh": "cd \"$CLAUDE_PLUGIN_ROOT\" && node ./index.js" });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), { ok: false, data: [] })).toEqual([]);
  expect(qualifyRuntimeReferenceSources(sources, graph(root), emitted())).toEqual([]);
  expect(qualifyRuntimeReferenceSources(sources, graph(root), emitted("scripts/start.sh", "index.js"))).toEqual([]);
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("scripts/start.sh"));
  expect(qualified.map((source) => source.omittedPaths)).toEqual([["index.js"]]);
});

test("provider-scoped sources are judged at their package path", async () => {
  const { root, sources } = await plugin({
    "_claude/hooks/hooks.json": "{\"command\":\"${CLAUDE_PLUGIN_ROOT}/server.js\"}",
    "server.js": "",
  });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), emitted("_claude/hooks/hooks.json"))).toEqual([]);
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("hooks/hooks.json"));
  expect(qualified.map((source) => [source.pluginPath, source.omittedPaths])).toEqual([["_claude/hooks/hooks.json", ["server.js"]]]);
});

test("an omitted reference records one blocking flag per omitted file and refuses a repeat", async () => {
  const content = "cd \"$CLAUDE_PLUGIN_ROOT\" && node index.js && node lib/util.js";
  const { root, sources } = await plugin({ "index.js": "", "lib/util.js": "", "scripts/start.sh": content });
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("scripts/start.sh"));
  const flags = runtimeReferenceFindings(qualified[0]!, content);
  expect(flags.map((flag) => [flag.code, flag.severity, flag.disposition, flag.source.path])).toEqual([
    [RUNTIME_REFERENCE_OMITTED_CODE, "error", "lossy-unsupported", `${pluginDir}/scripts/start.sh`],
    [RUNTIME_REFERENCE_OMITTED_CODE, "error", "lossy-unsupported", `${pluginDir}/scripts/start.sh`],
  ]);
  expect(flags[0]?.message).toContain("names index.js");
  expect(new Set(flags.map((flag) => flag.id)).size).toBe(2);
  expect(() => runtimeReferenceFindings(qualified[0]!, `${content}\n`)).toThrow("changed after");

  const recorded = await recordImportedFindings(root, { runtimeReferences: qualified });
  expect(recorded.flags).toHaveLength(2);
  expect(recorded.writtenPaths).toEqual([MIGRATION_STATE_PATH]);
  expect(await Bun.file(join(root, pluginDir, "scripts/start.sh")).text()).toBe(content);
  await expect(recordImportedFindings(root, { runtimeReferences: qualified })).rejects.toThrow("already has migration records");
});

test("a module-relative token names the sibling file, while a root variable still names the root", async () => {
  const { sources } = await plugin({
    "helper.js": "",
    "scripts/helper.js": "",
    "scripts/start.js": "import './helper.js';",
    "scripts/root.sh": "node \"${CLAUDE_PLUGIN_ROOT}/helper.js\"",
    "scripts/bare.sh": "cd \"$CLAUDE_PLUGIN_ROOT\" && node index.js",
    "index.js": "",
  });
  expect(referenced(sources)).toEqual({
    "scripts/bare.sh": ["index.js"],
    "scripts/root.sh": ["helper.js"],
    "scripts/start.js": ["scripts/helper.js"],
  });
});

test("a referencing file shipped under another path still qualifies by its render provenance", async () => {
  const { root, sources } = await plugin({ "hooks/hooks.json": "{\"command\":\"cd ${CLAUDE_PLUGIN_ROOT} && node ./index.js\"}", "index.js": "" });
  const relocated = emitted({ path: ".cursor-plugin/hooks.json", sourcePath: `${pluginDir}/hooks/hooks.json` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), relocated).map((source) => source.omittedPaths)).toEqual([["index.js"]]);
  const elsewhere = emitted({ path: ".cursor-plugin/hooks.json", sourcePath: `${pluginDir}/other.json` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), elsewhere)).toEqual([]);
});

test("a scoped source for a disabled provider is not shipped by another provider's file at the same path", async () => {
  const { root, sources } = await plugin({
    "_claude/scripts/start.sh": "echo claude",
    "_cursor/scripts/start.sh": "cd \"$CURSOR_PLUGIN_ROOT\" && node ./index.js",
    "index.js": "",
  });
  expect(sources.map((source) => source.pluginPath)).toEqual(["_cursor/scripts/start.sh"]);
  expect(qualifyRuntimeReferenceSources(sources, graph(root, ["claude"]), emitted("scripts/start.sh"))).toEqual([]);
  const attributed = emitted({ path: "scripts/start.sh", sourcePath: `${pluginDir}/_claude/scripts/start.sh` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root, ["claude", "cursor"]), attributed)).toEqual([]);
  expect(qualifyRuntimeReferenceSources(sources, graph(root, ["cursor"]), emitted("scripts/start.sh")).map((source) => source.omittedPaths)).toEqual([["index.js"]]);
});

test("a standards-only render still qualifies references in the shared package", async () => {
  const { root, sources } = await plugin({ "index.js": "", "scripts/start.sh": "cd \"$CLAUDE_PLUGIN_ROOT\" && node ./index.js" });
  expect(qualifyRuntimeReferenceSources(sources, graph(root, []), emitted("scripts/start.sh")).map((source) => source.omittedPaths)).toEqual([["index.js"]]);
});

test("only plugin-root variables make a path package-relative", async () => {
  const { sources } = await plugin({
    "index.js": "",
    "scripts/home.sh": "node \"${HOME}/index.js\"",
    "scripts/bare.sh": "node $TMPDIR/index.js",
    "scripts/root.sh": "node \"$CLAUDE_PLUGIN_ROOT/index.js\"",
    "scripts/portable.sh": "node \"${PLUGIN_ROOT}/index.js\"",
  });
  expect(sources.map((source) => source.pluginPath)).toEqual(["scripts/portable.sh", "scripts/root.sh"]);
});

test("a referenced file shipped elsewhere in the package by provenance is not omitted", async () => {
  const { root, sources } = await plugin({ "subagents/config.json": "{}", "subagents/start.js": "import './config.json';" });
  const moved = emitted(
    { path: "agents/start.js", sourcePath: `${pluginDir}/subagents/start.js` },
    { path: "agents/config.json", sourcePath: `${pluginDir}/subagents/config.json` }
  );
  expect(qualifyRuntimeReferenceSources(sources, graph(root), moved)).toEqual([]);
  const alone = emitted({ path: "agents/start.js", sourcePath: `${pluginDir}/subagents/start.js` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), alone).map((source) => source.omittedPaths)).toEqual([["subagents/config.json"]]);
});

test("binary files and files without the referenced name are not scanned as references", async () => {
  const { sources } = await plugin({ "index.js": "", "assets/logo.bin": "\u0000index.js", "scripts/other.sh": "echo hi" });
  expect(sources).toEqual([]);
});

test("a root reference to a relocated companion is still omitted", async () => {
  const { root, sources } = await plugin({ "subagents/config.json": "{}", "scripts/start.sh": "cat \"${CLAUDE_PLUGIN_ROOT}/subagents/config.json\"" });
  const moved = emitted("scripts/start.sh", { path: "agents/config.json", sourcePath: `${pluginDir}/subagents/config.json` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), moved).map((source) => source.omittedPaths)).toEqual([["subagents/config.json"]]);
});

test("only plugin-root paths with run-time parts count as dynamic references", () => {
  const content = [
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js"',
    "bash $CLAUDE_PLUGIN_ROOT/hooks/*.sh",
    'cat "${PLUGIN_ROOT}/data/${MODE}.json"',
    "run ${CODEX_PLUGIN_ROOT}/bin/tool-%ARCH%.exe",
    "node ${CLAUDE_PLUGIN_ROOT}/scripts/start.js",
    "ls $HOME/$USER/*.sh",
    "node ./scripts/$NAME.js",
    "node ${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js",
  ].join("\n");
  expect(dynamicPackageReferences(content)).toEqual([
    "$CLAUDE_PLUGIN_ROOT/hooks/*.sh",
    "${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js",
    "${CODEX_PLUGIN_ROOT}/bin/tool-%ARCH%.exe",
    "${PLUGIN_ROOT}/data/${MODE}.json",
  ]);
  expect(dynamicPackageReferences("no root variable here: $NAME/*.js")).toEqual([]);
  const many = Array.from({ length: 25 }, (_, index) => `$CLAUDE_PLUGIN_ROOT/s/$X${String(index).padStart(2, "0")}`).join("\n");
  expect(dynamicPackageReferences(many)).toHaveLength(20);
  expect(dynamicPackageReferences(`$CLAUDE_PLUGIN_ROOT/$${"a".repeat(300)}`)[0]).toHaveLength(161);
});

test("a shipped file with a dynamic package path records one advisory and no invented omission", async () => {
  const content = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js"\n';
  const { root, sources } = await plugin({ "hooks/run.sh": content, "scripts/a.js": "" });
  expect(sources).toEqual([expect.objectContaining({ pluginPath: "hooks/run.sh", referencedPaths: [], dynamicReferences: ["${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js"] })]);
  expect(qualifyRuntimeReferenceSources(sources, graph(root), emitted("scripts/a.js"))).toEqual([]);
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("hooks/run.sh"));
  expect(qualified).toEqual([expect.objectContaining({ omittedPaths: [] })]);
  const flags = runtimeReferenceFindings(qualified[0]!, content);
  expect(flags.map((flag) => [flag.code, flag.severity, flag.disposition])).toEqual([[RUNTIME_REFERENCE_DYNAMIC_CODE, "warning", "ambiguous"]]);
  expect(flags[0]?.message).toContain("builds the package path ${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js at run time");

  const recorded = await recordImportedFindings(root, { runtimeReferences: qualified });
  expect(recorded.flags).toHaveLength(1);
  expect(await Bun.file(join(root, pluginDir, "hooks/run.sh")).text()).toBe(content);
  await expect(recordImportedFindings(root, { runtimeReferences: qualified })).rejects.toThrow("already has migration records");
});

test("a dynamic path in a documentation file is not reported", async () => {
  const { sources } = await plugin({ "README.md": "Run ${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js.\n" });
  expect(sources).toEqual([]);
});

test("a reference to a name import renamed is omitted and says what it became", async () => {
  const root = await createTestFixtureRoot("runtime-references-renamed-");
  const files = { "LICENSE.txt": "Terms.\n", "hooks/notice.sh": "cat ${CLAUDE_PLUGIN_ROOT}/LICENSE\n", "hooks/ok.sh": "cat ${CLAUDE_PLUGIN_ROOT}/LICENSE.txt\n" };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureRuntimeReferences(join(root, pluginDir), Object.keys(files), {
    workspacePath: (path) => `${pluginDir}/${path}`,
    configPath,
    renamedFiles: new Map([["LICENSE", "LICENSE.txt"]]),
  });
  expect(referenced(sources)).toEqual({ "hooks/notice.sh": ["LICENSE"], "hooks/ok.sh": ["LICENSE.txt"] });
  expect(sources.find((source) => source.pluginPath === "hooks/notice.sh")?.renamedPaths).toEqual({ LICENSE: "LICENSE.txt" });
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("LICENSE.txt", "hooks/notice.sh", "hooks/ok.sh"));
  expect(qualified.map((source) => [source.pluginPath, source.omittedPaths])).toEqual([["hooks/notice.sh", ["LICENSE"]]]);
  const flags = runtimeReferenceFindings(qualified[0]!, files["hooks/notice.sh"]);
  expect(flags.map((flag) => [flag.code, flag.severity])).toEqual([[RUNTIME_REFERENCE_OMITTED_CODE, "error"]]);
  expect(flags[0]?.message).toContain("import renamed that file to LICENSE.txt");
  expect(flags[0]?.evidence.map((item) => item.summary)).toContain("Import renamed LICENSE to LICENSE.txt.");
});

test("a renamed original that is still imported under its own name is judged as that file", async () => {
  const root = await createTestFixtureRoot("runtime-references-renamed-kept-");
  const files = { LICENSE: "Terms.\n", "hooks/notice.sh": "cat ${CLAUDE_PLUGIN_ROOT}/LICENSE\n" };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureRuntimeReferences(join(root, pluginDir), Object.keys(files), {
    workspacePath: (path) => `${pluginDir}/${path}`,
    configPath,
    renamedFiles: new Map([["LICENSE", "LICENSE.txt"]]),
  });
  expect(sources[0]?.renamedPaths).toBeUndefined();
  expect(referenced(sources)).toEqual({ "hooks/notice.sh": ["LICENSE"] });
});

test("a computed notice path is only dynamic, while a split-quoted literal still names the renamed notice", async () => {
  const root = await createTestFixtureRoot("runtime-references-renamed-computed-");
  const files = {
    "LICENSE.txt": "Terms.\n",
    "hooks/glob.sh": "cat ${CLAUDE_PLUGIN_ROOT}/LICENSE*\n",
    "hooks/ext.sh": "EXT=.txt; cat \"${CLAUDE_PLUGIN_ROOT}/LICENSE${EXT}\"\n",
    "hooks/split.sh": "cat \"${CLAUDE_PLUGIN_ROOT}\"/LICENSE\n",
    "hooks/hooks.json": JSON.stringify({ command: "cat \"${CLAUDE_PLUGIN_ROOT}\"/LICENSE" }),
    "hooks/both.sh": "cat ${CLAUDE_PLUGIN_ROOT}/LICENSE*; cat ${CLAUDE_PLUGIN_ROOT}/LICENSE\n",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, pluginDir, path)), { recursive: true });
    await Bun.write(join(root, pluginDir, path), content);
  }
  const sources = await captureRuntimeReferences(join(root, pluginDir), Object.keys(files), {
    workspacePath: (path) => `${pluginDir}/${path}`,
    configPath,
    renamedFiles: new Map([["LICENSE", "LICENSE.txt"]]),
  });
  expect(referenced(sources)).toEqual({
    "hooks/both.sh": ["LICENSE"],
    "hooks/ext.sh": [],
    "hooks/glob.sh": [],
    "hooks/hooks.json": ["LICENSE"],
    "hooks/split.sh": ["LICENSE"],
  });
  const dynamic = Object.fromEntries(sources.map((source) => [source.pluginPath, source.dynamicReferences ?? []]));
  expect(dynamic["hooks/glob.sh"]).toEqual(["${CLAUDE_PLUGIN_ROOT}/LICENSE*"]);
  expect(dynamic["hooks/ext.sh"]).toEqual(["${CLAUDE_PLUGIN_ROOT}/LICENSE${EXT}"]);
  expect(dynamic["hooks/split.sh"]).toEqual([]);
});

test("a root variable quoted apart from its path still leads a dynamic reference", () => {
  expect(dynamicPackageReferences("node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/$NAME.js")).toEqual(["${CLAUDE_PLUGIN_ROOT}/scripts/$NAME.js"]);
});

test("a reference to a subagent file by its shipped agents/ name is judged at that path", async () => {
  const { root, sources } = await plugin({ "subagents/settings.json": "{}", "scripts/start.sh": "cat \"${CLAUDE_PLUGIN_ROOT}/agents/settings.json\"" });
  expect(referenced(sources)).toEqual({ "scripts/start.sh": ["subagents/settings.json"] });
  const shipped = emitted("scripts/start.sh", { path: "agents/settings.json", sourcePath: `${pluginDir}/subagents/settings.json` });
  expect(qualifyRuntimeReferenceSources(sources, graph(root), shipped)).toEqual([]);
  const omitted = qualifyRuntimeReferenceSources(sources, graph(root, ["codex"]), emitted("scripts/start.sh"));
  expect(omitted.map((source) => source.omittedPaths)).toEqual([["subagents/settings.json"]]);
  const [finding] = runtimeReferenceFindings(omitted[0]!, "cat \"${CLAUDE_PLUGIN_ROOT}/agents/settings.json\"");
  expect(finding?.message).toContain("names agents/settings.json");
});

test("a bare token in a nested file names a package file only when the file anchors itself to the package", async () => {
  const { sources } = await plugin({
    "AGENTS.md": "Repository notes.",
    "index.js": "",
    "hooks/stop-hook.sh": "cat <<EOF\nRead any AGENTS.md files in the project, then check ./index.js.\nEOF\n",
    "scripts/session-start.sh": "PLUGIN_DIR=\"$CLAUDE_PLUGIN_ROOT\"\ncd \"$PLUGIN_DIR\"\nnode index.js\n",
    "start.sh": "node index.js",
  });
  expect(referenced(sources)).toEqual({
    "scripts/session-start.sh": ["index.js"],
    "start.sh": ["index.js"],
  });
});

test("a computed plugin-root path still anchors the file for its literal names", async () => {
  const content = 'cd "${CLAUDE_PLUGIN_ROOT}/${SUBDIR:-.}" && node ./index.js\n';
  const { root, sources } = await plugin({ "hooks/run.sh": content, "index.js": "" });
  expect(sources).toEqual([expect.objectContaining({
    pluginPath: "hooks/run.sh",
    referencedPaths: ["index.js"],
    dynamicReferences: ["${CLAUDE_PLUGIN_ROOT}/${SUBDIR:-.}"],
  })]);
  const qualified = qualifyRuntimeReferenceSources(sources, graph(root), emitted("hooks/run.sh"));
  expect(qualified).toEqual([expect.objectContaining({ omittedPaths: ["index.js"] })]);
  expect(runtimeReferenceFindings(qualified[0]!, content).map((flag) => flag.code).sort()).toEqual(
    [RUNTIME_REFERENCE_DYNAMIC_CODE, RUNTIME_REFERENCE_OMITTED_CODE].sort()
  );
});
