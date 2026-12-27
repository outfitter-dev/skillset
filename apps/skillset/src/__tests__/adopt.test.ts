import { expect, test } from "bun:test";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { buildSkillset, createOperationalPathContext, resolveOperationalPath } from "@skillset/core";
import { parseMarkdown } from "@skillset/core/internal/yaml";

import { adoptCandidateId, adoptSkillset, renderAdoptReportMarkdown } from "../adopt";
import { ISOLATED_OUT_ROOT } from "@skillset/core";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
} from "../../../../scripts/test-helpers/git-remote";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const AGENTS_CONTENT = "# Demo agents\n\nHandwritten instructions.\n";

const MARKETPLACE_FIXTURE: Record<string, string> = {
  ".claude-plugin/marketplace.json": JSON.stringify({
    name: "demo-marketplace",
    plugins: [{ name: "demo", source: "./plugins/demo" }],
  }),
  ".claude/commands/x.md": "---\ndescription: Project command.\n---\n\nDo x.\n",
  "AGENTS.md": AGENTS_CONTENT,
  "README.md": "# Demo repo\n",
  "plugins/demo/.claude-plugin/plugin.json": JSON.stringify({
    name: "demo",
    version: "1.0.0",
  }),
  "plugins/demo/commands/hello.md": "---\ndescription: Say hello.\n---\n\nSay hello.\n",
  "plugins/demo/skills/demo-skill/SKILL.md":
    "---\nname: demo-skill\ndescription: Demo skill.\n---\n\nBody.\n",
};

test("SET-312: create is restored while removed setup commands have no aliases", async () => {
  const create = await runSkillsetCli("create");
  const adopt = await runSkillsetCli("adopt", ".");
  expect(create.exitCode).toBe(2);
  expect(adopt.exitCode).toBe(2);
  expect(create.stderr).toContain("create requires a name");
  expect(adopt.stderr).toContain("expected command");
  const packageJson = JSON.parse(await readFile(join(import.meta.dir, "../../package.json"), "utf8")) as { readonly bin: Record<string, string> };
  expect(packageJson.bin).not.toHaveProperty("create-skillset");
});

test("SET-277: non-interactive init adoption can select one stable candidate", async () => {
  const root = await fixture({
    ".agents/skills/one/SKILL.md": "---\nname: one\ndescription: One.\n---\n\nOne.\n",
    ".claude/skills/two/SKILL.md": "---\nname: two\ndescription: Two.\n---\n\nTwo.\n",
  });
  const plan = await adoptSkillset(root);
  const selected = plan.candidates.find((candidate) => candidate.path === ".agents/skills");
  expect(selected).toBeDefined();
  const report = await adoptSkillset(root, { candidates: [adoptCandidateId(selected!)], write: true });
  expect(report.imports).toHaveLength(1);
  expect(report.imports[0]?.candidate.path).toBe(".agents/skills");
  expect(await Bun.file(join(root, ".skillset/skills/one/SKILL.md")).exists()).toBe(true);
  expect(await Bun.file(join(root, ".skillset/skills/two/SKILL.md")).exists()).toBe(false);
});

test("init adoption imports provider-neutral root skill collections", async () => {
  const root = await fixture({
    "skills/animate/SKILL.md": "---\nname: animate\ndescription: Animate UI.\n---\n\n```jsx\n<motion.div animate={{ x: 100 }} />\n```\n",
    "skills/animate/RECIPES.md": "# Recipes\n",
  });

  const plan = await adoptSkillset(root);
  expect(plan.candidates).toEqual([{ kind: "skills", path: "skills" }]);

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(true);
  expect(report.imports).toEqual([
    expect.objectContaining({
      candidate: { kind: "skills", path: "skills" },
      ok: true,
    }),
  ]);
  expect(await Bun.file(join(root, ".skillset/skills/animate/SKILL.md")).exists()).toBe(true);
  expect(await Bun.file(join(root, ".skillset/skills/animate/RECIPES.md")).exists()).toBe(true);
});

test("adopt plan mode surveys only and writes nothing", async () => {
  const root = await fixture(MARKETPLACE_FIXTURE);
  const before = await walkFiles(root);

  const report = await adoptSkillset(root);

  expect(report.write).toBe(false);
  expect(report.ok).toBe(true);
  expect(report.acquisition).toEqual({ input: root, kind: "path", rootPath: root });
  expect(report.alreadyAdopted).toBe(false);
  expect(report.candidates).toEqual([
    { kind: "plugin", path: "plugins/demo" },
  ]);
  expect(report.surveySkips.map((skip) => skip.path)).toEqual([".claude/commands"]);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "target-native-islands",
      sourceUnit: "claude.commands:commands",
      status: "intentionally_skipped",
      target: "claude",
    })
  );
  expect(report.imports).toEqual([]);
  expect(report.builtFiles).toBe(0);
  expect(report.cutover).toEqual([]);
  expect(await walkFiles(root)).toEqual(before);
});

test("adopt reports current and dedicated workspaces as already adopted", async () => {
  const ordinary = await fixture({
    "skillset.yaml": "compile:\n  targets:\n    - claude\n",
    ".skillset/skills/existing/SKILL.md":
      "---\nname: existing\ndescription: Existing skill.\n---\n\nBody.\n",
  });
  const dedicated = await fixture({
    "skillset.yaml": "compile:\n  targets:\n    - claude\n",
    ".skillset/skills/existing/SKILL.md":
      "---\nname: existing\ndescription: Existing skill.\n---\n\nBody.\n",
  });

  const ordinaryReport = await adoptSkillset(ordinary);
  const dedicatedReport = await adoptSkillset(dedicated);

  expect(ordinaryReport.alreadyAdopted).toBe(true);
  expect(dedicatedReport.alreadyAdopted).toBe(true);
  const cli = await runSkillsetCli("init", "--root", ordinary, "--adopt", "all");
  expect(cli.stdout).toContain("repo already has a Skillset workspace marker");
  expect(cli.stdout).not.toContain("repo already has skillset.yaml");
  const markdown = renderAdoptReportMarkdown(ordinaryReport, { rootPath: ordinary });
  expect(markdown).toContain("repo already had a Skillset workspace marker");
  expect(markdown).not.toContain("repo already had `skillset.yaml`");
});

test("SET-277: adoption resolves relative destinations from the caller cwd", async () => {
  const cwd = await createTestFixtureRoot("skillset-adopt-cwd-");
  const source = join(cwd, "source");
  await mkdir(source);
  await writeFile(join(source, "AGENTS.md"), AGENTS_CONTENT, "utf8");

  const report = await adoptSkillset("source", {
    cwd,
    destination: "destination",
    write: true,
  });

  expect(report.ok).toBe(true);
  expect(report.rootPath).toBe(join(cwd, "destination"));
  expect(await Bun.file(join(cwd, "destination/AGENTS.md")).exists()).toBe(true);
});

for (const entry of ["parent", "leaf", "dangling"] as const) {
  test(`adoption refuses a linked destination ${entry} before copying`, async () => {
    const cwd = await createTestFixtureRoot("skillset-acquisition-");
    const source = await fixture({ "AGENTS.md": AGENTS_CONTENT });
    const outside = join(cwd, "outside");
    const link = join(cwd, "link");
    if (entry !== "dangling") await mkdir(outside);
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    const destination = entry === "leaf" ? link : join(link, "new", "repo");

    await expect(adoptSkillset(source, { cwd, destination, write: true }))
      .rejects.toThrow("symbolic link");

    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    if (entry === "dangling") expect(await exists(outside)).toBe(false);
    else expect(await readdir(outside)).toEqual([]);
  });
}

test("adoption checks absolute destinations outside the caller root", async () => {
  const source = await fixture({ "AGENTS.md": AGENTS_CONTENT });
  const parent = await createTestFixtureRoot("skillset-acquisition-");
  const actual = join(parent, "real");
  const linked = join(parent, "linked");
  await mkdir(actual);
  await symlink(actual, linked, process.platform === "win32" ? "junction" : "dir");
  await expect(adoptSkillset(source, { cwd: source, destination: join(linked, "repo"), write: true }))
    .rejects.toThrow("symbolic link");
  expect(await readdir(actual)).toEqual([]);
});

test("adoption accepts only empty existing destination directories", async () => {
  const cwd = await createTestFixtureRoot("skillset-acquisition-");
  const source = await fixture({ "AGENTS.md": AGENTS_CONTENT });
  const destination = join(cwd, "repo");
  const sentinel = join(destination, "owner.txt");
  await mkdir(destination);
  await writeFile(sentinel, "preserve this");
  await expect(adoptSkillset(source, { cwd, destination, write: true }))
    .rejects.toThrow("destination must be empty");
  expect(await readFile(sentinel, "utf8")).toBe("preserve this");
  expect(await readdir(destination)).toEqual(["owner.txt"]);

  await rm(sentinel);
  expect((await adoptSkillset(source, { cwd, destination, write: true })).ok).toBe(true);
  expect(await exists(join(destination, ".git"))).toBe(true);
});

test("adoption accepts an aliased caller root and creates ordinary child directories", async () => {
  const parent = await createTestFixtureRoot("skillset-acquisition-");
  const cwd = join(parent, "alias");
  const physical = join(parent, "project");
  await mkdir(physical);
  await symlink(physical, cwd, process.platform === "win32" ? "junction" : "dir");
  const source = await fixture({ "AGENTS.md": AGENTS_CONTENT });
  const result = await adoptSkillset(source, { cwd, destination: "new/repo", write: true });

  expect(result.ok).toBe(true);
  expect(await exists(join(physical, "new", "repo", ".git"))).toBe(true);
});

test("SET-277: local acquisition copies the adoption plan without source Git metadata", async () => {
  const source = await gitFixture(MARKETPLACE_FIXTURE);
  const parent = await createTestFixtureRoot("skillset-init-from-");
  const destination = join(parent, "local");
  const before = await walkFiles(source);
  const report = await adoptSkillset(source, { destination, write: true });

  expect(report.ok).toBe(true);
  expect(report.acquisition.kind).toBe("path");
  expect(await Bun.file(join(destination, ".skillset/plugins/demo/skillset.yaml")).exists()).toBe(true);
  expect(await exists(join(destination, ".git"))).toBe(true);
  expect(await readFile(join(destination, ".git", "config"), "utf8")).not.toContain('[remote "origin"]');
  expect(await exists(join(destination, ".git", "shallow"))).toBe(false);
  expect(await walkFiles(source)).toEqual(before);
});

test("SET-277: adoption honors an explicit workspace name", async () => {
  const source = await fixture(MARKETPLACE_FIXTURE);
  const parent = await createTestFixtureRoot("skillset-init-name-");
  const destination = join(parent, "destination");

  const result = await adoptSkillset(source, {
    destination,
    name: "team",
    write: true,
  });

  expect(result.ok).toBe(true);
  expect(await readFile(join(destination, "skillset.yaml"), "utf8")).toContain("name: team");
});

test("SET-277: init adoption resolves the repo root from a subdirectory", async () => {
  const root = await gitFixture(MARKETPLACE_FIXTURE);
  const nested = join(root, "packages", "demo");
  await mkdir(nested, { recursive: true });

  const result = await runSkillsetCliIn(nested, "init", "--adopt", "all", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await exists(join(root, ".skillset", "plugins", "demo", "skillset.yaml"))).toBe(true);
  expect(await exists(join(nested, "skillset.yaml"))).toBe(false);
});

test("SET-277: adoption preserves an explicit destination", async () => {
  const source = await gitFixture(MARKETPLACE_FIXTURE);
  const destinationName = `${source.split("/").at(-1)}-migrated`;
  const destination = join(source, "..", destinationName);
  const before = await walkFiles(source);

  const result = await adoptSkillset(source, {
    destination,
    write: true,
  });

  expect(result.ok).toBe(true);
  expect(await exists(join(destination, ".skillset", "plugins", "demo", "skillset.yaml"))).toBe(true);
  expect(await walkFiles(source)).toEqual(before);
});

test.each(["missing", "empty"])("adoption excludes the nested destination from its snapshot when %s", async (state) => {
  const source = await gitFixture(MARKETPLACE_FIXTURE);
  const destination = join(source, "migrated");
  if (state === "empty") await mkdir(destination);
  await Bun.write(join(source, "migrated-notes", "keep.txt"), "keep");

  const result = await adoptSkillset(source, {
    destination,
    write: true,
  });

  expect(result.ok).toBe(true);
  expect(await exists(join(destination, ".skillset", "plugins", "demo", "skillset.yaml"))).toBe(true);
  expect(await exists(join(destination, "migrated"))).toBe(false);
  expect(await readFile(join(destination, "migrated-notes", "keep.txt"), "utf8")).toBe("keep");
});

test.skipIf(process.platform === "win32")("adoption stages a nested POSIX directory with a literal backslash", async () => {
  const source = await gitFixture(MARKETPLACE_FIXTURE);
  const directory = "..\\migrated";
  const destination = join(source, directory);

  const result = await adoptSkillset(source, { destination, write: true });

  expect(result.ok).toBe(true);
  expect(await exists(join(destination, ".skillset", "plugins", "demo", "skillset.yaml"))).toBe(true);
  expect(await exists(join(destination, directory))).toBe(false);
});

test("SET-277: acquisition previews without creating its destination", async () => {
  const source = await fixture(MARKETPLACE_FIXTURE);
  const parent = await createTestFixtureRoot("skillset-init-preview-");
  const destination = join(parent, "preview");

  const preview = await adoptSkillset(source, { destination });

  expect(preview.write).toBe(false);
  expect(await exists(destination)).toBe(false);
});

test("SET-277: acquisition validates adoption before copying its destination", async () => {
  const source = await fixture(MARKETPLACE_FIXTURE);
  const parent = await createTestFixtureRoot("skillset-init-preflight-");
  const destination = join(parent, "invalid-selection");

  await expect(
    adoptSkillset(source, {
      candidates: ["plugin:missing"],
      destination,
      write: true,
    })
  ).rejects.toThrow("unknown adoption candidate");
  expect(await exists(destination)).toBe(false);
});

test("adopt write mode imports everything and builds the mirror", async () => {
  const root = await fixture(MARKETPLACE_FIXTURE);
  const before = await walkFiles(root);

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(true);
  expect(report.write).toBe(true);
  expect(report.imports.map((result) => [result.candidate.kind, result.ok])).toEqual([
    ["plugin", true],
  ]);
  expect(report.builtFiles).toBeGreaterThan(0);
  expect(report.buildError).toBeUndefined();
  // SET-731: the build owns the catalog now, so its identity is declared and
  // the original joins the cutover list.
  expect(report.cutover).toEqual([".claude-plugin/marketplace.json", "plugins/demo/.claude-plugin/plugin.json", "plugins/demo/skills/demo-skill/SKILL.md"]);
  expect(report.marketplace).toMatchObject({
    catalog: "demo-marketplace",
    path: ".claude-plugin/marketplace.json",
    skippedPlugins: [],
    warnings: [],
  });
  expect(await readFile(join(root, "skillset.yaml"), "utf8")).toContain(
    "marketplaces:\n  demo-marketplace:\n    targets:\n      - claude\n    plugins:\n      - plugin: demo\n"
  );

  // Imported source lands in canonical .skillset/ homes with source-origin metadata.
  expect(await readFile(join(root, "skillset.yaml"), "utf8")).toContain("targets:");
  expect(await exists(join(root, ".skillset/plugins/demo/skillset.yaml"))).toBe(true);
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(AGENTS_CONTENT);
  expect(await exists(join(root, ".skillset/rules/agents.md"))).toBe(false);
  expect(await readFile(join(root, ".skillset/plugins/demo/skillset.yaml"), "utf8")).toContain(
    "path: plugins/demo"
  );
  expect(await readFile(join(root, ".skillset/plugins/demo/skills/demo-skill/SKILL.md"), "utf8")).toContain(
    "path: plugins/demo/skills/demo-skill/SKILL.md"
  );

  // The build is isolated: the projection lives in the mirror, not the live tree.
  expect(await exists(cachePath(root, ISOLATED_OUT_ROOT))).toBe(true);
  expect(await exists(join(root, "plugins-claude"))).toBe(false);

  // The domain report remains renderable without persisting a nested receipt.
  const markdown = renderAdoptReportMarkdown(report, { rootPath: root });
  expect(markdown).toBe(renderAdoptReportMarkdown(report, { rootPath: root }));
  expect(markdown).toContain("## Summary");
  // SET-442: one section sets normalization, preservation, loss and unsupported side by side.
  const behavior = markdown.slice(markdown.indexOf("## Behavior"), markdown.indexOf("## Acquisition"));
  expect(behavior).toMatch(/^- normalized: [1-9]\d* \(\d+ import normalizations?/mu);
  for (const heading of ["preserved", "lost", "unsupported", "needs a decision"]) expect(behavior).toMatch(new RegExp(`^- ${heading}: \\d+`, "mu"));
  expect(markdown.indexOf("## Behavior")).toBeLessThan(markdown.indexOf("## Acquisition"));
  expect(markdown).toContain("## Cutover");
  expect(markdown).toContain("### Render results");
  expect(markdown).toContain("claude intentionally_skipped:");
  expect(markdown).toContain("codex rendered:");
  expect(report.cutover).not.toContain("AGENTS.md");
  expect(markdown).toContain("unmanaged");
  expect(report.ok).toBe(true);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "plugin-skills",
      sourceUnit: "plugin.demo.skill:demo-skill",
      status: "rendered",
      target: "codex",
    })
  );
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "target-native-islands",
      sourceUnit: "claude.commands:commands",
      status: "intentionally_skipped",
      target: "claude",
    })
  );
  expect(JSON.stringify(report.renderResults)).not.toContain(root);

  const explain = await runSkillsetCli("explain", ".skillset/plugins/demo", "--root", root);
  expect(explain.exitCode).toBe(0);
  expect(explain.stdout).toContain("source origin: path plugins/demo");

  // Purity: adoption only creates the root config plus paths under .skillset/.
  const added = [...(await walkFiles(root))].filter((path) => !before.has(path));
  expect(added.length).toBeGreaterThan(0);
  expect(added.every((path) => path === "skillset.yaml" || path.startsWith(".skillset/"))).toBe(true);
});

test("SET-451: adopt reports a blocked isolated build instead of claiming success", async () => {
  const root = await fixture(MARKETPLACE_FIXTURE);
  const collisionPath = cachePath(root, join(ISOLATED_OUT_ROOT, ".claude/CLAUDE.md"));
  await mkdir(dirname(collisionPath), { recursive: true });
  await writeFile(collisionPath, "user file\n", "utf8");

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain("build blocked by unmanaged-output-collision");
  expect(report.builtFiles).toBe(0);
  expect(report.renderResults.length).toBeGreaterThan(0);
  expect(await readFile(collisionPath, "utf8")).toBe("user file\n");
  expect(renderAdoptReportMarkdown(report, { rootPath: root })).toContain(
    "- build (isolated): failed"
  );
});

test("adopt elevates a root native plugin without copying workspace config into plugin source", async () => {
  const root = await fixture({
    ".claude-plugin/plugin.json": JSON.stringify({
      description: "Root plugin.",
      name: "root-native",
      version: "1.2.3",
    }),
    "README.md": "# Root native plugin\n",
    "commands/hello.md": "---\ndescription: Say hello.\n---\n\nSay hello.\n",
    "skills/helper/SKILL.md": "---\nname: helper\ndescription: Helper skill.\n---\n\nBody.\n",
  });

  const report = await adoptSkillset(root, { targets: ["claude"], write: true });

  expect(report.ok).toBe(true);
  expect(report.candidates).toContainEqual({ kind: "plugin", path: "." });
  expect(report.imports.find((result) => result.candidate.kind === "plugin")?.ok).toBe(true);

  const workspaceConfig = await readFile(join(root, "skillset.yaml"), "utf8");
  expect(workspaceConfig).toContain("compile:");
  expect(workspaceConfig).toContain("unsupportedDestination: warn");
  const pluginConfig = await readFile(join(root, ".skillset/plugins/root-native/skillset.yaml"), "utf8");
  expect(pluginConfig).not.toContain("compile:");
  expect(pluginConfig).toContain("name: root-native");
  expect(pluginConfig).toContain("path: .");
  expect(await exists(join(root, ".skillset/plugins/root-native/.claude-plugin/plugin.json"))).toBe(true);
  expect(await exists(join(root, ".skillset/plugins/root-native/commands/hello.md"))).toBe(true);
  expect(await exists(join(root, ".skillset/plugins/root-native/skills/helper/SKILL.md"))).toBe(true);
});

test("adopt preserves an authored destination policy when the integrated build blocks", async () => {
  const config = "compile:\n  targets: [claude]\n";
  const root = await fixture({
    "skillset.yaml": config,
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "authored-policy",
      version: "1.0.0",
    }),
    "commands/hello.md": "---\ndescription: Say hello.\n---\n\nSay hello.\n",
    ".mcp.json": JSON.stringify({ mcpServers: { demo: { type: "streamable-http", url: "https://example.com/mcp", oauth: { clientId: "demo" } } } }),
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain("unsupported destination policy blocked");
  expect(await readFile(join(root, "skillset.yaml"), "utf8")).toBe(config);
});

test("blocked reusable adoption does not persist nested audit artifacts", async () => {
  const root = await fixture({
    ".claude-plugin/plugin.json": JSON.stringify({ name: "claude-name", version: "1.0.0" }),
    ".codex-plugin/plugin.json": JSON.stringify({ name: "codex-name", version: "1.0.0" }),
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  expect(report.write).toBe(false);
  expect(report.writtenPaths).toEqual([]);
});

test("adoption preserves malformed Claude frontmatter without parsing it as source", async () => {
  const content = "---\ninvalid: [\n---\n\nHandwritten guidance.\n";
  const root = await fixture({ "CLAUDE.md": content });
  const report = await adoptSkillset(root, { write: true });
  expect(report.ok).toBe(true);
  expect(report.imports).toHaveLength(0);
  expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(content);
  expect(await exists(join(root, ".skillset/rules/claude.md"))).toBe(false);
});

test("SET-522: root Cursor policy cannot change another shared consumer default", async () => {
  const root = await fixture({
    ".cursor-plugin/plugin.json": JSON.stringify({
      description: "Root Cursor plugin.",
      name: "cursor-native",
      version: "1.2.3",
    }),
    "README.md": "# Root Cursor plugin\n",
    "skills/helper/SKILL.md":
      "---\nname: helper\ndescription: Helper skill.\ndisable-model-invocation: true\n---\n\nBody.\n",
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain("conflicts at disable-model-invocation");
  expect(report.candidates).toContainEqual({ kind: "plugin", path: "." });
  expect(report.imports.find((result) => result.candidate.kind === "plugin")?.ok).toBe(true);

  const workspaceConfig = await readFile(join(root, "skillset.yaml"), "utf8");
  expect(workspaceConfig).toContain("- cursor");
  const pluginConfig = await readFile(join(root, ".skillset/plugins/cursor-native/skillset.yaml"), "utf8");
  expect(pluginConfig).toContain("name: cursor-native");
  expect(pluginConfig).toContain("path: .");
  expect(
    await exists(
      join(root, ".skillset/plugins/cursor-native/.cursor-plugin/plugin.json")
    )
  ).toBe(true);
  expect(
    await exists(
      join(root, ".skillset/plugins/cursor-native/skills/helper/SKILL.md")
    )
  ).toBe(true);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "skill-invocation-policy",
      sourceUnit: "plugin.cursor-native.skill:helper",
      status: "target_native",
      target: "cursor",
    })
  );
  expect(
    report.imports
      .find((result) => result.candidate.kind === "plugin")
      ?.warnings.join("\n")
  ).toContain("under cursor.frontmatter");

  const source = parseMarkdown(
    await readFile(
      join(root, ".skillset/plugins/cursor-native/skills/helper/SKILL.md"),
      "utf8"
    ),
    "Cursor plugin skill source"
  ).frontmatter;
  expect(source).not.toHaveProperty("disable-model-invocation");
  expect(source).toMatchObject({
    cursor: {
      frontmatter: { "disable-model-invocation": true },
    },
  });

  expect(await readFile(join(root, "skills/helper/SKILL.md"), "utf8")).toBe(
    "---\nname: helper\ndescription: Helper skill.\ndisable-model-invocation: true\n---\n\nBody.\n"
  );
  expect(await Bun.file(join(root, "plugins/cursor-native/skills/helper/SKILL.md")).exists()).toBe(false);
});

test("SET-522: mixed Claude and Cursor plugin invocation policy cannot be shared with an unproven Codex consumer", async () => {
  const manifest = JSON.stringify({ name: "mixed-native", version: "1.0.0" });
  const root = await fixture({
    ".claude-plugin/plugin.json": manifest,
    ".cursor-plugin/plugin.json": manifest,
    "skills/helper/SKILL.md":
      "---\nname: helper\ndescription: Shared native skill.\ndisable-model-invocation: true\n---\n\nBody.\n",
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain("conflicts at disable-model-invocation");
  const source = parseMarkdown(
    await readFile(
      join(root, ".skillset/plugins/mixed-native/skills/helper/SKILL.md"),
      "utf8"
    ),
    "mixed provider plugin skill source"
  ).frontmatter;
  expect(source).not.toHaveProperty("disable-model-invocation");
  expect(source).toMatchObject({
    claude: { frontmatter: { "disable-model-invocation": true } },
    cursor: { frontmatter: { "disable-model-invocation": true } },
  });
  expect(source).not.toHaveProperty("codex.frontmatter.disable-model-invocation");

  const invocationResults = report.renderResults.filter(
    (result) =>
      result.featureId === "skill-invocation-policy" &&
      result.sourceUnit === "plugin.mixed-native.skill:helper"
  );
  expect(invocationResults.map((result) => result.target)).toEqual([
    "claude",
    "cursor",
  ]);
  for (const result of invocationResults) {
    expect(result.diagnostics?.[0]?.message).toContain(
      `${result.target}.frontmatter`
    );
  }
  expect(invocationResults).not.toContainEqual(
    expect.objectContaining({ target: "codex" })
  );

  // Source scoping is insufficient: all consumers read the same physical file.
  // A missing Codex policy projection cannot establish safe native inheritance.
  expect(await Bun.file(join(root, "plugins/mixed-native/skills/helper/SKILL.md")).exists()).toBe(false);
});

test("SET-522: Cursor explicit-only skill adoption stays scoped to Cursor", async () => {
  const root = await fixture({
    ".cursor/skills/explicit-only/SKILL.md":
      "---\nname: explicit-only\ndescription: Explicit-only Cursor skill.\ndisable-model-invocation: true\n---\n\nBody.\n",
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });

  expect(report.ok).toBe(true);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "skill-invocation-policy",
      sourceUnit: "skill:explicit-only",
      status: "target_native",
      target: "cursor",
    })
  );

  const source = parseMarkdown(
    await readFile(
      join(root, ".skillset/skills/explicit-only/SKILL.md"),
      "utf8"
    ),
    "explicit-only source"
  ).frontmatter;
  expect(source).not.toHaveProperty("disable-model-invocation");
  expect(source).toMatchObject({
    cursor: {
      frontmatter: { "disable-model-invocation": true },
    },
  });

  await rm(join(root, ".cursor/skills/explicit-only"), { recursive: true });
  await buildSkillset(root);
  const cursor = parseMarkdown(
    await readFile(join(root, ".cursor/skills/explicit-only/SKILL.md"), "utf8"),
    "Cursor explicit-only output"
  ).frontmatter;
  const claude = parseMarkdown(
    await readFile(join(root, ".claude/skills/explicit-only/SKILL.md"), "utf8"),
    "Claude explicit-only output"
  ).frontmatter;
  const codex = parseMarkdown(
    await readFile(join(root, ".agents/skills/explicit-only/SKILL.md"), "utf8"),
    "Codex explicit-only output"
  ).frontmatter;

  expect(cursor["disable-model-invocation"]).toBe(true);
  expect(claude["disable-model-invocation"]).toBeUndefined();
  expect(codex["disable-model-invocation"]).toBeUndefined();
  expect(
    await Bun.file(
      join(root, ".agents/skills/explicit-only/agents/openai.yaml")
    ).exists()
  ).toBe(false);
});

test("SET-522: Claude explicit-only skill adoption stays scoped to Claude", async () => {
  const root = await fixture({
    ".claude/skills/native/SKILL.md":
      "---\nname: native\ndescription: Native skill.\nallowed-tools:\n  - Read\ndisable-model-invocation: true\n---\n\nBody.\n",
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });
  const importOutcome = expect.objectContaining({
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: "import-preserved-target-native-frontmatter",
        path: ".skillset/skills/native/SKILL.md",
      }),
    ]),
    featureId: "tools-policy",
    sourceUnit: "skill:native",
    status: "target_native",
    target: "claude",
  });

  expect(report.ok).toBe(true);
  expect(report.imports[0]?.renderResults).toContainEqual(importOutcome);
  expect(report.renderResults).toContainEqual(importOutcome);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "skill-invocation-policy",
      sourceUnit: "skill:native",
      status: "target_native",
      target: "claude",
    })
  );
  expect(report.renderResults).not.toContainEqual(
    expect.objectContaining({
      featureId: "skill-invocation-policy",
      sourceUnit: "skill:native",
      target: "codex",
    })
  );
  expect(report.renderResults).not.toContainEqual(
    expect.objectContaining({
      featureId: "skill-invocation-policy",
      sourceUnit: "skill:native",
      target: "cursor",
    })
  );

  const source = parseMarkdown(
    await readFile(join(root, ".skillset/skills/native/SKILL.md"), "utf8"),
    "Claude explicit-only source"
  ).frontmatter;
  expect(source).not.toHaveProperty("disable-model-invocation");
  expect(source).toMatchObject({
    claude: { frontmatter: { "disable-model-invocation": true } },
  });

  await rm(join(root, ".claude/skills/native"), { recursive: true });
  await buildSkillset(root);
  const outputFrontmatter = async (path: string) =>
    parseMarkdown(await readFile(join(root, path), "utf8"), path).frontmatter;
  expect(
    (await outputFrontmatter(".claude/skills/native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBe(true);
  expect(
    (await outputFrontmatter(".agents/skills/native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBeUndefined();
  expect(
    (await outputFrontmatter(".cursor/skills/native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBeUndefined();
  expect(
    await Bun.file(
      join(root, ".agents/skills/native/agents/openai.yaml")
    ).exists()
  ).toBe(false);

});

test("SET-522: matching Claude and Cursor standalone skills merge provider policy", async () => {
  const skill =
    "---\nname: shared-native\ndescription: Shared native skill.\ndisable-model-invocation: true\n---\n\nBody.\n";
  const root = await fixture({
    ".claude/skills/shared-native/SKILL.md": skill,
    ".cursor/skills/shared-native/SKILL.md": skill,
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });

  expect(report.ok).toBe(true);
  expect(
    report.imports.filter((result) => result.candidate.kind === "skills")
  ).toHaveLength(2);
  const source = parseMarkdown(
    await readFile(
      join(root, ".skillset/skills/shared-native/SKILL.md"),
      "utf8"
    ),
    "merged provider skill source"
  ).frontmatter;
  expect(source).not.toHaveProperty("disable-model-invocation");
  expect(source).toMatchObject({
    claude: { frontmatter: { "disable-model-invocation": true } },
    cursor: { frontmatter: { "disable-model-invocation": true } },
  });

  await rm(join(root, ".claude/skills/shared-native"), { recursive: true });
  await rm(join(root, ".cursor/skills/shared-native"), { recursive: true });
  await buildSkillset(root);
  const outputFrontmatter = async (path: string) =>
    parseMarkdown(await readFile(join(root, path), "utf8"), path).frontmatter;
  expect(
    (await outputFrontmatter(".claude/skills/shared-native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBe(true);
  expect(
    (await outputFrontmatter(".cursor/skills/shared-native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBe(true);
  expect(
    (await outputFrontmatter(".agents/skills/shared-native/SKILL.md"))[
      "disable-model-invocation"
    ]
  ).toBeUndefined();
});

test("SET-522: provider skill adoption refuses a conflicting portable body", async () => {
  const frontmatter =
    "---\nname: shared-native\ndescription: Shared native skill.\ndisable-model-invocation: true\n---\n\n";
  const root = await fixture({
    ".claude/skills/shared-native/SKILL.md": `${frontmatter}Claude body.\n`,
    ".cursor/skills/shared-native/SKILL.md": `${frontmatter}Cursor body.\n`,
  });

  const report = await adoptSkillset(root, {
    targets: ["claude", "codex", "cursor"],
    write: true,
  });

  expect(report.ok).toBe(false);
  expect(report.imports).toEqual([]);
  expect(report.skillCoalescing?.[0]?.status).toBe("conflict");
  expect(report.writtenPaths).toEqual([]);
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(root, ".claude/skills/shared-native/SKILL.md"), "utf8")).toBe(`${frontmatter}Claude body.\n`);
  expect(await readFile(join(root, ".cursor/skills/shared-native/SKILL.md"), "utf8")).toBe(`${frontmatter}Cursor body.\n`);
});

test("adopt carries native hook lift diagnostics into its domain report", async () => {
  const hooks = {
    hooks: {
      SessionStart: [
        {
          hooks: [{ command: "echo session", type: "command" }],
        },
      ],
    },
  };
  const root = await fixture({
    "skillset.yaml": "compile:\n  targets: [claude]\n  unsupportedDestination: warn\n",
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "native-hooks",
      version: "1.0.0",
    }),
    "hooks/hooks.json": JSON.stringify(hooks, null, 2),
  });

  const report = await adoptSkillset(root, { targets: ["claude"], write: true });
  const importOutcome = expect.objectContaining({
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: "import-native-hook-runtime-unverified",
        message: expect.stringContaining("supported event/handler structure for claude"),
        path: ".skillset/plugins/native-hooks/_claude/hooks/hooks.json#/hooks/SessionStart/0",
      }),
    ]),
    featureId: "plugin-hooks",
    sourceUnit: "plugin.native-hooks.feature:hooks",
    status: "target_native",
    target: "claude",
  });

  expect(report.ok).toBe(true);
  expect(report.imports.find((result) => result.candidate.kind === "plugin")?.renderResults).toContainEqual(importOutcome);
  expect(report.renderResults).toContainEqual(importOutcome);

});

test("adopt preserves survey skip outcomes when imported source cannot load", async () => {
  const root = await fixture({
    ".claude/commands/x.md": "---\ndescription: Project command.\n---\n\nDo x.\n",
    ".claude/skills/bad/SKILL.md":
      "---\nname: bad\ndescription: Uses a missing partial.\n---\n\n{{> missing}}\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  // Failed imports retain their destination for safe recovery, so graph loading
  // reports the same broken source alongside the import failure.
  expect(report.buildError).toContain("named partial missing");
  expect(report.imports[0]?.detail).toContain("named partial missing");
  expect(await readFile(join(root, ".skillset/skills/bad/SKILL.md"), "utf-8")).toContain("{{> missing}}");
  expect(report.surveySkips.map((skip) => skip.path)).toEqual([".claude/commands"]);
  expect(report.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "target-native-islands",
      sourceUnit: "claude.commands:commands",
      status: "intentionally_skipped",
      target: "claude",
    })
  );

  const markdown = renderAdoptReportMarkdown(report, { rootPath: root });
  expect(markdown).toContain("### Render results");
  expect(markdown).toContain("claude intentionally_skipped:");
});

test("adopt preserves existing rules while routing Claude guidance to review", async () => {
  const root = await fixture({
    ...Object.fromEntries(Object.entries(MARKETPLACE_FIXTURE).filter(([path]) => path !== "AGENTS.md")),
    "CLAUDE.md": AGENTS_CONTENT,
    ".skillset/rules/claude.md": "pre-existing\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(true);
  expect(report.imports.some((result) => result.candidate.path === "CLAUDE.md")).toBe(false);
  expect(await readFile(join(root, ".skillset/rules/claude.md"), "utf8")).toBe(
    "pre-existing\n"
  );
  // Preserved guidance does not block the other imports.
  expect(report.imports.find((result) => result.candidate.kind === "plugin")?.ok).toBe(true);
  expect(report.cutover).toEqual([".claude-plugin/marketplace.json", "plugins/demo/.claude-plugin/plugin.json", "plugins/demo/skills/demo-skill/SKILL.md"]);
  expect(renderAdoptReportMarkdown(report, { rootPath: root })).toContain("guided-root-guidance");
});

test("adopt refuses divergent identities within one root before any source write", async () => {
  const root = await fixture({
    ".agents/skills/first/SKILL.md": "---\nname: duplicate\ndescription: First.\n---\n\nFirst.\n",
    ".agents/skills/second/SKILL.md": "---\nname: duplicate\ndescription: Second.\n---\n\nSecond.\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  expect(report.imports).toEqual([]);
  expect(report.skillCoalescing?.[0]?.status).toBe("conflict");
  expect(report.writtenPaths).toEqual([]);
  await expect(lstat(join(root, ".skillset"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("adopt fails on lint errors and the CLI exits nonzero", async () => {
  const files = {
    ".claude/skills/bad/SKILL.md":
      "---\nname: bad\ndescription: Uses Claude dynamic context.\n---\n\nUse ${CLAUDE_SKILL_DIR} here.\n",
  };

  const report = await adoptSkillset(await fixture(files), { write: true });
  expect(report.ok).toBe(false);
  expect(
    report.lintIssues.some(
      (issue) => issue.severity === "error" && issue.code === "codex-claude-dynamic-context"
    )
  ).toBe(true);
  const markdown = renderAdoptReportMarkdown(report, { rootPath: "ignored" });
  expect(markdown).toContain("- result: fail");
  expect(markdown).toContain("codex-claude-dynamic-context");

  const cliRoot = await fixture(files);
  const result = await runSkillsetCli("init", "--root", cliRoot, "--adopt", "all", "--yes");
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("FAIL lint");
  expect(result.stdout).toContain("adopt found problems");
});

test("adopt preserves ambiguous references without declaring a dialect", async () => {
  const skillBody =
    "Skills live in .claude/skills/x today.\n\nPass $ARGUMENTS along, then ask @alice about ${CLAUDE_SKILL_DIR}.\n";
  const root = await fixture({
    ".claude/skills/x/SKILL.md": `---\nname: x\ndescription: Transform preview fixture.\n---\n\n${skillBody}`,
  });

  const report = await adoptSkillset(root, { write: true });

  const preview = report.transformPreviews.find(
    (entry) => entry.path === ".skillset/skills/x/SKILL.md"
  );
  expect(preview).toBeDefined();
  expect(
    preview?.matches.map((match) => [match.intent, match.text, match.lowering, match.codexForm])
  ).toEqual([
    ["path.skills-dir", ".claude/skills", "none", undefined],
    ["dynamic.arguments", "$ARGUMENTS", "none", undefined],
    ["invoke.subagent", "@alice", "none", undefined],
    ["dynamic.env-substitution", "${CLAUDE_SKILL_DIR}", "none", undefined],
  ]);

  // Recognized argument and reference spellings remain authored text.
  expect(preview?.dialectDeclared).toBe(false);
  expect(preview?.matches.every((match) => (match.reason?.length ?? 0) > 0)).toBe(true);
  const imported = await readFile(join(root, ".skillset/skills/x/SKILL.md"), "utf8");
  expect(imported).not.toContain("dialect: claude");
  expect(imported).toContain("Skills live in .claude/skills/x today.");
  expect(imported).toContain("Pass $ARGUMENTS along, then ask @alice about ${CLAUDE_SKILL_DIR}.");

  const markdown = renderAdoptReportMarkdown(report, { rootPath: root });
  expect(markdown).toContain("## Transforms (preview)");
  expect(markdown).not.toContain("`dialect: claude` declared.");
  expect(markdown).toContain("`.claude/skills` (path.skills-dir)");
  expect(markdown).toContain("Preserved for review (no automatic translation):");
  expect(markdown).toContain("`@alice` (invoke.subagent): A mention or quoted tool invocation does not establish portable agent identity or invocation semantics.");
  expect(markdown).toContain("`${CLAUDE_SKILL_DIR}` (dynamic.env-substitution): Codex skills have no templating:");
  expect(markdown).toContain("`$ARGUMENTS` (dynamic.arguments)");

  // No recognized constructs -> the section is omitted entirely.
  const quietReport = await adoptSkillset(await fixture(MARKETPLACE_FIXTURE), { write: true });
  expect(quietReport.transformPreviews).toEqual([]);
  expect(renderAdoptReportMarkdown(quietReport, { rootPath: "ignored" })).not.toContain(
    "## Transforms (preview)"
  );
});

test("adopt leaves files with only no-lowering matches undeclared", async () => {
  const skillSource =
    "---\nname: env-only\ndescription: Only dynamic context.\n---\n\nPass ${CLAUDE_SKILL_DIR} along.\n";
  const root = await fixture({
    ".claude/skills/env-only/SKILL.md": skillSource,
  });

  const report = await adoptSkillset(root, { write: true });

  const preview = report.transformPreviews.find(
    (entry) => entry.path === ".skillset/skills/env-only/SKILL.md"
  );
  expect(preview?.dialectDeclared).toBe(false);
  expect(preview?.matches.every((match) => match.lowering === "none")).toBe(true);
  // Nothing would translate, so no dialect is declared; source-origin metadata
  // is still recorded and the body stays untouched.
  const imported = await readFile(join(root, ".skillset/skills/env-only/SKILL.md"), "utf8");
  expect(imported).not.toContain("dialect: claude");
  expect(imported).toContain("path: .claude/skills/env-only/SKILL.md");
  expect(imported).toContain("Pass ${CLAUDE_SKILL_DIR} along.");
  expect(renderAdoptReportMarkdown(report, { rootPath: root })).not.toContain(
    "`dialect: claude` declared."
  );
});

test("adopt preserves Claude argument tokens for an explicit migration decision", async () => {
  const root = await fixture({
    "skillset.yaml": "compile:\n  targets: [claude]\n  unsupportedDestination: warn\n",
    ".claude/skills/args/SKILL.md":
      "---\nname: args\ndescription: Uses $ARGUMENTS literally in metadata.\n---\n\nRun $ARGUMENTS, $ARGUMENTS[0], $ARGUMENTS[1], and $ARGUMENTS.limit.\nKeep {{$ARGUMENTS}} literal.\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(true);
  expect(report.transformPreviews[0]?.matches.map((match) => match.text)).toEqual(["$ARGUMENTS", "$ARGUMENTS[0]", "$ARGUMENTS[1]", "$ARGUMENTS.limit"]);
  expect(report.migrationFlags).toHaveLength(4);
  const imported = await readFile(join(root, ".skillset/skills/args/SKILL.md"), "utf8");
  expect(imported).toContain("description: Uses $ARGUMENTS literally in metadata.");
  expect(imported).toContain("Run $ARGUMENTS, $ARGUMENTS[0], $ARGUMENTS[1], and $ARGUMENTS.limit.");
  expect(imported).toContain("Keep {{$ARGUMENTS}} literal.");
  expect(imported).not.toContain("{{{{$ARGUMENTS}}}}");
});

test("adopt leaves unsupported Claude argument bracket forms raw", async () => {
  const root = await fixture({
    ".claude/skills/args/SKILL.md":
      "---\nname: args\ndescription: Uses unsupported command arguments.\n---\n\nRun $ARGUMENTS[foo].\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(false);
  expect(
    report.lintIssues.some(
      (issue) => issue.severity === "error" && issue.code === "codex-claude-dynamic-context"
    )
  ).toBe(true);
  const imported = await readFile(join(root, ".skillset/skills/args/SKILL.md"), "utf8");
  expect(imported).toContain("Run $ARGUMENTS[foo].");
  expect(imported).not.toContain("{{$ARGUMENTS[foo]}}");
});

test("adopt leaves Claude guidance unchanged without declaring a source dialect", async () => {
  const instructions = "# Conventions\n\nKeep CLAUDE.md current.\n";
  const root = await fixture({ "CLAUDE.md": instructions });
  const report = await adoptSkillset(root, { write: true });
  expect(report.transformPreviews).toEqual([]);
  expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(instructions);
  expect(await exists(join(root, ".skillset/rules/claude.md"))).toBe(false);
  expect(report.buildError).toBeUndefined();
});

test("adopt CLI without --yes prints the survey and writes nothing", async () => {
  const root = await fixture(MARKETPLACE_FIXTURE);
  const before = await walkFiles(root);

  const result = await runSkillsetCli("init", "--root", root, "--adopt", "all");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("import candidate rules AGENTS.md");
  expect(result.stdout).toContain("import candidate plugin plugins/demo");
  expect(result.stdout).toContain("skipped commands .claude/commands");
  expect(result.stdout).toContain("rerun init with --adopt and --yes");
  expect(await walkFiles(root)).toEqual(before);
});

test("adopt CLI rejects isolation and build-shape flags", async () => {
  const root = await fixture(MARKETPLACE_FIXTURE);
  const isolated = await runSkillsetCli("init", "--root", root, "--adopt", "all", "--isolated");
  expect(isolated.exitCode).toBe(2);
  expect(isolated.stderr).toContain("--isolated is only supported with build, check --only outputs, or diff");

  const scoped = await runSkillsetCli("init", "--root", root, "--adopt", "all", "--scope", "plugins");
  expect(scoped.exitCode).toBe(2);
  expect(scoped.stderr).toContain("not supported with adopt");

  const updated = await runSkillsetCli("init", "--root", root, "--adopt", "all", "--updated");
  expect(updated.exitCode).toBe(2);
  expect(updated.stderr).toContain("not supported with adopt");

  const include = await runSkillsetCli("init", "--root", root, "--adopt", "all", "--include", "ci");
  expect(include.exitCode).toBe(0);
  expect(include.stdout).toContain(".github/workflows/skillset-ci.yml");
});

test("SET-731: adoption keeps an existing marketplace's name, owner and description", async () => {
  const root = await fixture({
    "skillset.yaml": "compile:\n  targets: [claude]\n",
    ".claude-plugin/marketplace.json": JSON.stringify({
      name: "acme",
      owner: { name: "Acme" },
      description: "Acme tools",
      plugins: [
        { name: "helper", source: "./plugins/helper" },
        { name: "remote", source: { source: "github", repo: "acme/remote" } },
      ],
    }),
    "plugins/helper/.claude-plugin/plugin.json": JSON.stringify({ name: "helper", version: "1.2.0" }),
    "plugins/helper/skills/tidy/SKILL.md":
      "---\nname: tidy\ndescription: Tidy up imports.\n---\n\nSort imports.\n",
  });

  const report = await adoptSkillset(root, { write: true });

  expect(report.ok).toBe(true);
  expect(report.marketplace).toMatchObject({
    catalog: "acme",
    path: ".claude-plugin/marketplace.json",
    skippedPlugins: ["remote"],
    warnings: ["marketplace acme entries not imported as Skillset plugins: remote"],
  });
  expect(report.cutover).toContain(".claude-plugin/marketplace.json");
  expect(report.setupFiles).toContainEqual({ path: "skillset.yaml", status: "update" });
  expect(report.writtenPaths).toContain("skillset.yaml");
  const config = await readFile(join(root, "skillset.yaml"), "utf8");
  expect(config).toContain("compile:\n  targets: [claude]\n");
  expect(config).toContain("  author:\n    name: Acme\n");
  expect(config).toContain(
    "marketplaces:\n  acme:\n    description: Acme tools\n    targets:\n      - claude\n    plugins:\n      - plugin: helper\n"
  );
  // Cut over, then let a live build own the catalog.
  await rm(join(root, ".claude-plugin"), { recursive: true });
  await rm(join(root, "plugins"), { recursive: true });
  await buildSkillset(root);
  const rendered = JSON.parse(
    await readFile(join(root, ".claude-plugin/marketplace.json"), "utf8")
  ) as { readonly description?: string; readonly name: string; readonly owner: { readonly name: string } };
  expect(rendered).toMatchObject({ description: "Acme tools", name: "acme", owner: { name: "Acme" } });
  const markdown = renderAdoptReportMarkdown(report, { rootPath: root });
  expect(markdown).toContain(
    "- declared `.claude-plugin/marketplace.json` as marketplace `acme`; field assignments are recorded under Import normalizations"
  );
  expect(markdown).toContain("- warning: marketplace acme entries not imported as Skillset plugins: remote");
});

async function fixture(files: Record<string, string>): Promise<string> {
  const disposableRoot = await createTestGitFixtureRoot("skillset-adopt-");
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    await Bun.write(join(root, path), content);
  }
  return root;
}

async function gitFixture(files: Record<string, string>): Promise<string> {
  const root = await fixture(files);
  await initializeTestGitRepository(root, {
    disposableRoot: dirname(root),
  });
  return root;
}

async function walkFiles(root: string): Promise<ReadonlySet<string>> {
  const files = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.add(relative(root, path).replaceAll("\\", "/"));
    }
  };
  await walk(root);
  return files;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function runSkillsetCli(...args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
  const proc = Bun.spawn({
    cmd: [...skillsetCliArgv(), ...args],
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}

async function runSkillsetCliIn(cwd: string, ...args: readonly string[]): ReturnType<typeof runSkillsetCli> {
  const proc = Bun.spawn({
    cmd: [...skillsetCliArgv(), ...args],
    cwd,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}

function cachePath(root: string, logicalPath: string): string {
  return resolveOperationalPath(createOperationalPathContext(root), logicalPath);
}
