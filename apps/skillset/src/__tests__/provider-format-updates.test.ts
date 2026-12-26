import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { expect, test } from "bun:test";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";

import { buildSkillset, checkSkillsetSourceReadiness } from "@skillset/core";
import { withLockProvenance } from "@skillset/core/internal/lock-provenance";
import { ciSkillset } from "../ci";
import {
  renderProviderFormatUpdateReport,
  runProviderFormatUpdates,
} from "../provider-format-updates";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const CODEX_PLUGIN_MANIFEST = "plugins/alpha/plugin.json";
const AGENT_PLUGIN_MANIFEST = "plugins/alpha/plugin.json";
const CODEX_AGENT = ".codex/agents/reviewer.toml";

test("SET-531: legacy Codex migrations do not rewrite ChatGPT manifests", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// stale\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);

  const report = await runProviderFormatUpdates(root, "check");

  expect(report.wrote).toBe(false);
  expect(report.safeUpdates).toEqual([]);
  expect(report.unplannedDriftPaths).toEqual([
    CODEX_PLUGIN_MANIFEST,
    "plugins/skillset.lock",
  ]);
  expect(await readFile(manifestPath, "utf8")).not.toBe(original);
  expect(renderProviderFormatUpdateReport(report)).toContain(
    `unplanned destination drift: ${CODEX_PLUGIN_MANIFEST}`
  );
});

test("SET-278: check write modes leave provider-format updates to update", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// stale\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);

  const local = await runSkillsetCli("check", "--write", "--root", root);
  const ci = await runSkillsetCli("check", "--ci", "--fix", "--since", "HEAD", "--root", root);

  expect(local.exitCode).toBe(1);
  expect(local.stdout).toContain(`provider-format update ${CODEX_PLUGIN_MANIFEST}`);
  expect(local.stdout).toContain("no registered safe provider-format update");
  expect(ci.exitCode).toBe(1);
  expect(await readFile(manifestPath, "utf8")).not.toBe(original);
});

test("SET-278: check writes provider paths when their drift is source-owned", async () => {
  const root = await builtFixture(pluginFixture());
  const sourcePath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace("  name: alpha", "  name: alpha\n  description: Updated plugin."),
    "utf8"
  );

  const checked = await runSkillsetCli("check", "--write", "--root", root);

  expect(checked.exitCode).toBe(0);
  expect(checked.stdout).not.toContain(`provider-format update ${CODEX_PLUGIN_MANIFEST}`);
  expect(await readFile(manifestPath, "utf8")).toContain("Updated plugin.");
  expect(await readFile(join(root, AGENT_PLUGIN_MANIFEST), "utf8")).toContain(
    "Updated plugin."
  );
});

test("SET-411: source drift does not overwrite an edited Agent Plugins manifest", async () => {
  const root = await builtFixture(pluginFixture());
  const sourcePath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  const manifestPath = join(root, AGENT_PLUGIN_MANIFEST);
  const edited = `${await readFile(manifestPath, "utf8")}\nhand edit\n`;
  await writeFile(manifestPath, edited, "utf8");
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace(
      "  name: alpha",
      "  name: alpha\n  description: Updated plugin."
    ),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.outputEditedPaths).toContain(AGENT_PLUGIN_MANIFEST);
  expect(await readFile(manifestPath, "utf8")).toBe(edited);
});

test("SET-1011: update reads a skill's example lock as content", async () => {
  const example = ".skillset/skills/s/examples/skillset.lock";
  const copy = ".claude/skills/s/examples/skillset.lock";
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: example-lock\nclaude: true\ncodex: false\ncursor: false\n",
    ".skillset/skills/s/SKILL.md": "---\nname: s\ndescription: Use s.\n---\n\nBody.\n",
    [example]: '{"schemaVersion":98}\n',
  });
  await writeFile(join(root, example), '{"schemaVersion":99}\n', "utf8");

  const sourceDrift = await runProviderFormatUpdates(root, "update");
  expect(sourceDrift.sourceDriftPaths).toContain(copy);
  expect(sourceDrift.unplannedDriftPaths).toEqual([]);

  await buildSkillset(root);
  await writeFile(join(root, copy), "edited\n", "utf8");
  const edited = await runProviderFormatUpdates(root, "update");
  expect(edited.unplannedDriftPaths).toContain(copy);
});

test("SET-278: update ignores ordinary source-driven drift", async () => {
  const root = await builtFixture(pluginFixture());
  const sourcePath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace("  name: alpha", "  name: alpha\n  description: Updated plugin."),
    "utf8"
  );

  const report = await runProviderFormatUpdates(root, "update");

  expect(report.blocked).toBe(false);
  expect(report.sourceDriftPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.unplannedDriftPaths).toEqual([]);
});

test("SET-278: update does not write source drift alongside provider updates", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    ".skillset/skills/other/SKILL.md": "---\nname: other\ndescription: Original.\n---\n\nBody.\n",
  });
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const generatedSkillPath = join(root, ".agents/skills/other/SKILL.md");
  const originalManifest = await readFile(manifestPath, "utf8");
  const originalSkill = await readFile(generatedSkillPath, "utf8");
  await writeFile(manifestPath, `${originalManifest}\n// stale\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  const sourcePath = join(root, ".skillset/skills/other/SKILL.md");
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace("Original.", "Updated."),
    "utf8"
  );

  const updated = await runSkillsetCli("update", "--yes", "--root", root);

  expect(updated.exitCode).toBe(1);
  expect(updated.stdout).toContain(`unplanned destination drift: ${CODEX_PLUGIN_MANIFEST}`);
  expect(await readFile(manifestPath, "utf8")).not.toBe(originalManifest);
  expect(await readFile(generatedSkillPath, "utf8")).toBe(originalSkill);
});

test("SET-278: missing managed output stays target drift when its source also changes", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: missing-target\nclaude: true\ncodex: false\n",
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Original.\n---\n\nBody.\n",
  });
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  const generatedPath = ".claude/skills/demo/SKILL.md";
  await rm(join(root, generatedPath));
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace("Original.", "Updated."),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.providerUpdatePaths).toContain(generatedPath);
  expect(await Bun.file(join(root, generatedPath)).exists()).toBe(false);
});

test("SET-278: check writes generated drift caused by target defaults", async () => {
  const root = await builtFixture({
    "skillset.yaml": `
skillset:
  name: config-drift
defaults:
  claude:
    skills:
      frontmatter:
        review-state: initial
claude: true
codex: false
`,
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n",
  });
  const configPath = join(root, "skillset.yaml");
  const generatedPath = ".claude/skills/demo/SKILL.md";
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace("review-state: initial", "review-state: updated"),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toContain("review-state: updated");
});

test("SET-278: check writes skill drift caused by root metadata toggles", async () => {
  const root = await builtFixture({
    "skillset.yaml": `
skillset:
  name: metadata-drift
compile:
  skillset:
    metadata: false
claude: false
codex: true
`,
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n",
  });
  const configPath = join(root, "skillset.yaml");
  const generatedPath = ".agents/skills/demo/SKILL.md";
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace("metadata: false", "metadata: true"),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toContain('skillset.schema: "1"');
});

test("SET-278: check writes project-agent drift caused by target defaults", async () => {
  const root = await builtFixture({
    ...agentFixture(),
    "skillset.yaml": agentFixture()["skillset.yaml"]?.replace(
      "codex: true",
      "defaults:\n  codex:\n    agents:\n      model: gpt-5\ncodex: true"
    ) ?? "",
  });
  const configPath = join(root, "skillset.yaml");
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace("model: gpt-5", "model: gpt-5.1"),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(CODEX_AGENT);
  expect(await readFile(join(root, CODEX_AGENT), "utf8")).toContain('model = "gpt-5.1"');
});

test("SET-278: check writes project-agent drift caused by adaptive hooks", async () => {
  const generatedPath = ".claude/agents/reviewer.md";
  const hookPath = ".skillset/subagents/reviewer/hooks/session.json";
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: agent-hook-drift\nclaude: true\ncodex: false\ncursor: false\n",
    ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews code.
hooks:
  SessionStart:
    - session
---

Review code.
`,
    [hookPath]: JSON.stringify({
      events: ["SessionStart"],
      run: { command: "echo initial" },
    }),
  });
  await writeFile(
    join(root, hookPath),
    JSON.stringify({ events: ["SessionStart"], run: { command: "echo updated" } }),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toContain("echo updated");
});

test("SET-278: check writes skill drift caused by inherited adaptive hooks", async () => {
  const generatedPath = ".claude/skills/reviewer/SKILL.md";
  const hookPath = ".skillset/hooks/session.json";
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: skill-hook-drift\nclaude: true\ncodex: false\ncursor: false\n",
    ".skillset/skills/reviewer/SKILL.md": `
---
name: reviewer
description: Reviews code.
hooks:
  SessionStart:
    - session
---

Review code.
`,
    [hookPath]: JSON.stringify({
      events: ["SessionStart"],
      run: { command: "echo initial" },
    }),
  });
  await writeFile(
    join(root, hookPath),
    JSON.stringify({ events: ["SessionStart"], run: { command: "echo updated" } }),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toContain("echo updated");
});

test("SET-278: check writes version-only source drift", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: version-drift\n  version: 1.0.0\nclaude: true\ncodex: false\n",
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n",
  });
  const configPath = join(root, "skillset.yaml");
  const generatedPath = ".claude/skills/demo/SKILL.md";
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace("version: 1.0.0", "version: 2.0.0"),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toContain("version: 2.0.0");
});

test("SET-278: check propagates source drift to secondary generated files", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: secondary-source-drift\nclaude: true\ncodex: false\n",
    ".skillset/shared/references/guide.md": "# Initial guide\n",
    ".skillset/skills/demo/SKILL.md": `---
name: demo
description: Demo.
resources:
  references:
    - shared:references/guide.md
---

Initial body.
`,
  });
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  const generatedPath = ".claude/skills/demo/references/guide.md";
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace("Initial body.", "Updated body."),
    "utf8"
  );
  await writeFile(join(root, ".skillset/shared/references/guide.md"), "# Updated guide\n", "utf8");

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toBe("# Updated guide\n");
});

test("SET-278: check writes inherited plugin license metadata drift", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    "skillset.yaml": pluginFixture()["skillset.yaml"]?.replace(
      "  name: provider-update-root",
      "  name: provider-update-root\n  license: MIT"
    ) ?? "",
  });
  const rootConfigPath = join(root, "skillset.yaml");
  await writeFile(
    rootConfigPath,
    (await readFile(rootConfigPath, "utf8")).replace("license: MIT", "license: Apache-2.0"),
    "utf8"
  );
  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(AGENT_PLUGIN_MANIFEST);
  expect(report.fixedPaths).toContain("plugins/alpha/LICENSE.txt");
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.fixedPaths).toContain("plugins/alpha/LICENSE.txt");
});

test("SET-278: check writes root-owner-derived plugin manifest drift", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    "skillset.yaml": pluginFixture()["skillset.yaml"]?.replace(
      "  name: provider-update-root",
      "  name: provider-update-root\n  owner:\n    name: Original Maintainer"
    ) ?? "",
  });
  const rootConfigPath = join(root, "skillset.yaml");
  await writeFile(
    rootConfigPath,
    (await readFile(rootConfigPath, "utf8")).replace("Original Maintainer", "Updated Maintainer"),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(await readFile(join(root, CODEX_PLUGIN_MANIFEST), "utf8")).toContain("Updated Maintainer");
});

test("SET-278: check writes plugin manifest drift caused by companion surfaces", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    "skillset.yaml": `
skillset:
  name: provider-update-root
claude: false
codex: false
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
mcp: false
`,
  });
  const configPath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace("mcp: false", "mcp: true"),
    "utf8"
  );
  await writeFile(
    join(root, ".skillset/plugins/alpha/.mcp.json"),
    '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{"alpha":{"command":"node","type":"stdio"}}}\n',
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain("plugins/alpha/mcp.json");
});

test("SET-278: check writes plugin manifest drift caused by native companion paths", async () => {
  const root = await builtFixture(pluginFixture());
  const appPath = ".skillset/plugins/alpha/.app.json";
  await writeFile(join(root, appPath), '{"apps":[]}\n', "utf8");

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.fixedPaths).toContain("plugins/alpha/.app.json");
  expect(await readFile(join(root, CODEX_PLUGIN_MANIFEST), "utf8")).toContain(
    '"apps": "./.app.json"'
  );
});

test("SET-278: check writes source drift in secondary generated files", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: resource-drift\nclaude: true\ncodex: false\n",
    ".skillset/shared/references/guide.md": "# Initial guide\n",
    ".skillset/skills/demo/SKILL.md": `---
name: demo
description: Demo.
resources:
  references:
    - shared:references/guide.md
---

Body.
`,
  });
  const generatedPath = ".claude/skills/demo/references/guide.md";
  await writeFile(join(root, ".skillset/shared/references/guide.md"), "# Updated guide\n", "utf8");

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toBe("# Updated guide\n");
});

test("SET-278: check writes lock-only source provenance drift", async () => {
  const root = await builtFixture(pluginFixture());
  const lockPath = join(root, "plugins/skillset.lock");
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const originalManifest = await readFile(manifestPath, "utf8");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    readonly items: Array<{ kind?: string; sourceHash?: string }>;
  };
  const item = lock.items.find((candidate) => candidate.kind === "plugin");
  if (item === undefined) throw new Error("missing plugin lock item");
  item.sourceHash = `sha256:${"0".repeat(64)}`;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
  const direct = await checkSkillsetSourceReadiness(root, {
    write: "outputs",
  });
  expect(direct.ok).toBe(false);
  expect(direct.data.fixedPaths).toEqual([]);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toEqual(["plugins/skillset.lock"]);
  expect(report.repairableManagedLockPaths).toEqual([]);
  expect(report.drift).toEqual({
    added: [],
    changed: [],
    missing: [],
    removed: [],
  });
  expect(report.outputState.state).toBe("current");
  expect(await readFile(manifestPath, "utf8")).toBe(originalManifest);
  expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(
    false
  );
});

test("SET-278: check writes source drift in secondary provider files", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    ".skillset/LICENSE.txt": "Original inherited license.\n",
  });
  const generatedPath = "plugins/alpha/LICENSE.txt";
  await writeFile(join(root, ".skillset/LICENSE.txt"), "Updated inherited license.\n", "utf8");

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(generatedPath);
  expect(await readFile(join(root, generatedPath), "utf8")).toBe("Updated inherited license.\n");
});

test("SET-278: check writes first-time provider-backed outputs", async () => {
  const root = await fixture(pluginFixture());

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(await readFile(join(root, CODEX_PLUGIN_MANIFEST), "utf8")).toContain('"name": "alpha"');
});

test("SET-278: check writes stale managed outputs caused by source deletion", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    ".skillset/skills/keep/SKILL.md": "---\nname: keep\ndescription: Keep.\n---\n\nBody.\n",
  });
  await rm(join(root, ".skillset/plugins/alpha"), { recursive: true });

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(await Bun.file(join(root, CODEX_PLUGIN_MANIFEST)).exists()).toBe(false);
});

test("SET-278: check does not rebuild unplanned non-source drift", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: unplanned-drift\nclaude: true\ncodex: false\n",
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n",
  });
  const generatedPath = ".claude/skills/demo/SKILL.md";
  await rm(join(root, generatedPath));

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.providerUpdatePaths).toContain(generatedPath);
});

test("SET-278: check blocks lock-clean unplanned destination drift", async () => {
  const root = await builtFixture({
    "skillset.yaml": "skillset:\n  name: lock-clean-unplanned-drift\nclaude: true\ncodex: false\n",
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n",
  });
  const generatedPath = ".claude/skills/demo/SKILL.md";
  const absolutePath = join(root, generatedPath);
  await writeFile(absolutePath, `${await readFile(absolutePath, "utf8")}\nUnregistered destination change.\n`);
  await markCurrentGeneratedPathAsManaged(root, generatedPath);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.providerUpdatePaths).toContain(generatedPath);
  expect(await readFile(absolutePath, "utf8")).toContain("Unregistered destination change.");
});

test("SET-531: update refuses to rewrite a drifted closed ChatGPT manifest", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// stale\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);

  const preview = await runSkillsetCli("update", "--root", root);

  expect(preview.exitCode).toBe(1);
  expect(preview.stdout).toContain(`unplanned destination drift: ${CODEX_PLUGIN_MANIFEST}`);
  expect(await readFile(manifestPath, "utf8")).not.toBe(original);

  const written = await runSkillsetCli("update", "--yes", "--root", root);

  expect(written.exitCode).toBe(1);
  expect(written.stdout).toContain("update owns registered, source-preserving provider-format migrations only");
  expect(written.stdout).toContain("destination-format updates require manual review");
  expect(await readFile(manifestPath, "utf8")).not.toBe(original);
});

test("SET-279: update ignores ordinary source-driven drift", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const original = await readFile(manifestPath, "utf8");
  const sourcePath = join(root, ".skillset/plugins/alpha/skills/demo/SKILL.md");
  await writeFile(sourcePath, `${await readFile(sourcePath, "utf8")}\nChanged source.\n`, "utf8");

  const result = await runSkillsetCli("update", "--yes", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("unplanned destination drift");
  expect(await readFile(manifestPath, "utf8")).toBe(original);
});

test("SET-279: source drift defers an overlapping provider migration", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const configPath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await writeFile(
    configPath,
    `${await readFile(configPath, "utf8")}  description: Source-owned description change.\n`,
    "utf8"
  );

  const result = await runSkillsetCli("update", "--yes", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("safe destination update");
  expect(await readFile(manifestPath, "utf8")).toContain("stale provider format");

  const checked = await ciSkillset(root, { fix: true });
  expect(checked.ok).toBe(true);
  expect(checked.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(checked.outputEditedPaths).toEqual([]);
  expect(checked.providerUpdatePaths).toEqual([]);
  expect(await readFile(manifestPath, "utf8")).not.toContain("stale provider format");
});

test("SET-279: root owner drift defers an overlapping Codex manifest migration", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const rootConfigPath = join(root, "skillset.yaml");
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await writeFile(
    rootConfigPath,
    (await readFile(rootConfigPath, "utf8")).replace(
      "  name: provider-update-root",
      "  name: provider-update-root\n  owner:\n    name: Updated Maintainer"
    ),
    "utf8"
  );

  const result = await runSkillsetCli("update", "--yes", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("safe destination update");
  expect(await readFile(manifestPath, "utf8")).toContain("stale provider format");
});

test("SET-279: root version drift defers an overlapping Codex manifest migration", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    "skillset.yaml": "skillset:\n  name: provider-update-root\n  version: 1.0.0\nclaude: false\ncodex: true\n",
  });
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const rootConfigPath = join(root, "skillset.yaml");
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await writeFile(
    rootConfigPath,
    (await readFile(rootConfigPath, "utf8")).replace("version: 1.0.0", "version: 2.0.0"),
    "utf8"
  );

  const result = await runSkillsetCli("update", "--yes", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("safe destination update");
});

test("SET-279: inherited root license drift defers an overlapping Codex manifest migration", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    ".skillset/LICENSE.txt": "Original inherited license.\n",
  });
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const licensePath = join(root, "plugins/alpha/LICENSE.txt");
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await writeFile(join(root, ".skillset/LICENSE.txt"), "Updated inherited license.\n", "utf8");

  const result = await runSkillsetCli("update", "--yes", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("safe destination update");
  expect(await readFile(manifestPath, "utf8")).toContain("stale provider format");
  expect(await readFile(licensePath, "utf8")).toBe("Original inherited license.\n");
});

test("SET-278: check rebuilds source-owned Codex manifest reviews", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const rootConfigPath = join(root, "skillset.yaml");
  await writeFile(
    rootConfigPath,
    (await readFile(rootConfigPath, "utf8")).replace(
      "  name: provider-update-root",
      "  name: provider-update-root\n  owner:\n    name: Updated Maintainer"
    ),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(await readFile(manifestPath, "utf8")).toContain("Updated Maintainer");
});

test("SET-279: legacy locks require refresh before safe provider migration", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await removePluginRenderInputsHash(root);

  const blocked = await runSkillsetCli("update", "--yes", "--root", root);

  expect(blocked.exitCode).toBe(1);
  expect(blocked.stdout).toContain(`unplanned destination drift: ${CODEX_PLUGIN_MANIFEST}`);
  expect(blocked.stdout).toContain("unplanned destination drift: plugins/skillset.lock");
  expect(await readFile(manifestPath, "utf8")).toContain("stale provider format");
});

test("SET-279: unrelated legacy lock items block otherwise safe migrations", async () => {
  const root = await builtFixture({
    ...pluginFixture(),
    ".skillset/plugins/beta/skillset.yaml": "skillset:\n  name: beta\n",
    ".skillset/plugins/beta/skills/beta-demo/SKILL.md":
      "---\nname: beta-demo\ndescription: Beta demo.\n---\n\nBody.\n",
  });
  const alphaManifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(
    alphaManifestPath,
    `${await readFile(alphaManifestPath, "utf8")}\n// stale provider format\n`,
    "utf8"
  );
  await markCurrentPluginManifestAsManaged(root);
  await removePluginRenderInputsHashForPath(
    root,
    "plugins/beta/plugin.json"
  );

  const blocked = await runSkillsetCli("update", "--yes", "--root", root);

  expect(blocked.exitCode).toBe(1);
  expect(blocked.stdout).toContain("unplanned destination drift: plugins/skillset.lock");
  expect(await readFile(alphaManifestPath, "utf8")).toContain("stale provider format");
});

test("SET-279: check refreshes legacy locks missing render input hashes", async () => {
  const root = await builtFixture(pluginFixture());
  await removePluginRenderInputsHash(root);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(report.fixedPaths).toContain("plugins/skillset.lock");
  const lock = JSON.parse(await readFile(join(root, "plugins/skillset.lock"), "utf8")) as {
    readonly items: readonly { renderInputsHash?: string }[];
  };
  expect(lock.items.some((item) => item.renderInputsHash !== undefined)).toBe(true);
});

test("SET-398: check reports a coherent v2 lock as rebuild-only", async () => {
  const root = await builtFixture(pluginFixture());
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    headerHash?: string;
    readonly items: Array<{ provenanceHash?: string }>;
    provenanceHash?: string;
    readonly renderResults?: Array<{ schema?: string }>;
    schemaVersion: number;
    selectedStandards?: unknown;
  };
  lock.schemaVersion = 2;
  delete lock.headerHash;
  delete lock.provenanceHash;
  for (const item of lock.items) delete item.provenanceHash;
  delete lock.selectedStandards;
  for (const renderResult of lock.renderResults ?? []) {
    renderResult.schema = "skillset-render-result@1";
  }
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
  const downgraded = await readFile(lockPath, "utf8");

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain(
    "uses pre-v4 schema 2; this generated state is rebuild-only"
  );
  expect(report.fixedPaths).toEqual([]);
  expect(report.providerUpdatePaths).toEqual([]);
  expect(await readFile(lockPath, "utf8")).toBe(downgraded);
});

test("SET-279: ownerless legacy plugin hashes stay visible beside provider updates", async () => {
  const root = await builtFixture(pluginFixture());
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    provenanceHash?: string;
    readonly items: Array<{
      kind?: string;
      outputPath?: string;
      renderInputsHash?: string;
      sourceHash?: string;
    }>;
  };
  const plugin = lock.items.find(
    (item) =>
      item.kind === "plugin" &&
      item.outputPath === CODEX_PLUGIN_MANIFEST.replace("plugins/", "")
  );
  if (plugin === undefined) throw new Error("missing plugin lock item");
  plugin.sourceHash = "sha256:dcc61b5427f850699c111bbc08d10b9c2be3d248aece8d12208a9a51513d3a4e";
  delete plugin.renderInputsHash;
  delete lock.provenanceHash;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).not.toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.providerUpdatePaths).not.toContain("plugins/skillset.lock");
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.fixedPaths).toContain("plugins/skillset.lock");
  expect(await readFile(manifestPath, "utf8")).not.toContain("stale provider format");
});

test("SET-279: check does not combine legacy lock refresh with a provider migration", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await removePluginRenderInputsHash(root);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.providerUpdatePaths).not.toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.providerUpdatePaths).not.toContain("plugins/skillset.lock");
  expect(report.fixedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.fixedPaths).toContain("plugins/skillset.lock");
  expect(await readFile(manifestPath, "utf8")).not.toContain("stale provider format");
});

test("SET-279: invalid current locks do not route ordinary source drift through update", async () => {
  const root = await builtFixture(pluginFixture());
  await invalidatePluginRenderInputsHash(root);
  const sourcePath = join(root, ".skillset/plugins/alpha/skillset.yaml");
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace(
      "  name: alpha",
      "  name: alpha\n  description: Updated source description."
    ),
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.outputEditedPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.repairableManagedLockPaths).toContain("plugins/skillset.lock");
});

test("SET-279: legacy lock drift does not report clean provider outputs", async () => {
  const root = await builtFixture(pluginFixture());
  await removePluginRenderInputsHash(root);

  const report = await runProviderFormatUpdates(root, "update", { write: true });

  expect(report.unplannedDriftPaths).toContain("plugins/skillset.lock");
  expect(report.unplannedDriftPaths).not.toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.sourceDriftPaths).toContain(CODEX_PLUGIN_MANIFEST);
});

test("SET-279: provider plans do not report clean source-owned paths as drift", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    readonly items: Array<{ kind?: string; outputPath?: string; sourceHash?: string }>;
    readonly outputRoot: string;
  };
  const pluginSkill = lock.items.find((item) => item.kind === "plugin-skill");
  if (pluginSkill?.outputPath === undefined) throw new Error("missing plugin skill lock item");
  pluginSkill.sourceHash = `sha256:${"0".repeat(64)}`;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

  const report = await runProviderFormatUpdates(root, "update", { write: true });

  expect(report.unplannedDriftPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(report.unplannedDriftPaths).not.toContain(
    join(lock.outputRoot, pluginSkill.outputPath).replaceAll("\\", "/")
  );
});

test("SET-279: unrelated source-hash drift blocks provider updates", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const sourcePath = join(root, ".skillset/plugins/alpha/skills/demo/SKILL.md");
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// stale provider format\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);
  await writeFile(
    sourcePath,
    (await readFile(sourcePath, "utf8")).replace(
      "description: Demo skill.\n",
      "description: Demo skill.\nmodel: gpt-5\n"
    ),
    "utf8"
  );

  const blocked = await runSkillsetCli("update", "--yes", "--root", root);

  expect(blocked.exitCode).toBe(1);
  expect(blocked.stdout).toContain("unplanned destination drift");
  expect(await readFile(manifestPath, "utf8")).toContain("stale provider format");
});

test("SET-531: arbitrary edits on closed ChatGPT manifests block writes", async () => {
  const root = await builtFixture(pluginFixture());
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const original = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, `${original}\n// hand edit\n`, "utf8");

  const blocked = await runSkillsetCli("update", "--yes", "--root", root);

  expect(blocked.exitCode).toBe(1);
  expect(blocked.stderr).toBe("");
  expect(blocked.stdout).toContain(`unplanned destination drift: ${CODEX_PLUGIN_MANIFEST}`);
  expect(blocked.stdout).toContain("no registered safe destination-format update");
  expect(await readFile(manifestPath, "utf8")).not.toBe(original);
});

test("SET-195: mixed safe and manual drift does not suggest blocked write commands", async () => {
  const root = await builtFixture({ ...pluginFixture(), ...agentFixtureSource() });
  const manifestPath = join(root, CODEX_PLUGIN_MANIFEST);
  const agentPath = join(root, CODEX_AGENT);
  await writeFile(manifestPath, `${await readFile(manifestPath, "utf8")}\n// stale\n`, "utf8");
  await writeFile(agentPath, `${await readFile(agentPath, "utf8")}\n# stale\n`, "utf8");
  await markCurrentPluginManifestAsManaged(root);

  const report = await runProviderFormatUpdates(root, "check");
  const rendered = renderProviderFormatUpdateReport(report);

  expect(report.blocked).toBe(true);
  expect(report.safeUpdates).toHaveLength(0);
  expect(report.manualReviews).toHaveLength(1);
  expect(report.unplannedDriftPaths).toContain(CODEX_PLUGIN_MANIFEST);
  expect(rendered).not.toContain("next: run skillset check --fix or skillset update --yes");
});

test("SET-195: unsafe provider-format drift reports user-facing manual review diagnostics", async () => {
  const root = await builtFixture(agentFixture());
  const agentPath = join(root, CODEX_AGENT);
  const original = await readFile(agentPath, "utf8");
  await writeFile(agentPath, `${original}\n# stale\n`, "utf8");

  const blocked = await runSkillsetCli("update", "--yes", "--root", root);

  expect(blocked.exitCode).toBe(1);
  expect(blocked.stderr).toBe("");
  expect(blocked.stdout).toMatchSnapshot();
  expect(blocked.stdout).toContain("destination-format updates require manual review before writing");
  expect(await readFile(agentPath, "utf8")).not.toBe(original);
});

test("SET-278: check write modes block lock-matching manual provider migrations", async () => {
  const root = await builtFixture(agentFixture());
  const agentPath = join(root, CODEX_AGENT);
  const migrated = `${await readFile(agentPath, "utf8")}\n# old provider format\n`;
  await writeFile(agentPath, migrated, "utf8");
  await markCurrentGeneratedPathAsManaged(root, CODEX_AGENT);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.providerUpdatePaths).toContain(CODEX_AGENT);
  expect(await readFile(agentPath, "utf8")).toBe(migrated);
});

test("SET-278: check --fix requires CI mode and does not replace update", async () => {
  const root = await builtFixture(agentFixture());
  const agentPath = join(root, CODEX_AGENT);
  const original = await readFile(agentPath, "utf8");
  await writeFile(agentPath, `${original}\n# stale\n`, "utf8");

  const blocked = await runSkillsetCli("check", "--fix", "--root", root);

  expect(blocked.exitCode).toBe(2);
  expect(blocked.stderr).toContain("check --fix requires --ci");
  expect(await readFile(agentPath, "utf8")).not.toBe(original);
});

test("SET-194: update rejects scoped writes before safety planning", async () => {
  const root = await builtFixture(pluginFixture());

  const scoped = await runSkillsetCli("update", "--yes", "--scope", "plugins", "--root", root);

  expect(scoped.exitCode).toBe(2);
  expect(scoped.stderr).toContain("update does not support --scope");
});

async function builtFixture(files: Record<string, string>): Promise<string> {
  const root = await fixture(files);
  await buildSkillset(root);
  return root;
}

async function markCurrentPluginManifestAsManaged(root: string): Promise<void> {
  await markCurrentGeneratedPathAsManaged(root, CODEX_PLUGIN_MANIFEST.replace("plugins/", ""));
}

async function removePluginRenderInputsHash(root: string): Promise<void> {
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    provenanceHash?: string;
    readonly items: Array<{ renderInputsHash?: string }>;
  };
  for (const item of lock.items) delete item.renderInputsHash;
  await writeLockWithCurrentProvenance(lockPath, lock);
}

async function invalidatePluginRenderInputsHash(root: string): Promise<void> {
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    provenanceHash?: string;
    readonly items: Array<{ renderInputsHash?: string }>;
  };
  for (const item of lock.items) delete item.renderInputsHash;
  delete lock.provenanceHash;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

async function removePluginRenderInputsHashForPath(
  root: string,
  generatedPath: string
): Promise<void> {
  const lockPath = join(root, "plugins/skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    readonly outputRoot: string;
    provenanceHash?: string;
    readonly items: Array<{ files?: readonly string[]; renderInputsHash?: string }>;
  };
  const item = lock.items.find((candidate) => candidate.files?.some((file) =>
    join(lock.outputRoot, file) === generatedPath
  ));
  if (item === undefined) throw new Error(`missing lock item for ${generatedPath}`);
  delete item.renderInputsHash;
  await writeLockWithCurrentProvenance(lockPath, lock);
}

async function markCurrentGeneratedPathAsManaged(root: string, generatedPath: string): Promise<void> {
  const relativeLockPath = generatedPath.startsWith(".codex/")
    ? "skillset.lock"
    : generatedPath.startsWith(".claude/skills/")
      ? ".claude/skills/skillset.lock"
      : "plugins/skillset.lock";
  const lockPath = join(root, relativeLockPath);
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    readonly outputRoot: string;
    readonly schemaVersion?: number;
    readonly items: Array<{
      fileModes?: Readonly<Record<string, "0644" | "0755">>;
      files?: readonly string[];
      outputHash?: string;
    }>;
  };
  const item = lock.items.find((candidate) => candidate.files?.some((file) =>
    file === generatedPath || join(lock.outputRoot, file) === generatedPath
  ));
  if (item?.files === undefined) throw new Error("missing plugin manifest lock item");
  item.outputHash = await hashLockItem(root, lock.outputRoot, item.files, lock.schemaVersion, item.fileModes);
  await writeLockWithCurrentProvenance(lockPath, lock);
}

async function writeLockWithCurrentProvenance(
  lockPath: string,
  lock: unknown
): Promise<void> {
  await writeFile(
    lockPath,
    `${JSON.stringify(
      withLockProvenance(lock as Parameters<typeof withLockProvenance>[0]),
      null,
      2
    )}\n`,
    "utf8"
  );
}

async function hashLockItem(
  root: string,
  outputRoot: string,
  files: readonly string[],
  schemaVersion = 1,
  fileModes?: Readonly<Record<string, "0644" | "0755">>
): Promise<string> {
  const hash = createHash("sha256");
  hash.update(schemaVersion === 1 ? "skillset-output-v1\0" : "skillset-output-v2\0");
  for (const file of files) {
    const outputPath = join(root, outputRoot === "." ? file : join(outputRoot, file));
    hash.update(file);
    hash.update("\0");
    if (schemaVersion !== 1) {
      expect(fileModes?.[file]).toBeDefined();
      hash.update(((await stat(outputPath)).mode & 0o777).toString(8).padStart(4, "0"));
      hash.update("\0");
    }
    hash.update(await readFile(outputPath));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function pluginFixture(): Record<string, string> {
  return {
    "skillset.yaml": `
skillset:
  name: provider-update-root
compile:
  unsupportedDestination: warn
claude: false
codex: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
  };
}

function agentFixture(): Record<string, string> {
  return {
    "skillset.yaml": `
skillset:
  name: provider-update-root
claude: false
codex: true
`,
    ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews code.
---

Review code.
`,
  };
}

function agentFixtureSource(): Record<string, string> {
  return {
    ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews code.
---

Review code.
`,
  };
}

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-provider-format-updates-");
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, `${content.trim()}\n`, "utf8");
  }
  return root;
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
