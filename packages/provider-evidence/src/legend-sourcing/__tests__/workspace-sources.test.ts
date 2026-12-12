import { expect, test } from "bun:test";

import { extractCursorFacts } from "../cursor";
import { diffSnapshots } from "../snapshot";
import { extractT3CodeFacts } from "../t3code";
import { expectSourcedFacts, fixture } from "./source-fixtures";

const plugin = JSON.parse(await fixture("cursor-plugin-2a804442.json"));
const marketplace = JSON.parse(
  await fixture("cursor-marketplace-2a804442.json")
);
const cursorHelp = await fixture("cursor-2026.12.04-commands.txt");
const marketplaceHelp = await fixture(
  "cursor-marketplace-2026.12.04-commands.txt"
);

test("Cursor separates plugin and marketplace fields, constraints, and signed-out commands", () => {
  const facts = extractCursorFacts({
    help: cursorHelp,
    marketplace,
    marketplaceHelp,
    plugin,
  });
  expectSourcedFacts("cursor", facts);
  const fact = (key: string) => facts.find((entry) => entry.key === key);
  expect(fact("plugin.name")).toMatchObject({
    source: "plugin-schema",
    value: { required: true },
  });
  expect(fact("plugin.hooks")).toMatchObject({ value: { required: false } });
  expect(fact("marketplace.plugins")).toMatchObject({
    source: "marketplace-schema",
    value: { required: true },
  });
  expect(fact("marketplace.$defs.pluginEntry")?.value).toMatchObject({
    required: ["name", "source"],
  });
  expect(fact("commands")?.value).toContain("plugin");
  expect(fact("marketplace.commands")?.value).toEqual([
    "add",
    "list",
    "remove",
    "update",
  ]);
  expect(
    facts.some(
      (item) => item.subject === "hooks" || item.subject === "worktrees"
    )
  ).toBe(false);
  const snapshot = (schema: typeof plugin) => ({
    facts: extractCursorFacts({
      help: cursorHelp,
      marketplace,
      marketplaceHelp,
      plugin: schema,
    }),
    provider: "cursor",
    release: { version: "fixture" },
  });
  const next = structuredClone(plugin);
  next.properties.name.pattern = "^different$";
  expect(
    diffSnapshots(snapshot(plugin), snapshot(next)).changed.map((c) => c.key)
  ).toEqual(["plugin.name"]);
});

test("Cursor rejects swapped inputs, absent definitions, dangling references and malformed help", () => {
  const read = (schema: typeof plugin, help = cursorHelp) =>
    extractCursorFacts({ help, marketplace, marketplaceHelp, plugin: schema });
  expect(() => read(marketplace)).toThrow();
  const broken = structuredClone(plugin);
  delete broken.$defs.semver;
  expect(() => read(broken)).toThrow("semver");
  const missing = structuredClone(plugin);
  missing.properties.skills.$ref = "#/$defs/notThere";
  expect(() => read(missing)).toThrow("notThere");
  expect(() => read({ ...plugin, additionalProperties: true })).toThrow();
  expect(() =>
    read({
      ...plugin,
      properties: { ...plugin.properties, name: { type: "invalid" } },
    })
  ).toThrow();
  expect(() =>
    read({
      ...plugin,
      properties: { ...plugin.properties, name: { $ref: 1, type: "string" } },
    })
  ).toThrow();
  expect(() => read(plugin, "unrelated text\n  plugin")).toThrow();
  expect(() =>
    read(plugin, cursorHelp.replace("  plugin", "  plugin\n  plugin"))
  ).toThrow();
});

const project = JSON.parse(await fixture("t3-project-schema-aaabec6c.json"));
const scripts = await fixture("t3-project-scripts-4a68c841.ts.txt");
const help = await fixture("t3-0.1.15-commands.txt");
test("T3 Code reads the project schema and actual environment assignments, ignoring comments and lookalikes", () => {
  const facts = extractT3CodeFacts({ help, project, scripts });
  expectSourcedFacts("t3code", facts);
  const fact = (key: string) => facts.find((entry) => entry.key === key);
  expect(fact("defaultThreadEnvMode")?.value).toEqual(["local", "worktree"]);
  expect(fact("ignoreRepositories")?.value).toEqual({
    items: { type: "string" },
    type: "array",
  });
  expect(fact("worktreeSubmodules")?.value).toEqual([
    "none",
    "recursive",
    "top-level",
  ]);
  expect(fact("worktreeLayout")?.value).toEqual([
    {
      name: "create",
      optional: false,
      schema: { maxLength: 4096, minLength: 1, type: "string" },
    },
    {
      name: "remove",
      optional: true,
      schema: { maxLength: 4096, minLength: 1, type: "string" },
    },
  ]);
  expect(fact("iconPath")?.value).toEqual({
    maxLength: 512,
    minLength: 1,
    type: "string",
  });
  expect(fact("worktreeSparsePatternsPath")?.value).toEqual({
    maxLength: 512,
    minLength: 1,
    type: "string",
  });
  expect(fact("scripts")?.value).toContainEqual({
    name: "runOnWorktreeCreate",
    optional: true,
    schema: { type: "boolean" },
  });
  expect(fact("scripts")?.value).toContainEqual({
    name: "previewUrl",
    optional: true,
    schema: { minLength: 1, type: "string" },
  });
  expect(fact("scripts")?.value).toContainEqual({
    name: "autoOpenPreview",
    optional: true,
    schema: { type: "boolean" },
  });
  expect(fact("scripts.icon")?.value).toContain("lint");
  expect(fact("scripts.maxItems")?.value).toBe(50);
  expect(fact("commands")?.value).toContain("policy");
  expect(fact("T3CODE_PROJECT_ROOT")).toMatchObject({
    source: "project-scripts-source",
    subject: "env",
    value: "input.project.cwd",
  });
  expect(fact("T3CODE_WORKTREE_PATH")?.value).toBe("input.worktreePath");
  const decoys = `// env.T3CODE_OTHER = "no";\nconst label = "T3CODE_EXAMPLE";\n${scripts}`;
  expect(extractT3CodeFacts({ help, project, scripts: decoys })).toEqual(facts);
});

const projectChanges = (next: typeof project) => {
  const snapshot = (schema: typeof project) => ({
    facts: extractT3CodeFacts({ help, project: schema, scripts }),
    provider: "t3code",
    release: { version: "fixture" },
  });
  return diffSnapshots(snapshot(project), snapshot(next)).changed.map(
    (c) => c.key
  );
};

test("T3 Code tracks changes to ignored repository items", () => {
  const next = structuredClone(project);
  next.properties.ignoreRepositories.items.type = "number";
  expect(projectChanges(next)).toEqual(["ignoreRepositories"]);
});

test("T3 Code includes script field constraints in release diffs", () => {
  const next = structuredClone(project);
  next.properties.scripts.items.properties.previewUrl.minLength = 10;
  expect(projectChanges(next)).toEqual(["scripts"]);
});

test("T3 Code includes worktree layout and path constraints in release diffs", () => {
  const next = structuredClone(project);
  next.properties.iconPath.maxLength = 1024;
  next.properties.worktreeLayout.properties.create.minLength = 2;
  next.properties.worktreeSparsePatternsPath.minLength = 2;
  expect(projectChanges(next)).toEqual([
    "iconPath",
    "worktreeLayout",
    "worktreeSparsePatternsPath",
  ]);
});

test("T3 Code refuses unaccounted environment writes and alternative returns", () => {
  for (const extra of [
    "env.T3CODE_EXTRA = input.foo;",
    "if (input.foo) { env.T3CODE_EXTRA = input.foo; }",
    "if (input.machine) { return { T3CODE_UNEXPECTED: input.foo }; }",
    "delete env.T3CODE_PROJECT_ROOT;",
  ]) {
    expect(() =>
      extractT3CodeFacts({
        help,
        project,
        scripts: scripts.replace("return env;", `${extra}\n  return env;`),
      })
    ).toThrow();
  }
  expect(() =>
    extractT3CodeFacts({
      help,
      project,
      scripts: scripts.replace(
        "...env, ...input.extraEnv",
        "...input.extraEnv"
      ),
    })
  ).toThrow();
});

test("T3 Code rejects missing fields, unexpected declaration shapes and an empty CLI list", () => {
  for (const change of [
    (p: typeof project) => delete p.properties.worktreeLayout.properties.create,
    (p: typeof project) => delete p.properties.scripts.items.properties.async,
    (p: typeof project) =>
      (p.properties.scripts.items.properties.autoOpenPreview.type = "number"),
    (p: typeof project) =>
      (p.properties.scripts.items.properties.previewUrl.type = "boolean"),
    (p: typeof project) =>
      (p.properties.scripts.items.additionalProperties = true),
    (p: typeof project) =>
      (p.properties.worktreeLayout.additionalProperties = true),
    (p: typeof project) => (p.additionalProperties = true),
    (p: typeof project) =>
      (p.properties.scripts.items.properties.async.type = "string"),
    (p: typeof project) =>
      (p.properties.worktreeLayout.properties.create.type = "boolean"),
    (p: typeof project) =>
      (p.properties.scripts.items.properties.icon.enum = []),
    (p: typeof project) => (p.properties.worktreeSubmodules.enum = [false]),
  ]) {
    const broken = structuredClone(project);
    change(broken);
    expect(() =>
      extractT3CodeFacts({ help, project: broken, scripts })
    ).toThrow();
  }
  expect(() =>
    extractT3CodeFacts({
      help,
      project,
      scripts: scripts.replace(
        "env.T3CODE_WORKTREE_PATH",
        "other.T3CODE_WORKTREE_PATH"
      ),
    })
  ).toThrow();
  expect(() =>
    extractT3CodeFacts({
      help,
      project,
      scripts: scripts.replace("return env;", "return {};"),
    })
  ).toThrow();
  expect(() =>
    extractT3CodeFacts({
      help,
      project,
      scripts: scripts.replace("input.project.cwd", "other.project.cwd"),
    })
  ).toThrow();
  expect(() =>
    extractT3CodeFacts({
      help,
      project,
      scripts: "// T3CODE_PROJECT_ROOT T3CODE_WORKTREE_PATH",
    })
  ).toThrow();
  expect(() =>
    extractT3CodeFacts({ help: "SUBCOMMANDS\n", project, scripts })
  ).toThrow();
});
