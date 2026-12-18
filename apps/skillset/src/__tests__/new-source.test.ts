import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { scaffoldSourceUnit } from "../new-source";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

test("SET-584: new plugin previews, writes, receives a skill, and builds", async () => {
  const root = await createTestFixtureRoot("skillset-new-plugin-container-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const preview = await runSkillsetCli(
    "new",
    "plugin",
    "review-tools",
    "--root",
    root
  );
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain(
    "+ .skillset/plugins/review-tools/skillset.yaml"
  );
  expect(preview.stdout).toContain(
    "+ .skillset/plugins/review-tools/skills/.gitkeep"
  );
  expect(preview.stdout).toContain(
    "+ .skillset/plugins/review-tools/README.md"
  );
  expect(preview.stdout).toContain("write confirmation required");
  expect(preview.stdout).not.toContain("next:");
  expect(
    await fileExists(join(root, ".skillset/plugins/review-tools"))
  ).toBe(false);

  const written = await runSkillsetCli(
    "new",
    "plugin",
    "review-tools",
    "--root",
    root,
    "--yes"
  );
  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain("created plugin review-tools");
  expect(written.stdout).toContain("author the plugin description and README");
  expect(
    await readFile(
      join(root, ".skillset/plugins/review-tools/skillset.yaml"),
      "utf8"
    )
  ).toBe("skillset:\n  schema: 1\n  name: review-tools\n");
  expect(
    await readFile(
      join(root, ".skillset/plugins/review-tools/README.md"),
      "utf8"
    )
  ).toBe("# Review Tools\n");
  expect(
    await fileExists(
      join(root, ".skillset/plugins/review-tools/skills/.gitkeep")
    )
  ).toBe(true);

  const skill = await runSkillsetCli(
    "new",
    "skill",
    "Review Helper",
    "--in",
    "review-tools",
    "--root",
    root,
    "--yes"
  );
  expect(skill.exitCode).toBe(0);
  await expect(
    runSkillsetCli("build", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  await expect(runSkillsetCli("check", "--root", root)).resolves.toMatchObject({
    exitCode: 0,
  });
});

test("SET-584: new plugin rejects invalid identity, nesting, and collisions", async () => {
  const root = await createTestFixtureRoot("skillset-new-plugin-invalid-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const invalid = await runSkillsetCli(
    "new",
    "plugin",
    "Review Tools",
    "--root",
    root,
    "--yes"
  );
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stderr).toContain(
    'expected plugin id to be a lowercase slug, received "Review Tools"'
  );

  const nested = await runSkillsetCli(
    "new",
    "plugin",
    "review-tools",
    "--in",
    "parent",
    "--root",
    root,
    "--yes"
  );
  expect(nested.exitCode).toBe(2);
  expect(nested.stderr).toContain("a plugin container cannot nest inside another");

  await mkdir(join(root, ".skillset/plugins/review-tools"), { recursive: true });
  const collision = await runSkillsetCli(
    "new",
    "plugin",
    "review-tools",
    "--root",
    root,
    "--yes"
  );
  expect(collision.exitCode).toBe(1);
  expect(collision.stderr).toContain(
    "refusing to overwrite existing plugin container .skillset/plugins/review-tools"
  );
});

test("SET-165: new skill previews by default and writes ordinary repo source with confirmation", async () => {
  const root = await createTestFixtureRoot("skillset-new-ordinary-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });

  const preview = await runSkillsetCli("new", "skill", "Docs CLI Expert", "--root", root);
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain("+ .skillset/skills/docs-cli-expert/SKILL.md");
  expect(preview.stdout).toContain("write confirmation required");
  expect(await fileExists(join(root, ".skillset/skills/docs-cli-expert/SKILL.md"))).toBe(false);

  const written = await runSkillsetCli("new", "skill", "Docs CLI Expert", "--root", root, "--yes");
  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain("created skill docs-cli-expert");
  expect(written.stdout).toContain("author the description and body");
  expect(written.stdout).not.toContain("next: skillset build");

  const skill = await readFile(join(root, ".skillset/skills/docs-cli-expert/SKILL.md"), "utf8");
  expect(skill).toContain("name: docs-cli-expert");
  expect(skill).toContain('title: "Docs CLI Expert"');
  expect(skill).toBe('---\nname: docs-cli-expert\ntitle: "Docs CLI Expert"\n---\n');

  const jsonWritten = await runSkillsetCli("new", "skill", "JSON Skill", "--root", root, "--yes", "--json");
  expect(jsonWritten.exitCode).toBe(0);
  const jsonWrites = (JSON.parse(jsonWritten.stdout) as { data: { writes: unknown[] } }).data.writes;
  expect(jsonWrites).toEqual([".skillset/skills/json-skill/SKILL.md"]);
  expect(jsonWrites.every((path) => typeof path === "string")).toBe(true);

  await expect(runSkillsetCli("build", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });
  expect(await fileExists(join(root, ".agents/skills/docs-cli-expert/SKILL.md"))).toBe(true);
  const check = await runSkillsetCli("check", "--root", root);
  expect(check.exitCode).toBe(0);
});

test("SET-555: new skill --draft is plan-first and supports plugin containers", async () => {
  const root = await createTestFixtureRoot("skillset-new-draft-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  await expect(
    runSkillsetCli(
      "new",
      "plugin",
      "review-tools",
      "--root",
      root,
      "--yes"
    )
  ).resolves.toMatchObject({ exitCode: 0 });

  const preview = await runSkillsetCli(
    "new",
    "skill",
    "Future Review",
    "--draft",
    "--in",
    "review-tools",
    "--root",
    root
  );
  const path = join(
    root,
    ".skillset/plugins/review-tools/skills/_drafts/future-review/SKILL.md"
  );
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain(
    "+ .skillset/plugins/review-tools/skills/_drafts/future-review/SKILL.md"
  );
  expect(await fileExists(path)).toBe(false);

  const written = await runSkillsetCli(
    "new",
    "skill",
    "Future Review",
    "--draft",
    "--in",
    "review-tools",
    "--root",
    root,
    "--yes"
  );
  expect(written.exitCode).toBe(0);
  expect(await readFile(path, "utf8")).toBe('---\nname: future-review\ntitle: "Future Review"\n---\n');

  const standalone = await runSkillsetCli(
    "new", "skill", "Local Review", "--draft", "--root", root, "--yes"
  );
  expect(standalone.exitCode).toBe(0);
  expect(standalone.stdout).toContain("author the description and body");
  await expect(
    runSkillsetCli("build", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  expect(
    await fileExists(join(root, ".agents/skills/draft-local-review/SKILL.md"))
  ).toBe(true);

  const invalid = await runSkillsetCli(
    "new",
    "rule",
    "Wrong Draft",
    "--draft",
    "--root",
    root
  );
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stderr).toContain(
    "new rule does not support --draft"
  );
});

test("SET-408: new skill rejects ids outside the Agent Skills naming contract", async () => {
  const root = await createTestFixtureRoot("skillset-new-standard-name-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  for (const args of [
    ["--id", "bad--name", "--name", "Bad Name"],
    ["a".repeat(65)],
  ]) {
    const result = await runSkillsetCli(
      "new",
      "skill",
      ...args,
      "--root",
      root,
      "--yes"
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      "satisfy Agent Skills naming (1-64 lowercase letters, digits, and single hyphens)"
    );
  }

  expect(await fileExists(join(root, ".skillset/skills/bad--name"))).toBe(
    false
  );
  expect(
    await fileExists(join(root, ".skillset/skills", "a".repeat(65)))
  ).toBe(false);
});

test("SET-464: new guidance preserves the selected workspace root", async () => {
  const caller = await createTestFixtureRoot("skillset-new-caller-");
  const root = join(
    await createTestFixtureRoot("skillset-new-guidance-"),
    "target's workspace"
  );
  await mkdir(root, { recursive: true });
  await expect(
    runSkillsetCliIn(caller, "init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const report = await scaffoldSourceUnit(root, {
    kind: "skill",
    name: "API Root Probe",
    write: false,
  });
  expect(report.rootPath).toBe(root);
  expect(report.files).toEqual([
    {
      operation: "create",
      path: ".skillset/skills/api-root-probe/SKILL.md",
    },
  ]);

  const written = await runSkillsetCliIn(
    caller,
    "new",
    "skill",
    "Root Guidance",
    "--root",
    root,
    "--yes"
  );
  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain(`next: in ${root}, author the description and body`);
  expect(written.stdout).not.toContain("next: skillset build");

  const local = await runSkillsetCliIn(root, "new", "skill", "Local Guidance", "--yes");
  expect(local.exitCode).toBe(0);
  expect(local.stdout).toContain(`next: in ${root}, author the description and body`);
  expect(local.stdout).not.toContain("next: skillset build");
});

test("SET-165: new skill separates stable id and display name in dedicated source repos", async () => {
  const parent = await createTestFixtureRoot("skillset-new-dedicated-");
  await expect(runSkillsetCli("create", "team-loadout", "--root", parent, "--yes")).resolves.toMatchObject({
    exitCode: 0,
  });
  const root = join(parent, "team-loadout");

  const written = await runSkillsetCli(
    "new",
    "skill",
    "--id",
    "docs-cli",
    "--name",
    "Docs CLI: Expert",
    "--preset",
    "support,evals",
    "--root",
    root,
    "--yes"
  );
  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain("+ .skillset/skills/docs-cli/SKILL.md");
  expect(written.stdout).toContain("+ .skillset/skills/docs-cli/references/.gitkeep");
  expect(written.stdout).toContain("+ .skillset/skills/docs-cli/assets/.gitkeep");
  expect(written.stdout).toContain("+ .skillset/skills/docs-cli/scripts/.gitkeep");
  expect(written.stdout).toContain("+ .skillset/skills/docs-cli/evals/evals.json");

  const skill = await readFile(join(root, ".skillset/skills/docs-cli/SKILL.md"), "utf8");
  expect(skill).toContain("name: docs-cli");
  expect(skill).toContain('title: "Docs CLI: Expert"');
  expect(await fileExists(join(root, ".skillset/skills/docs-cli/SKILL.md"))).toBe(true);
  expect(await readFile(join(root, ".skillset/skills/docs-cli/evals/evals.json"), "utf8")).toBe(
    "{\n  \"skill_name\": \"docs-cli\",\n  \"evals\": []\n}\n"
  );

  const check = await runSkillsetCli("check", "--root", root);
  expect(check.exitCode).toBe(1);
  expect(check.stdout).toBe(
    "skillset: no output baseline — run skillset build --yes\n"
  );
});

test("SET-165: new skill can place source inside an existing plugin container", async () => {
  const root = await createTestFixtureRoot("skillset-new-plugin-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });
  await mkdir(join(root, ".skillset/plugins/acme-tools"), { recursive: true });
  await Bun.write(join(root, ".skillset/plugins/acme-tools/skillset.yaml"), "skillset:\n  name: acme-tools\n");

  const written = await runSkillsetCli(
    "new",
    "skill",
    "Docs CLI Expert",
    "--in",
    "acme-tools",
    "--root",
    root,
    "--yes"
  );

  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain("+ .skillset/plugins/acme-tools/skills/docs-cli-expert/SKILL.md");
  expect(await fileExists(join(root, ".skillset/plugins/acme-tools/skills/docs-cli-expert/SKILL.md"))).toBe(true);
});

test("SET-309: new rule previews and writes canonical workspace source", async () => {
  const root = await createTestFixtureRoot("skillset-new-instruction-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const preview = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--root",
    root
  );
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain("+ .skillset/rules/review-guidance.md");
  expect(preview.stdout).toContain("write confirmation required");
  expect(
    await fileExists(join(root, ".skillset/rules/review-guidance.md"))
  ).toBe(false);

  const written = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--root",
    root,
    "--yes",
    "--json"
  );
  expect(written.exitCode).toBe(0);
  const result = JSON.parse(written.stdout);
  expect(result.data.writes).toEqual([".skillset/rules/review-guidance.md"]);
  expect(
    await readFile(join(root, ".skillset/rules/review-guidance.md"), "utf8")
  ).toBe("---\n---\n");

  await expect(
    runSkillsetCli("build", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  expect(
    await readFile(join(root, ".claude/rules/review-guidance.md"), "utf8")
  ).toBe("\n");
  await expect(runSkillsetCli("check", "--root", root)).resolves.toMatchObject({
    exitCode: 0,
  });
});

test("SET-882: native mode refuses unscoped rule scaffolds before writing", async () => {
  const root = await createTestFixtureRoot("skillset-new-rule-native-");
  await Bun.write(join(root, "AGENTS.md"), "# Team guidance\n");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const refused = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--root",
    root,
    "--yes"
  );
  expect(refused.exitCode).toBe(2);
  expect(refused.stderr).toContain("native mode keeps workspace guidance in root AGENTS.md");
  expect(
    await fileExists(join(root, ".skillset/rules/review-guidance.md"))
  ).toBe(false);

  await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
  await Bun.write(
    join(root, ".skillset/plugins/acme/skillset.yaml"),
    "skillset:\n  name: acme\n"
  );
  const plugin = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--in",
    "acme",
    "--root",
    root,
    "--yes"
  );
  expect(plugin.exitCode).toBe(0);
  await expect(
    runSkillsetCli("build", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("# Team guidance\n");
});

test("SET-309: new rule supports plugin placement and collision safety", async () => {
  const root = await createTestFixtureRoot("skillset-new-instruction-plugin-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
  await Bun.write(
    join(root, ".skillset/plugins/acme/skillset.yaml"),
    "skillset:\n  name: acme\n"
  );

  const written = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--in",
    "acme",
    "--root",
    root,
    "--yes"
  );
  expect(written.exitCode).toBe(0);
  expect(written.stdout).toContain(
    "+ .skillset/plugins/acme/rules/review-guidance.md"
  );

  const collision = await runSkillsetCli(
    "new",
    "rule",
    "Review Guidance",
    "--in",
    "acme",
    "--root",
    root,
    "--yes"
  );
  expect(collision.exitCode).toBe(1);
  expect(collision.stderr).toContain(
    "refusing to overwrite existing source file"
  );

  const preset = await runSkillsetCli(
    "new",
    "rule",
    "Other Guidance",
    "--preset",
    "minimal",
    "--root",
    root
  );
  expect(preset.exitCode).toBe(2);
  expect(preset.stderr).toContain(
    "new rule does not support --preset"
  );
});

test("SET-310: new hook previews and writes a schema-valid attached adaptive unit", async () => {
  const root = await createTestFixtureRoot("skillset-new-hook-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  const workspaceConfigPath = join(root, "skillset.yaml");
  await Bun.write(
    workspaceConfigPath,
    (await readFile(workspaceConfigPath, "utf8")).replace(
      "compile:\n  targets:\n    - claude\n    - codex\n    - cursor\n",
      "compile:\n  targets: [codex]\n  unsupportedDestination: warn\n"
    )
  );
  await mkdir(join(root, ".skillset/plugins/guard"), { recursive: true });
  const configPath = join(root, ".skillset/plugins/guard/skillset.yaml");
  await Bun.write(configPath, "skillset:\n  name: guard\n");

  const args = [
    "new",
    "hook",
    "Shell Policy",
    "--event",
    "PreToolUse",
    "--command",
    "echo checking shell",
    "--attach",
    "plugin:guard",
    "--root",
    root,
  ] as const;
  const preview = await runSkillsetCli(...args);
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain("+ .skillset/plugins/guard/hooks/shell-policy.json");
  expect(preview.stdout).toContain("~ .skillset/plugins/guard/skillset.yaml");
  expect(await fileExists(join(root, ".skillset/plugins/guard/hooks/shell-policy.json"))).toBe(false);
  expect(await readFile(configPath, "utf8")).toBe("skillset:\n  name: guard\n");

  const written = await runSkillsetCli(...args, "--yes", "--json");
  expect(written.exitCode).toBe(0);
  expect(JSON.parse(written.stdout).data.writes).toEqual([
    ".skillset/plugins/guard/hooks/shell-policy.json",
    ".skillset/plugins/guard/skillset.yaml",
  ]);
  expect(JSON.parse(await readFile(
    join(root, ".skillset/plugins/guard/hooks/shell-policy.json"),
    "utf8"
  ))).toEqual({
    description: "Shell Policy",
    events: ["PreToolUse"],
    name: "shell-policy",
    run: { command: "echo checking shell" },
  });
  expect(await readFile(configPath, "utf8")).toContain("auto:\n    - shell-policy");

  await mkdir(join(root, ".skillset/plugins/guard/scripts"), {
    recursive: true,
  });
  await Bun.write(
    join(root, ".skillset/plugins/guard/scripts/check.sh"),
    "#!/usr/bin/env sh\necho check\n"
  );
  const scriptHook = await runSkillsetCli(
    "new",
    "hook",
    "Script Policy",
    "--event",
    "SessionStart",
    "--script",
    "{{scripts.dir}}/check.sh",
    "--attach",
    "plugin:guard",
    "--root",
    root,
    "--yes"
  );
  expect(scriptHook.exitCode).toBe(0);
  expect(scriptHook.stdout).toContain("review the explicit events, action, and attachment");
  expect(
    JSON.parse(
      await readFile(
        join(root, ".skillset/plugins/guard/hooks/script-policy.json"),
        "utf8"
      )
    ).run
  ).toEqual({ script: "{{scripts.dir}}/check.sh" });

  await expect(runSkillsetCli("build", "--root", root, "--yes")).resolves.toMatchObject({
    exitCode: 0,
  });
  expect(
    await fileExists(join(root, "plugins/guard/hooks/hooks.json"))
  ).toBe(true);
  await expect(runSkillsetCli("check", "--root", root)).resolves.toMatchObject({
    exitCode: 0,
  });
});

test("SET-310: new hook rejects invalid intent, incompatible scopes, and collisions before writes", async () => {
  const root = await createTestFixtureRoot("skillset-new-hook-invalid-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });
  await mkdir(join(root, ".skillset/plugins/guard/skills/writer"), { recursive: true });
  await Bun.write(
    join(root, ".skillset/plugins/guard/skillset.yaml"),
    "skillset:\n  name: guard\n"
  );
  await Bun.write(
    join(root, ".skillset/plugins/guard/skills/writer/SKILL.md"),
    "---\nname: writer\ndescription: Writer.\n---\n\nBody.\n"
  );
  await mkdir(join(root, ".skillset/subagents"), { recursive: true });
  await Bun.write(
    join(root, ".skillset/subagents/reviewer.md"),
    "---\nname: reviewer\ndescription: Reviewer.\n---\n\nReview changes.\n"
  );

  const incomplete = await runSkillsetCli(
    "new", "hook", "Missing Action", "--event", "PreToolUse",
    "--attach", "plugin:guard", "--root", root, "--yes"
  );
  expect(incomplete.exitCode).toBe(2);
  expect(incomplete.stderr).toContain("requires exactly one of --command or --script");

  const invalid = await runSkillsetCli(
    "new", "hook", "Bad Event", "--event", "NotAnEvent", "--command", "true",
    "--attach", "plugin:guard", "--root", root, "--yes"
  );
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stderr).toContain("unknown adaptive hook event NotAnEvent");

  const missingScript = await runSkillsetCli(
    "new", "hook", "Script Policy", "--event", "PreToolUse",
    "--script", "{{scripts.dir}}/missing.sh",
    "--attach", "plugin:guard", "--root", root, "--yes"
  );
  expect(missingScript.exitCode).toBe(1);
  expect(missingScript.stderr).toContain("does not resolve to an existing source file");

  const incompatible = await runSkillsetCli(
    "new", "hook", "Skill Policy", "--event", "PreToolUse", "--command", "true",
    "--provider", "codex", "--attach", "plugin.guard.skill:writer", "--root", root, "--yes"
  );
  expect(incompatible.exitCode).toBe(1);
  expect(incompatible.stderr).toContain("no faithful skill-local hook destination");

  const unsupportedFrontmatterEvent = await runSkillsetCli(
    "new", "hook", "Workspace Policy", "--event", "WorkspaceOpen", "--command", "true",
    "--attach", "plugin.guard.skill:writer", "--root", root, "--yes"
  );
  expect(unsupportedFrontmatterEvent.exitCode).toBe(1);
  expect(unsupportedFrontmatterEvent.stderr).toContain(
    "Claude does not support adaptive hook event WorkspaceOpen"
  );

  const lateGuard = await runSkillsetCli(
    "new", "hook", "Late Guard", "--event", "PreSkillShellCommand", "--command", "true",
    "--attach", "plugin.guard.skill:writer", "--root", root, "--yes"
  );
  expect(lateGuard.exitCode).toBe(1);
  expect(lateGuard.stderr).toContain("Attach it at plugin scope or define it in Claude settings");
  expect(await fileExists(join(root, ".skillset/plugins/guard/skills/writer/hooks/late-guard.json"))).toBe(false);

  const forkedGuard = await runSkillsetCli(
    "new", "hook", "Forked Guard", "--event", "PreSkillShellCommand", "--command", "true",
    "--attach", "agent:reviewer", "--root", root, "--yes"
  );
  expect(forkedGuard.exitCode).toBe(1);
  expect(forkedGuard.stderr).toContain("project-agent scope");
  expect(forkedGuard.stderr).toContain("Attach it at plugin scope or define it in Claude settings");
  expect(await fileExists(join(root, ".skillset/subagents/reviewer/hooks/forked-guard.json"))).toBe(false);

  const unsupportedFrontmatterScript = await runSkillsetCli(
    "new", "hook", "Scripted Skill Policy", "--event", "PreToolUse",
    "--script", "{{scripts.dir}}/check.sh", "--attach", "plugin.guard.skill:writer",
    "--root", root, "--yes"
  );
  expect(unsupportedFrontmatterScript.exitCode).toBe(1);
  expect(unsupportedFrontmatterScript.stderr).toContain(
    "frontmatter hook rendering does not have stable runtime path proof"
  );

  const validArgs = [
    "new", "hook", "Shell Policy", "--event", "PreToolUse", "--command", "true",
    "--attach", "plugin:guard", "--root", root, "--yes",
  ] as const;
  expect((await runSkillsetCli(...validArgs)).exitCode).toBe(0);
  const collision = await runSkillsetCli(...validArgs);
  expect(collision.exitCode).toBe(1);
  expect(collision.stderr).toContain("hook attachment shell-policy already exists");
  expect(await fileExists(join(root, ".skillset/plugins/guard/hooks/missing-action.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/guard/hooks/bad-event.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/guard/hooks/script-policy.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/guard/skills/writer/hooks/skill-policy.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/guard/skills/writer/hooks/workspace-policy.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/guard/skills/writer/hooks/scripted-skill-policy.json"))).toBe(false);
});

test("SET-678: invalid hook events precede attachment lookup without writes", async () => {
  const root = await createTestFixtureRoot("skillset-hook-event-precedence-");
  expect((await runSkillsetCli("init", "--root", root, "--yes")).exitCode).toBe(0);
  const configPath = join(root, "skillset.yaml");
  const before = await readFile(configPath, "utf8");
  for (const json of [false, true]) {
    for (const events of [["NotAnEvent"], ["PreToolUse", "NotAnEvent", "AlsoInvalid"]]) {
      const result = await runSkillsetCli(
        "new", "hook", "Invalid Event",
        ...events.flatMap((event) => ["--event", event]),
        "--command", "true", "--attach", "plugin:missing", "--root", root,
        "--yes", ...(json ? ["--json"] : [])
      );
      expect(result.exitCode).toBe(2);
      const message = `unknown adaptive hook event ${events.filter((event) => event !== "PreToolUse").join(", ")}`;
      if (json) {
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toMatchObject({
          exitCode: 2,
          diagnostics: [expect.objectContaining({ code: "cli.usage", message: expect.stringContaining(message) })],
        });
      } else {
        expect(result.stderr).toContain(message);
        expect(result.stderr).toContain("skillset lookup hooks --events");
      }
    }
    const valid = await runSkillsetCli(
      "new", "hook", "Valid Event", "--event", "PreToolUse", "--command", "true",
      "--attach", "plugin:missing", "--root", root, "--yes", ...(json ? ["--json"] : [])
    );
    expect(valid.exitCode).toBe(1);
    expect(json ? valid.stdout : valid.stderr).toContain("hook attachment source unit plugin:missing was not found");
  }
  expect(await readFile(configPath, "utf8")).toBe(before);
  expect(await fileExists(join(root, ".skillset/plugins/missing/hooks/invalid-event.json"))).toBe(false);
  expect(await fileExists(join(root, ".skillset/plugins/missing/hooks/valid-event.json"))).toBe(false);
});

test("SET-310: non-hook source kinds reject hook-only flags", async () => {
  const root = await createTestFixtureRoot("skillset-new-non-hook-options-");
  await expect(
    runSkillsetCli("init", "--root", root, "--yes")
  ).resolves.toMatchObject({ exitCode: 0 });

  const result = await runSkillsetCli(
    "new",
    "skill",
    "Demo",
    "--event",
    "PreToolUse",
    "--command",
    "true",
    "--script",
    "check.sh",
    "--attach",
    "skill:other",
    "--provider",
    "claude",
    "--root",
    root,
    "--yes"
  );

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(
    "new skill does not support hook options: --attach, --command, --event, --provider, --script"
  );
  expect(await fileExists(join(root, ".skillset/skills/demo/SKILL.md"))).toBe(
    false
  );
});

test("SET-165: new refuses collisions and missing plugin containers", async () => {
  const root = await createTestFixtureRoot("skillset-new-collision-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });
  await expect(runSkillsetCli("new", "skill", "Docs CLI Expert", "--root", root, "--yes")).resolves.toMatchObject({
    exitCode: 0,
  });

  const collision = await runSkillsetCli("new", "skill", "Docs CLI Expert", "--root", root, "--yes");
  expect(collision.exitCode).toBe(1);
  expect(collision.stderr).toContain("refusing to overwrite existing source file");

  const malformedContainer = await runSkillsetCli("new", "skill", "Other Skill", "--in", "Bad_In", "--root", root);
  expect(malformedContainer.exitCode).toBe(2);
  expect(malformedContainer.stderr).toContain('expected new --in container to be a lowercase slug, received "Bad_In"');

  const missingContainer = await runSkillsetCli("new", "skill", "Other Skill", "--in", "missing", "--root", root);
  expect(missingContainer.exitCode).toBe(1);
  expect(missingContainer.stderr).toContain("new --in container does not exist or has no skillset.yaml");

  await mkdir(join(root, ".skillset/plugins/empty"), { recursive: true });
  const manifestlessContainer = await runSkillsetCli(
    "new",
    "skill",
    "Other Skill",
    "--in",
    "empty",
    "--root",
    root
  );
  expect(manifestlessContainer.exitCode).toBe(1);
  expect(manifestlessContainer.stderr).toContain("new --in container does not exist or has no skillset.yaml");
});

test("SET-165/310: new supports project agents and requires complete hook intent", async () => {
  const root = await createTestFixtureRoot("skillset-new-agent-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });

  const agent = await runSkillsetCli("new", "agent", "Release Reviewer", "--root", root, "--yes");
  expect(agent.exitCode).toBe(0);
  expect(agent.stdout).toContain("+ .skillset/subagents/release-reviewer.md");
  const source = await readFile(join(root, ".skillset/subagents/release-reviewer.md"), "utf8");
  expect(source).toContain("name: release-reviewer");
  expect(source).toBe('---\nname: release-reviewer\n---\n');
  const incomplete = await runSkillsetCli("build", "--root", root);
  expect(incomplete.exitCode).toBe(1);
  expect(incomplete.stderr).toContain("description");
  const path = join(root, ".skillset/subagents/release-reviewer.md");
  const described = "---\nname: release-reviewer\ndescription: Review release evidence before publication.\n---\n";
  await Bun.write(path, described);
  const withoutBody = await runSkillsetCli("build", "--root", root);
  expect(withoutBody.exitCode).toBe(1);
  expect(withoutBody.stderr).toContain("requires a Markdown body");
  await Bun.write(path, `${described}\nCompare the release notes with the recorded verification results.\n`);
  expect((await runSkillsetCli("build", "--root", root)).exitCode).toBe(0);

  const hook = await runSkillsetCli("new", "hook", "source-change-guard", "--root", root);
  expect(hook.exitCode).toBe(2);
  expect(hook.stderr).toContain("new hook requires --event");
});

test("SET-695: new hook without --attach writes a shared hook definition into .skillset/hooks", async () => {
  const root = await createTestFixtureRoot("skillset-new-root-hook-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });
  const rulesPath = join(root, ".skillset/RULES.md");
  const rules = await readFile(rulesPath, "utf8");

  const written = await runSkillsetCli(
    "new", "hook", "Session Banner", "--event", "SessionStart", "--command", "echo hello",
    "--root", root, "--yes", "--json"
  );
  expect(written.exitCode).toBe(0);
  expect(JSON.parse(written.stdout).data.writes).toEqual([".skillset/hooks/session-banner.json"]);
  expect(JSON.parse(await readFile(join(root, ".skillset/hooks/session-banner.json"), "utf8"))).toMatchObject({
    events: ["SessionStart"],
    name: "session-banner",
    run: { command: "echo hello" },
  });
  expect(await readFile(rulesPath, "utf8")).toBe(rules);


  const preview = await runSkillsetCli(
    "new", "hook", "Second Banner", "--event", "SessionStart", "--command", "echo again", "--root", root
  );
  expect(preview.exitCode).toBe(0);
  expect(preview.stdout).toContain("+ .skillset/hooks/second-banner.json");
  expect(preview.stdout).toContain("attach: list second-banner under hooks.auto");
});

const journalPath = ".skillset/plugins/journal";
const noteReviewerPath = ".skillset/subagents/note-reviewer.md";
const noteReviewerScaffold = "---\nname: note-reviewer\n---\n";

test.each([
  {
    args: ["skill", "Note Review", "--in", "journal"],
    path: `${journalPath}/skills/note-review/SKILL.md`,
  },
  {
    args: ["rule", "--id", "note-rule", "--name", "Note Rule", "--in", "journal"],
    path: `${journalPath}/rules/note-rule.md`,
  },
  {
    args: ["hook", "Session Banner", "--event", "SessionStart", "--command", "echo hello"],
    path: ".skillset/hooks/session-banner.json",
  },
])("new $path does not require an unrelated agent to be finished", async ({ args, path }) => {
  const root = await workspaceWithUnfinishedAgent();
  const before = await workspaceFiles(root);
  const result = await runSkillsetCli("new", ...args, "--root", root, "--yes", "--json");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).data.writes).toEqual([path]);
  const after = await workspaceFiles(root);
  expect(after.get(path)).toBeDefined();
  after.delete(path);
  expect(after).toEqual(before);
});

test("new hook still validates the selected owner and explicit provider before writing", async () => {
  const root = await workspaceWithUnfinishedAgent();
  const skillPath = `${journalPath}/skills/writer/SKILL.md`;
  await Bun.write(
    join(root, skillPath),
    "---\nname: writer\ndescription: Write notes.\n---\n\nWrite a short journal entry.\n"
  );
  const createHook = (owner: string, provider: string, ...flags: string[]) => runSkillsetCli(
    "new", "hook", "Note Policy", "--event", "PreToolUse", "--command", "echo hello",
    "--attach", owner, "--provider", provider, "--root", root, "--yes", ...flags
  );
  const before = await workspaceFiles(root);
  await expect(createHook("agent:note-reviewer", "claude")).resolves.toMatchObject({
    exitCode: 1,
    stderr: expect.stringContaining("agent description is required"),
  });
  await expect(createHook("plugin:missing", "claude")).resolves.toMatchObject({
    exitCode: 1,
    stderr: expect.stringContaining("hook attachment source unit plugin:missing was not found"),
  });
  await expect(createHook("plugin.journal.skill:writer", "codex")).resolves.toMatchObject({
    exitCode: 1,
    stderr: expect.stringContaining("no faithful skill-local hook destination"),
  });
  expect(await workspaceFiles(root)).toEqual(before);

  const pluginManifest = `${journalPath}/skillset.yaml`;
  const hookPath = `${journalPath}/hooks/note-policy.json`;
  const result = await createHook("plugin:journal", "claude", "--json");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).data.writes).toEqual([hookPath, pluginManifest]);
  const after = await workspaceFiles(root);
  expect(JSON.parse(after.get(hookPath)!)).toMatchObject({ providers: ["claude"] });
  expect(after.get(pluginManifest)).toContain("    - note-policy");
  after.delete(hookPath);
  after.delete(pluginManifest);
  before.delete(pluginManifest);
  expect(after).toEqual(before);
});

async function workspaceWithUnfinishedAgent(): Promise<string> {
  const root = await createTestFixtureRoot("skillset-new-unfinished-agent-");
  await expect(runSkillsetCli("init", "--root", root, "--yes", "--targets", "claude"))
    .resolves.toMatchObject({ exitCode: 0 });
  await expect(runSkillsetCli("new", "plugin", "journal", "--root", root, "--yes"))
    .resolves.toMatchObject({ exitCode: 0 });
  await expect(runSkillsetCli(
    "new", "agent", "--id", "note-reviewer", "--name", "Note Reviewer", "--root", root, "--yes"
  )).resolves.toMatchObject({ exitCode: 0 });
  expect(await readFile(join(root, noteReviewerPath), "utf8")).toBe(noteReviewerScaffold);
  return root;
}

async function workspaceFiles(root: string): Promise<Map<string, string>> {
  const paths = [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })].sort();
  return new Map(await Promise.all(
    paths.map(async (path) => [path, await readFile(join(root, path), "utf8")] as const)
  ));
}

test("SET-165: new rejects import-only flags", async () => {
  const root = await createTestFixtureRoot("skillset-new-flags-");
  await expect(runSkillsetCli("init", "--root", root, "--yes")).resolves.toMatchObject({ exitCode: 0 });

  const kind = await runSkillsetCli("new", "skill", "Flag Probe", "--kind", "plugin", "--root", root);
  expect(kind.exitCode).toBe(2);
  expect(kind.stderr).toContain("--kind is only supported with import");

  const from = await runSkillsetCli("new", "skill", "Flag Probe", "--from", "codex", "--root", root);
  expect(from.exitCode).toBe(2);
  expect(from.stderr).toContain("--from is only supported with import");
});

test("SET-165: new requires an initialized workspace", async () => {
  const root = await createTestFixtureRoot("skillset-new-uninitialized-");

  const result = await runSkillsetCli("new", "skill", "Fresh Skill", "--root", root, "--yes");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("new requires an initialized Skillset workspace");
  expect(result.stderr).toContain("skillset init --yes");
  expect(await fileExists(join(root, ".skillset/skills/fresh-skill/SKILL.md"))).toBe(false);
});

async function runSkillsetCli(...args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
  return runSkillsetCliIn(process.cwd(), ...args);
}

async function runSkillsetCliIn(cwd: string, ...args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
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

async function fileExists(path: string): Promise<boolean> {
  return Bun.file(path).exists();
}
