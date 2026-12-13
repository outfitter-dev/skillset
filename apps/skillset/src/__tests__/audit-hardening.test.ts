import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { buildSkillset, buildSkillsetResult, verifySkillset } from "@skillset/core";
import { inspectSkillset, lintSkillset } from "@skillset/core";
import { compareStrings } from "@skillset/core/internal/path";
import { loadBuildGraph } from "@skillset/core/internal/resolver";

const KITCHEN_SINK_FIXTURE = join(import.meta.dir, "..", "..", "..", "..", "fixtures", "kitchen-sink");
const ADAPTIVE_HOOKS_FIXTURE = join(import.meta.dir, "..", "..", "..", "..", "fixtures", "adaptive-hooks");

test("kitchen-sink fixture builds every implemented surface and stays current", async () => {
  const root = await kitchenSink();

  expect(await readFile(join(root, ".skillset/.gitignore"), "utf8")).toBe(
    "cache/\nsnapshots/*\n!snapshots/.gitignore\n"
  );
  expect(await exists(join(root, ".skillset/cache/.gitignore"))).toBe(false);
  expect(await readFile(join(root, ".skillset/snapshots/.gitignore"), "utf8")).toBe("*\n!.gitignore\n");
  expect(await exists(join(root, ".skillset/changes/.gitkeep"))).toBe(true);

  await buildSkillset(root);

  // Plugin-local + root shared resources copied beside SKILL.md.
  expect(
    await readFile(join(root, "plugins/kitchen/skills/sink/references/shared-ref.md"), "utf8")
  ).toContain("Shared Reference");
  expect(
    await readFile(join(root, "plugins/kitchen/skills/sink/references/plugin-ref.md"), "utf8")
  ).toContain("Plugin Reference");

  // Custom from/to mapping emits at the remapped path...
  expect(
    await readFile(join(root, "plugins/kitchen/skills/sink/docs/report.md"), "utf8")
  ).toContain("Report Template");

  // ...and prose links through that mapping are rewritten to the emitted path.
  const codexSkill = await readFile(
    join(root, "plugins/kitchen/skills/sink/SKILL.md"),
    "utf8"
  );
  expect(codexSkill).toContain("[report template](docs/report.md)");
  expect(codexSkill).toContain("@references/shared-ref.md");
  expect(codexSkill).toContain("@references/plugin-ref.md");
  expect(codexSkill).toContain("Workspace partial: prefer shared setup before plugin-specific work.");
  expect(codexSkill).toContain("Plugin partial: use the kitchen plugin conventions.");
  expect(codexSkill).not.toContain("shared:");
  expect(codexSkill).not.toContain("plugin:");
  for (const relativePath of [
    "references/shared-ref.md",
    "references/plugin-ref.md",
  ]) {
    expect(await exists(
      join(root, "plugins/kitchen/chatgpt/skills/sink", relativePath)
    )).toBe(false);
    expect(await exists(
      join(root, "plugins/kitchen/claude/skills/sink", relativePath)
    )).toBe(false);
  }

  // Target-native companion surfaces.
  expect(await exists(join(root, "plugins/kitchen/commands/review.md"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/.mcp.json"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/.app.json"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/mcp.json"))).toBe(true);
  // SET-8: Claude-native pass-through surfaces are copied and declared in the manifest.
  expect(await exists(join(root, "plugins/kitchen/.lsp.json"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/output-styles/concise.md"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/themes/midnight.json"))).toBe(true);
  expect(await exists(join(root, "plugins/kitchen/monitors/monitors.json"))).toBe(true);
  const claudeKitchenManifest = await readFile(
    join(root, "plugins/kitchen/.claude-plugin/plugin.json"),
    "utf8"
  );
  expect(claudeKitchenManifest).toContain(`"lspServers": "./.lsp.json"`);
  expect(claudeKitchenManifest).toContain(`"outputStyles": "./output-styles/"`);
  expect(claudeKitchenManifest).toContain(`"themes": "./themes/"`);
  expect(claudeKitchenManifest).toContain(`"monitors": "./monitors/monitors.json"`);
  const codexKitchenManifest = await readFile(
    join(root, "plugins/kitchen/plugin.json"),
    "utf8"
  );
  expect(codexKitchenManifest).not.toContain("lspServers");
  expect(codexKitchenManifest).not.toContain("outputStyles");
  expect(codexKitchenManifest).not.toContain("themes");
  expect(codexKitchenManifest).not.toContain("monitors");

  // Rules lower to Claude rules and Codex AGENTS.md, with build-time variables.
  expect(await readFile(join(root, ".claude/rules/global.md"), "utf8")).toContain("Global Rule");
  const docsRule = await readFile(join(root, ".claude/rules/docs/writing.md"), "utf8");
  expect(docsRule).toContain("paths:");
  expect(docsRule).toContain(".claude/rules/docs");
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain("Build from . and inspect");
  expect(await readFile(join(root, "docs/AGENTS.md"), "utf8")).toContain("lives under docs");

  // Generated output is internally consistent and lint-clean.
  expect((await verifySkillset(root)).checkedFiles).toBeGreaterThan(0);
  await expect(lintSkillset(root)).resolves.toBeDefined();
});

test("adaptive hooks fixture builds authoring recipes", async () => {
  const claudeRoot = await adaptiveHooksFixture("claude");
  await allowUnsupportedStandardDestinations(claudeRoot);

  await buildSkillset(claudeRoot);
  await verifySkillset(claudeRoot);

  const claudeGuardHooks = await readFile(
    join(claudeRoot, "plugins/guard/hooks/hooks.json"),
    "utf8"
  );
  expect(claudeGuardHooks).toContain(JSON.stringify("\"$CLAUDE_PLUGIN_ROOT\"/hooks/shell-policy/check.sh").slice(1, -1));
  expect(claudeGuardHooks).toContain(
    JSON.stringify("env SKILLSET_FIXTURE_HOOK=shell-policy sh -c '\"$CLAUDE_PLUGIN_ROOT\"/hooks/shell-policy/check.sh'").slice(1, -1)
  );
  expect(claudeGuardHooks).toContain(JSON.stringify("\"$CLAUDE_PLUGIN_ROOT\"/scripts/session.sh").slice(1, -1));
  expect(claudeGuardHooks).toContain("Checking shell command");
  expect(claudeGuardHooks).toContain("PreToolUse");
  expect(claudeGuardHooks).toContain("SessionStart");

  const claudeSkill = await readFile(join(claudeRoot, ".claude/skills/writer/SKILL.md"), "utf8");
  expect(claudeSkill).toContain("Checking skill shell");
  expect(claudeSkill).toContain("echo skill shell");

  const claudeAgent = await readFile(join(claudeRoot, ".claude/agents/reviewer.md"), "utf8");
  expect(claudeAgent).toContain("echo agent session");

  const codexRoot = await adaptiveHooksFixture("codex");
  await allowUnsupportedStandardDestinations(codexRoot);
  await buildSkillset(codexRoot);
  await verifySkillset(codexRoot);

  const codexGuardHooks = await readFile(
    join(codexRoot, "plugins/guard/hooks/hooks.json"),
    "utf8"
  );
  expect(codexGuardHooks).toContain(JSON.stringify("\"$CLAUDE_PLUGIN_ROOT\"/hooks/shell-policy/check.sh").slice(1, -1));
  expect(codexGuardHooks).toContain(
    JSON.stringify("env SKILLSET_FIXTURE_HOOK=shell-policy sh -c '\"$CLAUDE_PLUGIN_ROOT\"/hooks/shell-policy/check.sh'").slice(1, -1)
  );
  expect(codexGuardHooks).toContain(JSON.stringify("\"$CLAUDE_PLUGIN_ROOT\"/scripts/session.sh").slice(1, -1));
  expect(codexGuardHooks).toContain("Checking shell command");
  expect(codexGuardHooks).toContain("PreToolUse");
  expect(codexGuardHooks).toContain("SessionStart");

  const nativeHooks = await readFile(
    join(codexRoot, "plugins/native/hooks/hooks.json"),
    "utf8"
  );
  expect(nativeHooks).toContain("Checking native session");
  expect(nativeHooks).toContain("echo native session");
});

test("custom resources.to rejects an ambiguous bare link to the source path", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/shared/templates/report.md": `
# Report
`,
    ".skillset/plugins/alpha/skills/remap/SKILL.md": `
---
name: remap
description: Remaps a resource and links the bare source path.
resources:
  templates:
    - from: plugin:templates/report.md
      to: docs/report.md
---

Use the [report](templates/report.md) before writing.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("a declared resource remaps");
});

test("custom resources.to rejects ambiguous bare links under remapped directories", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/shared/templates/report.md": `
# Report
`,
    ".skillset/plugins/alpha/skills/remap/SKILL.md": `
---
name: remap
description: Remaps a resource directory and links the bare source path.
resources:
  templates:
    - from: plugin:templates
      to: docs
---

Use the [report](templates/report.md) before writing.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("link to docs/report.md");
});

test("declared directory resource URLs rewrite child links through custom to paths", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/shared/templates/report.md": `
# Report
`,
    ".skillset/plugins/alpha/skills/remap/SKILL.md": `
---
name: remap
description: Remaps a resource directory and links the resource URL.
resources:
  templates:
    - from: plugin:templates
      to: docs
---

Use the [report](plugin:templates/report.md#intro) before writing.
`,
  });

  await buildSkillset(root);

  const skill = await readFile(
    join(root, "plugins/alpha/skills/remap/SKILL.md"),
    "utf8"
  );
  expect(skill).toContain("[report](docs/report.md#intro)");
});

test("Codex hooks reject unsupported events", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
claude: false
codex: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "Notification": [
    { "hooks": [ { "type": "command", "command": "./run.sh" } ] }
  ]
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("Notification");
  const lintReport = await inspectSkillset(await loadBuildGraph(root));
  expect(lintReport.issues).toContainEqual(expect.objectContaining({
    code: "hook-target-incompatible",
    featureId: "plugin-hooks",
  }));
  await expect(lintSkillset(root)).rejects.toThrow("Codex does not support");
});

test("Cursor hook lint diagnostics identify Cursor", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: cursor-lint-root
claude: false
codex: false
cursor: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": "not-json\n",
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  const lintReport = await inspectSkillset(await loadBuildGraph(root));
  expect(lintReport.issues).toContainEqual(expect.objectContaining({
    code: "hook-invalid-json",
    message: expect.stringContaining("Cursor hook file"),
  }));
});

test("Codex hooks reject unsupported prompt handlers", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
claude: false
codex: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "PreToolUse": [
    { "hooks": [ { "type": "prompt", "prompt": "ask" } ] }
  ]
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("only runs type: command, type: mcp_tool hook handlers");
  await expect(lintSkillset(root)).rejects.toThrow("only runs type: command, type: mcp_tool hook handlers");
});

test("Codex hooks reject missing handler types", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
claude: false
codex: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "PreToolUse": [
    { "hooks": [ { "command": "./run.sh" } ] }
  ]
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("missing/non-string type");
  await expect(lintSkillset(root)).rejects.toThrow("missing/non-string type");
});

test("hook lint skips hooks for excluded plugin outputs", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
compile:
  unsupportedDestination: warn
claude: false
codex:
  plugins:
    - beta
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "Notification": [
    { "hooks": [ { "type": "prompt", "prompt": "ask" } ] }
  ]
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
    ".skillset/plugins/beta/skillset.yaml": `
skillset:
  name: beta
`,
    ".skillset/plugins/beta/skills/beta-skill/SKILL.md": `
---
name: beta-skill
description: Beta skill.
---

Beta body.
`,
  });

  const build = await buildSkillsetResult(root);
  expect(build.ok).toBe(true);
  await expect(lintSkillset(root)).resolves.toBeDefined();
  expect(await exists(join(root, "plugins/alpha/plugin.json"))).toBe(true);
  expect(await exists(join(root, "plugins/beta/plugin.json"))).toBe(true);
  expect(
    build.renderResults
      .filter(
        (result) =>
          result.featureId === "plugin-manifests" && result.target === "codex"
      )
      .map((result) => result.sourceUnit)
  ).toEqual(["plugin.beta.config:root"]);
});

test("Skillset rejects async command handlers for Codex", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
claude: false
codex: true
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "PreToolUse": [
    { "hooks": [ { "type": "command", "command": "./run.sh", "async": true } ] }
  ]
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await expect(buildSkillset(root)).rejects.toThrow("async command hooks");
  await expect(lintSkillset(root)).rejects.toThrow("async command hooks");
});

test("Claude hook validation follows provider capability registry", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
compile:
  unsupportedDestination: warn
claude: true
codex: false
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "hooks": {
    "SessionEnd": [ { "hooks": [ { "type": "command", "command": "./run.sh" } ] } ],
    "PreToolUse": [ { "hooks": [ { "type": "prompt", "prompt": "ask" } ] } ]
  }
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await expect(buildSkillset(root)).resolves.toBeDefined();
  await expect(lintSkillset(root)).resolves.toBeDefined();

  const unknownEventRoot = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
compile:
  unsupportedDestination: warn
claude: true
codex: false
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "hooks": {
    "DefinitelyNotAHook": [ { "hooks": [ { "type": "command", "command": "./run.sh" } ] } ]
  }
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });
  await expect(buildSkillset(unknownEventRoot)).rejects.toThrow("Claude does not support");
  await expect(lintSkillset(unknownEventRoot)).rejects.toThrow("Claude does not support");

  const unsupportedHandlerRoot = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
compile:
  unsupportedDestination: warn
claude: true
codex: false
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/hooks/hooks.json": `
{
  "hooks": {
    "PreCompact": [ { "hooks": [ { "type": "prompt", "prompt": "ask" } ] } ]
  }
}
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });
  await expect(buildSkillset(unsupportedHandlerRoot)).rejects.toThrow("Claude only runs type: command, type: http, type: mcp_tool hook handlers");
  await expect(lintSkillset(unsupportedHandlerRoot)).rejects.toThrow("Claude only runs type: command, type: http, type: mcp_tool hook handlers");
});

test("corrupt workspace skillset.lock fails loudly instead of disabling guards", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
`,
    ".skillset/rules/global.md": `
# Global Rule

- Keep it tidy.
`,
  });

  await buildSkillset(root);
  await writeFile(join(root, "skillset.lock"), "{ not valid json", "utf8");

  await expect(verifySkillset(root)).rejects.toThrow("cannot guard generated state");
  await expect(buildSkillset(root)).rejects.toThrow("cannot guard generated state");
});

test("corrupt generated output skillset.lock fails loudly instead of disabling guards", async () => {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: test-root
claude: true
codex: false
cursor: false
`,
    ".skillset/plugins/alpha/skillset.yaml": `
skillset:
  name: alpha
`,
    ".skillset/plugins/alpha/skills/alpha-skill/SKILL.md": `
---
name: alpha-skill
description: Alpha skill.
---

Alpha body.
`,
  });

  await buildSkillset(root);
  await writeFile(join(root, "plugins/skillset.lock"), "{ not valid json", "utf8");

  await expect(verifySkillset(root)).rejects.toThrow("generated lock plugins/skillset.lock cannot guard generated state");
  await expect(buildSkillset(root)).rejects.toThrow("generated lock plugins/skillset.lock cannot guard generated state");
});

test("compareStrings orders by code unit independent of locale", () => {
  const input = ["b", "A", "a", "-", "B", "Z", "1"];
  const sorted = [...input].sort(compareStrings);
  // Code-unit order: digits < uppercase < lowercase, '-' (0x2D) before digits.
  expect(sorted).toEqual(["-", "1", "A", "B", "Z", "a", "b"]);
});

async function kitchenSink(): Promise<string> {
  const root = await createTestFixtureRoot("skillset-kitchen-");
  await cp(KITCHEN_SINK_FIXTURE, root, { recursive: true });
  return root;
}

async function adaptiveHooksFixture(target: "claude" | "codex"): Promise<string> {
  const root = await createTestFixtureRoot("skillset-adaptive-hooks-");
  await cp(ADAPTIVE_HOOKS_FIXTURE, root, { recursive: true });
  const configPath = join(root, "skillset.yaml");
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8")).replace(
      "    - claude\n    - codex\n",
      `    - ${target}\n`
    ),
    "utf8"
  );
  return root;
}

async function allowUnsupportedStandardDestinations(root: string): Promise<void> {
  const configPath = join(root, "skillset.yaml");
  const config = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    config.replace("compile:\n", "compile:\n  unsupportedDestination: warn\n"),
    "utf8"
  );
}

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-hardening-");
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    await Bun.write(join(root, path), `${content.trimStart().trimEnd()}\n`);
  }
  return root;
}

async function exists(path: string): Promise<boolean> {
  return Bun.file(path).exists();
}
