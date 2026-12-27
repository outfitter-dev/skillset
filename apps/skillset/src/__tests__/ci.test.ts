import { describe, expect, test } from "bun:test";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { parseYamlRecord } from "@skillset/core/internal/yaml";
import { buildSkillset, checkSkillsetSourceReadiness, classifySkillsetOutputState, createOperationalPathContext, resolveOperationalPath } from "@skillset/core";
import { CI_REPORT_MARKER, CI_WORKFLOW_PATH, ciSkillset, renderCiReportMarkdown, renderCiWorkflow } from "../ci";
import { renderReverseReportMarkdown } from "../check-reverse";
import { reconcileManagedPath } from "../reconcile";
import { createSkillset, initSkillset } from "../setup";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
  runTestGit,
} from "../../../../scripts/test-helpers/git-remote";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const DEMO_FIXTURE: Record<string, string> = {
  "skillset.yaml": `
skillset:
  name: ci-root
claude: true
codex: false
cursor: false
`,
  ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo.
---

Body.
`,
};

const GENERATED_SKILL = ".claude/skills/demo/SKILL.md";

const COMPILER_PACKAGE_FIXTURE: Record<string, string> = {
  ...DEMO_FIXTURE,
  ".changeset/config.json": JSON.stringify({
    access: "public",
    baseBranch: "main",
    changelog: false,
    commit: false,
    fixed: [["skillset"]],
    ignore: [],
    linked: [],
    privatePackages: { tag: false, version: false },
    updateInternalDependencies: "patch",
  }),
  "apps/skillset/package.json": JSON.stringify({
    name: "skillset",
    version: "0.0.0",
  }),
  "package.json": JSON.stringify({
    name: "skillset-workspace",
    private: true,
    workspaces: ["apps/*"],
  }),
};

const README_ONLY_WORKSPACES: ReadonlyArray<{
  readonly files: Readonly<Record<string, string>>;
  readonly name: string;
}> = [
  {
    name: "skills-only",
    files: {
      ...DEMO_FIXTURE,
      "README.md": "# Skills workspace",
      "package.json": JSON.stringify({ name: "skills-workspace", private: true }),
    },
  },
  {
    name: "named-plugin-output",
    files: {
      "README.md": "# Named plugin workspace",
      "package.json": JSON.stringify({ name: "named-plugin-workspace", private: true }),
      "skillset.yaml": `
skillset:
  name: named-plugin-root
claude: true
codex: false
cursor: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/skills/helper/SKILL.md": `
---
name: helper
description: Demo plugin helper.
---

Plugin helper body.
`,
    },
  },
  {
    name: "mixed-authored-generated-root-package",
    files: {
      ...DEMO_FIXTURE,
      "README.md": "# Mixed package workspace",
      "package.json": JSON.stringify({
        files: [".claude/skills"],
        name: "mixed-skill-package",
        version: "1.0.0",
      }),
    },
  },
];

test("ci passes on a built fixture with no source changes", async () => {
  const root = await builtFixture();

  const report = await ciSkillset(root, { since: "HEAD" });

  expect(report.ok).toBe(true);
  expect(report.lintIssues).toEqual([]);
  expect(report.changeIssues).toEqual([]);
  expect(report.fixedPaths).toEqual([]);
  expect(report.buildError).toBeUndefined();
  expect(report.changeError).toBeUndefined();
  expect(renderCiReportMarkdown(report)).toContain("All checks passed");
});

test("ci preserves the reusable Core source-readiness facts", async () => {
  const root = await builtFixture();
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  await writeFile(
    sourcePath,
    `${await readFile(sourcePath, "utf8").then((text) => text.trimEnd())}\n\nUpdated source body.\n`
  );

  const core = await checkSkillsetSourceReadiness(root);
  const report = await ciSkillset(root);

  expect(report.buildError).toBeUndefined();
  expect(report.drift).toEqual(core.data.drift);
  expect(report.lintIssues).toEqual(core.data.checks.lint.issues);
  expect(report.outputDiagnostics).toEqual(core.data.outputDiagnostics);
  expect(report.outputEditedPaths).toEqual(
    core.data.checks.managedOutputs.failures
  );
  expect(report.warnings).toEqual(core.data.warnings);
});

test("ci reports generated drift without writing when fix is off", async () => {
  const root = await builtFixture();
  const generatedPath = join(root, GENERATED_SKILL);
  const edited = `${await readFile(generatedPath, "utf8")}\nhand edit\n`;
  await writeFile(generatedPath, edited);

  const report = await ciSkillset(root, { since: "HEAD" });

  expect(report.ok).toBe(false);
  expect(report.drift.changed).toEqual([GENERATED_SKILL]);
  expect(report.fixedPaths).toEqual([]);
  expect(report.sourceSuggestions?.[0]?.status).toBe("suggestible");
  expect(report.sourceSuggestions?.[0]?.sourcePath).toBe(".skillset/skills/demo/SKILL.md");
  expect(await readFile(generatedPath, "utf8")).toBe(edited);
  const markdown = renderCiReportMarkdown(report);
  expect(markdown).toContain("### Stale generated output");
  expect(markdown).toContain("### Reconciliation");
  expect(markdown).toContain("Generated Markdown body can be moved back to the source file");
  expect(markdown).toContain("### Recovery guidance");
  expect(markdown).toContain("`skillset reconcile .claude/skills/demo/SKILL.md`");
});

test("ci does not recommend output reconciliation that reconcile would refuse", async () => {
  const root = await fixture({
    ...DEMO_FIXTURE,
    ".skillset/skills/other/SKILL.md": `
---
name: other
description: Other.
---

Other body.
`,
  });
  await commitFixture(root);
  await buildSkillset(root);
  const otherPath = ".claude/skills/other/SKILL.md";
  await writeFile(join(root, GENERATED_SKILL), "---\nname: demo\n---\n\nDemo output edit.\n");
  await writeFile(join(root, otherPath), "---\nname: other\n---\n\nOther output edit.\n");

  const report = await ciSkillset(root, { since: "HEAD" });

  expect(report.sourceSuggestions).toHaveLength(2);
  expect(report.sourceSuggestions?.every((suggestion) => suggestion.status === "refused")).toBe(true);
  expect(report.sourceSuggestions?.every((suggestion) =>
    suggestion.message.includes("unrelated generated drift exists")
  )).toBe(true);
  expect(report.sourceSuggestions?.every((suggestion) => suggestion.nextSteps.length === 0)).toBe(true);
  expect(report.recovery?.every((item) => item.action !== "reconcile")).toBe(true);
  // SET-618: edits that only block each other's reconciliation are one
  // mechanically rebuildable set, not a manual-review deadlock.
  expect(report.recovery).toEqual([
    expect.objectContaining({
      action: "rebuild-generated-output",
      commands: ["skillset build", "skillset build --yes"],
    }),
  ]);
  expect(JSON.stringify(report.recovery)).not.toContain("cannot be rebuilt mechanically");
  const markdown = renderCiReportMarkdown(report);
  expect(markdown).not.toContain("--use source");
  expect(markdown).not.toContain("--use output");

  const json = await runSkillsetCli("check", "--root", root, "--json");
  expect(json.exitCode).toBe(1);
  expect(json.stdout).not.toContain("--use source");
  expect(json.stdout).not.toContain("--use output");
});

test("SET-618: ci names a formatter and offers a rebuild for layout-only generated drift", async () => {
  const root = await fixture({
    ...DEMO_FIXTURE,
    ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo.
---

A paragraph long enough that a repository formatter would rewrap it.
`,
    ".skillset/skills/demo/assets/schema.json": '{"type":"object","required":["a"]}\n',
  });
  await commitFixture(root);
  await buildSkillset(root);
  const generatedPath = join(root, GENERATED_SKILL);
  const formatted = (await readFile(generatedPath, "utf8")).replace("formatter would", "formatter\nwould");
  await writeFile(generatedPath, formatted);
  await writeFile(
    join(root, ".claude/skills/demo/assets/schema.json"),
    '{\n  "type": "object",\n  "required": ["a"]\n}\n'
  );

  const report = await ciSkillset(root, { since: "HEAD" });

  expect(report.ok).toBe(false);
  expect(report.recovery).toEqual([
    expect.objectContaining({
      action: "rebuild-generated-output",
      commands: ["skillset build", "skillset build --yes"],
    }),
  ]);
  expect(report.recovery?.[0]?.reason).toContain("only in whitespace or layout");
  expect(report.recovery?.[0]?.reason).toContain("formatter");
  expect(await readFile(generatedPath, "utf8")).toBe(formatted);
});

test("check JSON promotes readiness failures to envelope diagnostics", async () => {
  const root = await builtFixture();
  await writeFile(join(root, GENERATED_SKILL), "stale\n");

  const result = await runSkillsetCli("check", "--root", root, "--json");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject({
    command: "check",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: "check-generated-drift", path: GENERATED_SKILL, severity: "error" }),
    ]),
    exitCode: 1,
    kind: "diagnostics",
    ok: false,
  });
});

test("check shares generated-only recovery guidance across terminal, Markdown, and JSON", async () => {
  const root = await builtFixture();
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  await writeFile(
    sourcePath,
    `${await readFile(sourcePath, "utf8").then((text) => text.trimEnd())}\n\nUpdated source body.\n`
  );

  const terminal = await runSkillsetCli("check", "--root", root);
  const json = await runSkillsetCli("check", "--root", root, "--json");
  const report = await ciSkillset(root);
  const markdown = renderCiReportMarkdown(report);

  expect(terminal.exitCode).toBe(1);
  expect(report.outputState.state).toBe("source-ahead");
  expect(terminal.stdout).toContain("recovery rebuild-generated-output:");
  expect(terminal.stdout).toContain("next: skillset check --write");
  expect(terminal.stdout).not.toContain("skillset check --ci --fix");

  expect(markdown).toContain("### Recovery guidance");
  expect(markdown).toContain("rebuild-generated-output");
  expect(markdown).toContain("`skillset check --write`");
  expect(markdown).not.toContain("`skillset check --ci --fix`");
  expect(markdown).not.toContain("### Reconciliation");
  expect(report.sourceSuggestions).toBeUndefined();

  expect(json.exitCode).toBe(1);
  const jsonReport = JSON.parse(json.stdout) as { data: { sourceSuggestions?: unknown } };
  expect(jsonReport).toMatchObject({
    data: {
      outputState: { state: "source-ahead" },
      recovery: [expect.objectContaining({
        action: "rebuild-generated-output",
        commands: ["skillset check --write"],
        reason: "generated output is the sole blocking condition and can be rebuilt from current source",
      })],
    },
  });
  expect(jsonReport.data.sourceSuggestions).toBeUndefined();
  expect(terminal.stdout).not.toContain("skillset reconcile");
});

test("check never offers reconciliation without an output baseline", async () => {
  const root = await fixture(DEMO_FIXTURE);

  const terminal = await runSkillsetCli("check", "--root", root);
  const json = await runSkillsetCli("check", "--root", root, "--json");
  const report = await ciSkillset(root);
  const markdown = renderCiReportMarkdown(report);

  expect(report.outputState.state).toBe("no-output-baseline");
  expect(report.sourceSuggestions).toBeUndefined();
  expect(terminal.stdout).not.toContain("skillset reconcile");
  expect(markdown).toContain("No output baseline — run `skillset build --yes`.");
  expect(markdown).not.toContain("### Stale generated output");
  expect(markdown).not.toContain("### Recovery guidance");
  expect(markdown).not.toContain("### Reconciliation");
  expect(JSON.parse(json.stdout)).toMatchObject({
    data: { outputState: { state: "no-output-baseline" } },
  });
  expect(json.stdout).not.toContain("sourceSuggestions");
  expect(json.stdout).not.toContain("skillset reconcile");
});

test("SET-464: pristine check reports one no-baseline conclusion", async () => {
  const root = await fixture(DEMO_FIXTURE);

  const result = await runSkillsetCli("check", "--root", root);

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe(
    "skillset: no output baseline — run skillset build --yes\n"
  );
  expect(result.stdout).not.toContain("generated ");
  expect(result.stdout).not.toContain("reconcile");
  expect(result.stdout).not.toContain("recovery");
});

test("SET-464: check --write establishes a whole output baseline coherently", async () => {
  const root = await fixture(DEMO_FIXTURE);

  const result = await runSkillsetCli("check", "--write", "--root", root);

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("skillset: check wrote the output baseline\n");
  expect(result.stdout).not.toContain("fixed ");
  expect(result.stdout).not.toContain("reconcile");
  expect(result.stdout).not.toContain("recovery");
  expect(await readFile(join(root, GENERATED_SKILL), "utf8")).toContain(
    "Body."
  );
  expect((await ciSkillset(root)).outputState.state).toBe("current");

  const markdownRoot = await fixture(DEMO_FIXTURE);
  const report = await ciSkillset(markdownRoot, { fix: true });
  const markdown = renderCiReportMarkdown(report);
  expect(report.wroteOutputBaseline).toBe(true);
  expect(markdown).toContain("This check wrote the output baseline.");
  expect(markdown).not.toContain("Generated output was stale");
  expect(markdown).not.toContain("### Rebuilt generated output");
  expect(markdown).not.toContain("### Stale generated output");
  expect(markdown).not.toContain("### Recovery guidance");

  const jsonRoot = await fixture(DEMO_FIXTURE);
  const json = await runSkillsetCli(
    "check",
    "--write",
    "--root",
    jsonRoot,
    "--json"
  );
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout)).toMatchObject({
    data: {
      outputState: { state: "current" },
      wroteOutputBaseline: true,
    },
  });
});

test("SET-464: a failed whole-plan write does not report or leave an output baseline", async () => {
  const root = await fixture({
    ...DEMO_FIXTURE,
    ".skillset/skills/other/SKILL.md": `
---
name: other
description: Other.
---

Other.
`,
  });

  const report = await ciSkillset(root, {
    fix: true,
    transactionOptions: {
      testHooks: {
        beforeApply: (_operation, index) => {
          if (index === 1) throw new Error("injected mid-plan build failure");
        },
      },
    },
  });

  expect(report.ok).toBe(false);
  expect(report.buildError).toContain("injected mid-plan build failure");
  expect(report.outputState.state).toBe("no-output-baseline");
  expect(report.wroteOutputBaseline).toBeUndefined();
  expect(await Bun.file(join(root, ".claude/skills/demo/SKILL.md")).exists()).toBe(false);
  expect(await Bun.file(join(root, ".claude/skills/other/SKILL.md")).exists()).toBe(false);
  expect((await readdir(root)).filter((entry) =>
    entry.startsWith(".skillset-workspace-transaction-")
  )).toEqual([]);
});

test("check suppresses mechanical rebuild guidance when change coverage also blocks", async () => {
  const root = await builtFixture();
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  await writeFile(
    sourcePath,
    `${await readFile(sourcePath, "utf8").then((text) => text.trimEnd())}\n\nUncovered source body.\n`
  );

  const terminal = await runSkillsetCli(
    "check",
    "--ci",
    "--since",
    "HEAD",
    "--root",
    root
  );
  const json = await runSkillsetCli(
    "check",
    "--ci",
    "--since",
    "HEAD",
    "--root",
    root,
    "--json"
  );
  const report = await ciSkillset(root, { ci: true, since: "HEAD" });
  const markdown = renderCiReportMarkdown(report);

  expect(terminal.exitCode).toBe(1);
  expect(terminal.stdout).toContain("recovery change-add (skill:demo):");
  expect(terminal.stdout).toContain("change add skill:demo");
  expect(terminal.stdout).not.toContain("next: skillset check --ci --fix");

  expect(markdown).toContain("change-add (skill:demo)");
  expect(markdown).toContain("`skillset change add skill:demo");
  expect(markdown).not.toContain("`skillset check --ci --fix");

  expect(json.exitCode).toBe(1);
  expect(JSON.parse(json.stdout)).toMatchObject({
    data: {
      recovery: expect.arrayContaining([
        expect.objectContaining({
          action: "change-add",
          scope: "skill:demo",
        }),
        expect.objectContaining({
          action: "manual-review",
          blocked: true,
        }),
      ]),
    },
  });
});

test("check --only outputs supports structured output", async () => {
  const root = await builtFixture();

  const result = await runSkillsetCli("check", "--only", "outputs", "--root", root, "--json");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject({
    command: "check",
    data: {
      checkedFiles: expect.any(Number),
      failures: [],
      outputState: { state: "current" },
    },
    diagnostics: [],
    exitCode: 0,
    kind: "diagnostics",
    ok: true,
  });
});

test("check --only outputs serializes managed-edit and drift diagnostics without writing", async () => {
  const root = await builtFixture();
  await writeFile(join(root, GENERATED_SKILL), "stale\n");

  const result = await runSkillsetCli("check", "--only", "outputs", "--root", root, "--json");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject({
    data: {
      outputState: { state: "output-diverged" },
    },
    diagnostics: [
      expect.objectContaining({
        code: "managed-output-edited",
        path: GENERATED_SKILL,
        severity: "warning",
      }),
      expect.objectContaining({
        code: "generated-output-changed",
        path: GENERATED_SKILL,
        severity: "error",
      }),
    ],
    exitCode: 1,
    kind: "diagnostics",
    ok: false,
  });
  expect(await readFile(join(root, GENERATED_SKILL), "utf8")).toBe("stale\n");
  expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
});

test("check preserves generated-output diagnostics without drift", async () => {
  const root = await fixture({
    "skillset.yaml": "skillset:\n  name: large-agents\nclaude: false\ncodex: true\n",
    ".skillset/rules/big.md": `# Big\n\n${"- padding line\n".repeat(2500)}`,
  });
  await buildSkillset(root);

  const report = await ciSkillset(root);
  const result = await runSkillsetCli("check", "--root", root, "--json");
  const envelope = JSON.parse(result.stdout) as { diagnostics: Array<{ code: string; path?: string; severity: string }> };

  expect(report.ok).toBe(true);
  expect(report.drift).toEqual({ added: [], changed: [], missing: [], removed: [] });
  expect(report.outputDiagnostics).toContainEqual(expect.objectContaining({ code: "codex-agents-size", outputPath: "AGENTS.md" }));
  expect(envelope.diagnostics).toContainEqual(expect.objectContaining({ code: "codex-agents-size", path: "AGENTS.md", severity: "warning" }));
});

test("ci report explains generated changelog drift", () => {
  const markdown = renderCiReportMarkdown({
    changeIssues: [],
    drift: { added: [], changed: [".skillset/skills/demo/CHANGELOG.md"], missing: [], removed: [] },
    fixedPaths: [],
    lintIssues: [],
    ok: false,
    outputEditedPaths: [],
    outputDiagnostics: [],
    outputState: classifySkillsetOutputState({
      hasBaseline: true,
      sourceChanges: [".skillset/skills/demo/CHANGELOG.md"],
    }),
    providerUpdatePaths: [],
    repairableManagedLockPaths: [],
    warnings: [],
  });

  expect(markdown).toContain("Generated `CHANGELOG.md` files are managed projections");
  expect(markdown).toContain("skillset change reason <@ref>");
  expect(markdown).toContain("skillset change amend <@ref>");
  expect(markdown).toContain("skillset release amend <@ref>");
});

test("ci report renders recovery guidance for successful warning-only change reports", () => {
  const path = ".skillset/changes/abcdef123456.md";
  const markdown = renderCiReportMarkdown({
    changeIssues: [{
      code: "change-frontmatter-compatibility",
      message: "frontmatter pending entries are compatibility-only",
      path,
      severity: "warning",
    }],
    drift: { added: [], changed: [], missing: [], removed: [] },
    fixedPaths: [],
    lintIssues: [],
    ok: true,
    outputEditedPaths: [],
    outputDiagnostics: [],
    outputState: classifySkillsetOutputState({ hasBaseline: true }),
    providerUpdatePaths: [],
    repairableManagedLockPaths: [],
    recovery: [{
      action: "change-migrate",
      commands: ["skillset change migrate", "skillset change migrate --yes"],
      path,
      reason: "legacy frontmatter pending entries are otherwise valid and can be previewed before migration",
      ref: "@abcdef123456",
    }],
    warnings: [],
  });

  expect(markdown).toContain("All checks passed; the warnings and recovery guidance below are advisory");
  expect(markdown).toContain("### Change entries");
  expect(markdown).toContain("change-frontmatter-compatibility");
  expect(markdown).toContain("### Recovery guidance");
  expect(markdown).toContain("`skillset change migrate`");
  expect(markdown).toContain("`skillset change migrate --yes`");
  expect(markdown).not.toContain("All checks passed: source lint, change entries, and generated output are current.");
});

test("ci report uses a safe Markdown code fence for recovery commands containing backticks", () => {
  const path = "custom/`demo`/SKILL.md";
  const command = `skillset reconcile '${path}'`;
  const markdown = renderCiReportMarkdown({
    changeIssues: [],
    drift: { added: [], changed: [], missing: [], removed: [] },
    fixedPaths: [],
    lintIssues: [],
    ok: false,
    outputEditedPaths: [],
    outputDiagnostics: [],
    outputState: classifySkillsetOutputState({
      hasBaseline: true,
      outputChanges: [path],
    }),
    providerUpdatePaths: [],
    repairableManagedLockPaths: [],
    recovery: [{ action: "reconcile", commands: [command], path, reason: "preview exact path" }],
    warnings: [],
  });

  expect(markdown).toContain(`- reconcile \`\` ${path} \`\`: preview exact path`);
  expect(markdown).toContain(`  - \`\` ${command} \`\``);
});

test("check --write refuses target-side generated edits", async () => {
  const root = await builtFixture();
  const generatedPath = join(root, GENERATED_SKILL);
  const original = await readFile(generatedPath, "utf8");
  await writeFile(generatedPath, `${original}\nhand edit\n`);

  const report = await ciSkillset(root, { fix: true, since: "HEAD" });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.drift.changed).toEqual([GENERATED_SKILL]);
  expect(report.outputEditedPaths).toContain(GENERATED_SKILL);
  expect(await readFile(generatedPath, "utf8")).toContain("hand edit");
  const markdown = renderCiReportMarkdown(report);
  expect(markdown).toContain("### Target-side generated edits");
  expect(markdown).toContain("intentionally not overwritten by a mechanical rebuild");
  expect(markdown).toContain("### Reconciliation");
  expect(markdown).toContain("### Recovery guidance");
  expect(markdown).toContain("`skillset reconcile .claude/skills/demo/SKILL.md`");
});

test("check --write refuses unmanaged output collisions", async () => {
  const unmanaged = "hand-authored\n";
  const root = await fixture({
    ...DEMO_FIXTURE,
    [GENERATED_SKILL]: unmanaged,
  });

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.outputDiagnostics).toContainEqual(expect.objectContaining({
    code: "unmanaged-output-collision",
    outputPath: GENERATED_SKILL,
  }));
  expect(await readFile(join(root, GENERATED_SKILL), "utf8")).toBe(unmanaged);
});

test("check --write refuses managed edits in the isolated mirror", async () => {
  const root = await fixture(DEMO_FIXTURE);
  await buildSkillset(root, { isolated: true });
  const mirroredSkill = join(".skillset/cache/latest", GENERATED_SKILL);
  const generatedPath = resolveOperationalPath(createOperationalPathContext(root), mirroredSkill);
  await writeFile(generatedPath, `${await readFile(generatedPath, "utf8")}\nhand edit\n`);

  const report = await ciSkillset(root, { fix: true, isolated: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.drift.changed).toContain(mirroredSkill);
  expect(report.outputEditedPaths).toContain(mirroredSkill);
  expect(await readFile(generatedPath, "utf8")).toContain("hand edit");
});

test("check --write refreshes stale locks after an output edit is reconciled", async () => {
  const root = await builtFixture();
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  const generatedPath = join(root, GENERATED_SKILL);
  await writeFile(sourcePath, `${await readFile(sourcePath, "utf8").then((text) => text.trimEnd())}\n\nReconciled.\n`);
  await writeFile(generatedPath, `${await readFile(generatedPath, "utf8").then((text) => text.trimEnd())}\n\nReconciled.\n`);

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(true);
  expect(report.outputEditedPaths).toEqual([]);
  expect(report.fixedPaths.some((path) => path.endsWith("skillset.lock"))).toBe(true);
  expect(await readFile(generatedPath, "utf8")).toContain("Reconciled.");
});

test("check presents repairable lock provenance separately from target edits", async () => {
  const root = await builtFixture();
  const relativeLockPath = ".claude/skills/skillset.lock";
  const lockPath = join(root, relativeLockPath);
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    items: Array<{ sourceHash?: string }>;
  };
  lock.items[0]!.sourceHash = `sha256:${"0".repeat(64)}`;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

  const report = await ciSkillset(root);
  const markdown = renderCiReportMarkdown(report);
  const terminal = await runSkillsetCli("check", "--root", root);

  expect(report.ok).toBe(false);
  expect(report.outputEditedPaths).toContain(relativeLockPath);
  expect(report.repairableManagedLockPaths).toEqual([relativeLockPath]);
  expect(report.recovery).toContainEqual(expect.objectContaining({
    action: "rebuild-generated-output",
  }));
  expect(markdown).toContain("### Repairable managed locks");
  expect(markdown).not.toContain("### Target-side generated edits");
  expect(markdown).toContain("can rebuild them explicitly");
  expect(terminal.exitCode).toBe(1);
  expect(terminal.stdout).toContain(
    `repairable managed lock ${relativeLockPath}`
  );
  expect(terminal.stdout).not.toContain("target-side generated edit");
});

test("check presents unhashed v2 locks as an explicit integrity migration", async () => {
  const root = await builtFixture();
  const relativeLockPath = ".claude/skills/skillset.lock";
  const lockPath = join(root, relativeLockPath);
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    headerHash?: string;
    items: { provenanceHash?: string }[];
    schemaVersion: number;
  };
  // An unhashed lock from before per-entry provenance.
  lock.schemaVersion = 4;
  delete lock.headerHash;
  for (const item of lock.items) delete item.provenanceHash;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

  const report = await ciSkillset(root);

  expect(report.repairableManagedLockPaths).toEqual([relativeLockPath]);
  expect(report.outputDiagnostics).toContainEqual(expect.objectContaining({
    code: "managed-lock-integrity-migration",
    outputPath: relativeLockPath,
  }));
  expect(report.recovery).toContainEqual(expect.objectContaining({
    action: "rebuild-generated-output",
    commands: ["skillset build --yes"],
    path: relativeLockPath,
    reason: expect.stringContaining("back up"),
  }));
  expect(report.recovery).not.toContainEqual(expect.objectContaining({
    action: "manual-review",
  }));
});

test("ci --fix refuses arbitrary managed lock provenance edits", async () => {
  const root = await builtFixture();
  const relativeLockPath = ".claude/skills/skillset.lock";
  const lockPath = join(root, relativeLockPath);
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    generatedBy: string;
  };
  lock.generatedBy = "skillset@9.9.9";
  const edited = `${JSON.stringify(lock, null, 2)}\n`;
  await writeFile(lockPath, edited, "utf8");
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  await writeFile(
    sourcePath,
    `${await readFile(sourcePath, "utf8").then((text) => text.trimEnd())}\n\nUnrelated source drift.\n`,
    "utf8"
  );

  const report = await ciSkillset(root, { fix: true });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.outputEditedPaths).toContain(relativeLockPath);
  expect(report.outputDiagnostics).not.toContainEqual(
    expect.objectContaining({
      code: "managed-lock-provenance-stale",
      outputPath: relativeLockPath,
    })
  );
  expect(await readFile(lockPath, "utf8")).toBe(edited);
});

test("ci --fix refuses unrepairable generated changelog drift", async () => {
  const root = await changelogFixture();
  const changelogPath = join(root, ".skillset/skills/demo/CHANGELOG.md");
  const original = await readFile(changelogPath, "utf8");
  await writeFile(changelogPath, `${original}\nhand edit\n`);
  const reportPath = join(root, "ci-report.md");

  const result = await runSkillsetCli("check", "--ci", "--fix", "--root", root, "--since", "HEAD", "--report", reportPath);

  expect(result.exitCode).toBe(1);
  expect(result.stdout).not.toContain("fixed .skillset/skills/demo/CHANGELOG.md");
  expect(result.stdout).toContain("recovery blocked manual-review .skillset/skills/demo/CHANGELOG.md:");
  expect(result.stdout).toContain("Generated changelogs are managed projections, not source edit surfaces.");
  expect(result.stdout).not.toContain("next: skillset reconcile .skillset/skills/demo/CHANGELOG.md");
  expect(await readFile(changelogPath, "utf8")).toContain("hand edit");
  const markdown = await readFile(reportPath, "utf8");
  expect(markdown).toContain("### Target-side generated edits");
  expect(markdown).toContain("Generated `CHANGELOG.md` files are managed projections");
  expect(markdown).toContain("skillset change reason <@ref>");
});

test("ci --fix leaves drift untouched when change entries are missing", async () => {
  const root = await builtFixture();
  await writeFile(
    join(root, ".skillset/skills/demo/SKILL.md"),
    "---\nname: demo\ndescription: Demo.\n---\n\nEdited body.\n"
  );

  const report = await ciSkillset(root, { fix: true, since: "HEAD" });

  expect(report.ok).toBe(false);
  expect(report.fixedPaths).toEqual([]);
  expect(report.drift.changed).toEqual([
    ".agents/skills/demo/SKILL.md",
    ".agents/skills/skillset.lock",
    GENERATED_SKILL,
    ".claude/skills/skillset.lock",
  ]);
  expect(report.changeIssues.some((issue) => issue.severity === "error")).toBe(true);
  expect(await readFile(join(root, GENERATED_SKILL), "utf8")).not.toContain("Edited body.");
  const markdown = renderCiReportMarkdown(report);
  expect(markdown).toContain("### Stale generated output");
  expect(markdown).toContain("### Change entries");
  expect(markdown).toContain("skillset change add");
});

test("ci surfaces build errors instead of fixing", async () => {
  const root = await fixture({
    ...DEMO_FIXTURE,
    "skillset.yaml": `
skillset:
  name: ci-root
compile:
  build: bogus
claude: true
codex: false
cursor: false
`,
  });
  await commitFixture(root);

  const report = await ciSkillset(root, { fix: true, since: "HEAD" });

  expect(report.ok).toBe(false);
  expect(report.buildError).toBeDefined();
  expect(report.fixedPaths).toEqual([]);
  expect(renderCiReportMarkdown(report)).toContain("### Build error");
});

test("ci surfaces an unresolvable change baseline as a change error", async () => {
  const root = await fixture(DEMO_FIXTURE);
  await buildSkillset(root);

  const report = await ciSkillset(root, { ci: true });

  expect(report.ok).toBe(false);
  expect(report.changeError).toContain("baseline");
  expect(renderCiReportMarkdown(report)).toContain("### Change check could not run");
});

test("ci --fix does not rebuild when the change baseline is unresolvable", async () => {
  const root = await fixture(DEMO_FIXTURE);
  await buildSkillset(root);
  const generatedPath = join(root, GENERATED_SKILL);
  const edited = `${await readFile(generatedPath, "utf8")}\nhand edit\n`;
  await writeFile(generatedPath, edited);

  const report = await ciSkillset(root, { ci: true, fix: true });

  expect(report.ok).toBe(false);
  expect(report.changeError).toContain("baseline");
  expect(report.fixedPaths).toEqual([]);
  expect(report.drift.changed).toEqual([GENERATED_SKILL]);
  expect(await readFile(generatedPath, "utf8")).toBe(edited);
});

for (const workspace of README_ONLY_WORKSPACES) {
  test(`SET-535: ${workspace.name} README-only commits do not require package Changesets`, async () => {
    const root = await builtCommittedFixture(workspace.files);
    await writeRawFiles(root, {
      "README.md": `${workspace.files["README.md"]}\n\nDocumented without npm release intent.`,
    });
    await commitAll(root, "document workspace");

    expect(await runTestGit(root, "diff", "--name-only", "HEAD~1", "HEAD")).toBe("README.md");

    const report = await ciSkillset(root, { ci: true, since: "HEAD~1" });

    expect(report.ok).toBe(true);
    expect(report.changesetError).toBeUndefined();
    expect(report.changesetIssues).toBeUndefined();
    expect(report.packageFiles).toBeUndefined();
  });
}

test("SET-535: plugin ledger failures remain enforced without package Changesets", async () => {
  const workspace = README_ONLY_WORKSPACES.find((candidate) =>
    candidate.name === "named-plugin-output"
  );
  if (workspace === undefined) throw new Error("named plugin fixture is missing");
  const root = await builtCommittedFixture(workspace.files);
  await writeRawFiles(root, {
    ".skillset/plugins/demo/skills/helper/SKILL.md": `
---
name: helper
description: Demo plugin helper.
---

Plugin helper body changed without ledger evidence.
`,
  });
  await buildSkillset(root);
  await commitAll(root, "change plugin without ledger evidence");

  const report = await ciSkillset(root, { ci: true, since: "HEAD~1" });

  expect(report.ok).toBe(false);
  expect(report.changeIssues).toContainEqual(expect.objectContaining({
    code: "change-uncovered",
    severity: "error",
  }));
  expect(report.changesetIssues).toBeUndefined();
});

test("SET-205: ci reports package-facing changes without a package Changeset", async () => {
  const root = await builtFixture(COMPILER_PACKAGE_FIXTURE);
  await writeRawFiles(root, {
    "apps/skillset/src/package-feature.ts": "export const packageFeature = true;",
  });
  await commitAll(root, "package-facing change");

  const report = await ciSkillset(root, { since: "HEAD~1" });
  const markdown = renderCiReportMarkdown(report);

  expect(report.ok).toBe(false);
  expect(report.changesetIssues?.[0]).toContain("Package-facing changes require a .changeset/*.md entry");
  expect(report.packageFiles?.map((file) => file.path)).toEqual(["apps/skillset/src/package-feature.ts"]);
  expect(markdown).toContain("### Package Changesets");
  expect(markdown).toContain("Use `.changeset/*.md` for published compiler package changes");
});

test("SET-205: ci accepts package-facing changes with a package Changeset", async () => {
  const root = await builtFixture(COMPILER_PACKAGE_FIXTURE);
  await writeRawFiles(root, {
    ".changeset/package-feature.md": `
---
"skillset": patch
---

Document the package-facing feature boundary.
`,
    "apps/skillset/src/package-feature.ts": "export const packageFeature = true;",
  });
  await commitAll(root, "package-facing change with changeset");

  const report = await ciSkillset(root, { since: "HEAD~1" });

  expect(report.ok).toBe(true);
  expect(report.changesetIssues).toBeUndefined();
  expect(report.changesetFiles?.map((file) => file.path)).toEqual([".changeset/package-feature.md"]);
  expect(report.packageFiles?.map((file) => file.path)).toEqual(["apps/skillset/src/package-feature.ts"]);
});

test("SET-205: ci does not require package Changesets for source-unit edits", async () => {
  const root = await builtFixture(COMPILER_PACKAGE_FIXTURE);
  await writeRawFiles(root, {
    ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo.
---

Edited source body.
`,
  });
  await commitAll(root, "source unit change");

  const report = await ciSkillset(root, { since: "HEAD~1" });

  expect(report.ok).toBe(false);
  expect(report.changeIssues.some((issue) => issue.severity === "error")).toBe(true);
  expect(report.changesetIssues).toBeUndefined();
  expect(report.packageFiles).toBeUndefined();
  expect(renderCiReportMarkdown(report)).not.toContain("### Package Changesets");
});

test("ci normalizes old source layout only for git-ref baselines", async () => {
  const disposableRoot = await createTestGitFixtureRoot(
    "skillset-ci-legacy-"
  );
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  await writeRawFiles(root, {
	".skillset/config.yaml": `
claude: true
codex: false
cursor: false
`,
    ".skillset/src/skillset.yaml": `
skillset:
  name: ci-root
  version: 0.1.0
`,
    ".skillset/src/skills/demo/SKILL.md": `
---
name: demo
description: Demo.
version: 0.1.0
---

Body.
`,
  });
  await commitFixture(root);

  await rm(join(root, ".skillset"), { force: true, recursive: true });
  await writeRawFiles(root, {
    "skillset.yaml": `
claude: true
codex: false
cursor: false
skillset:
  name: ci-root
  version: 0.1.0
`,
    ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo.
version: 0.1.0
---

Body.
`,
  });
  await buildSkillset(root);

  const report = await ciSkillset(root, { since: "HEAD" });

  expect(report.changeError).toBeUndefined();
  expect(report.changeIssues).toEqual([]);
  expect(report.ok).toBe(true);
});

test("ci CLI exits nonzero on drift and writes the markdown report", async () => {
  const root = await builtFixture();
  const generatedPath = join(root, GENERATED_SKILL);
  await writeFile(generatedPath, `${await readFile(generatedPath, "utf8")}\nhand edit\n`);
  const reportPath = join(root, "ci-report.md");

  const failed = await runSkillsetCli("check", "--ci", "--root", root, "--since", "HEAD", "--report", reportPath);
  expect(failed.exitCode).toBe(1);
  expect(failed.stdout).toContain("generated-output drift");
  expect(await readFile(reportPath, "utf8")).toStartWith(CI_REPORT_MARKER);

  const fixed = await runSkillsetCli("check", "--ci", "--fix", "--root", root, "--since", "HEAD", "--report", reportPath);
  expect(fixed.exitCode).toBe(1);
  expect(fixed.stdout).toContain("target-side generated edit");
  expect(await readFile(reportPath, "utf8")).toContain("intentionally not overwritten by a mechanical rebuild");
  expect(await readFile(reportPath, "utf8")).toContain("`skillset reconcile .claude/skills/demo/SKILL.md`");

  await buildSkillset(root);
  const clean = await runSkillsetCli("check", "--ci", "--root", root, "--since", "HEAD");
  expect(clean.exitCode).toBe(0);
  expect(clean.stdout).toContain("check passed");
});

test("ci CLI rejects misplaced and unsupported flags", async () => {
  const fixOutsideCi = await runSkillsetCli("build", "--fix");
  expect(fixOutsideCi.exitCode).toBe(2);
  expect(fixOutsideCi.stderr).toContain("readiness flags are only supported with check");

  const reportOutsideCi = await runSkillsetCli("check", "--report", "out.md");
  expect(reportOutsideCi.exitCode).toBe(2);
  expect(reportOutsideCi.stderr).toContain("--report and --since require check --ci");

  const yesWithCi = await runSkillsetCli("check", "--ci", "--yes");
  expect(yesWithCi.exitCode).toBe(2);
  expect(yesWithCi.stderr).toContain("check does not take mutation confirmation flags");

  const sinceWithBuild = await runSkillsetCli("build", "--since", "HEAD");
  expect(sinceWithBuild.exitCode).toBe(2);
  expect(sinceWithBuild.stderr).toContain("--since is only supported with check --ci or change commands");
});

test("init --include ci scaffolds a valid workflow and keeps user edits", async () => {
  const root = await fixture({});

  const report = await initSkillset({ cwd: root, include: ["ci"], useGitRoot: false, write: true });
  const planned = report.files.find((file) => file.path === CI_WORKFLOW_PATH);
  expect(planned?.status).toBe("create");

  const workflowPath = join(root, CI_WORKFLOW_PATH);
  const content = await readFile(workflowPath, "utf8");
  expect(content).toBe(renderCiWorkflow());
  const parsed = parseYamlRecord(content, CI_WORKFLOW_PATH);
  expect(parsed.name).toBe("Skillset CI");
  expect(parsed.jobs).toBeDefined();
  expect(content).toContain("@skillset/cli is the complete, smaller Bun distribution");
  expect(content).toContain(
    "Agent standards are inherent for applicable source when their registry profiles are adopted"
  );
  expect(content).toContain(
    ".skillset/subagents contains project-agent source"
  );
  expect(content).toContain("@skillset/cli check --ci");
  expect(content).toContain("--fix");

  const customized = content.replace("bunx @skillset/cli check --ci", "bunx @skillset/cli@9.9.9 check --ci");
  await writeFile(workflowPath, customized);
  const rerun = await initSkillset({ cwd: root, include: ["ci"], useGitRoot: false, write: true });
  const replanned = rerun.files.find((file) => file.path === CI_WORKFLOW_PATH);
  expect(replanned?.status).toBe("exists");
  expect(await readFile(workflowPath, "utf8")).toBe(customized);
});

test("SET-578: the scaffold adds source patches to its one comment on same-repository pull requests", () => {
  const steps = renderCiWorkflow().split("\n      - ").slice(1);
  const reverse = steps.filter((step) => step.includes("check --reverse"));
  expect(reverse).toHaveLength(1);
  expect(reverse[0]).toContain("steps.skillset.outcome == 'failure' && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository");
  expect(reverse[0]).toContain('>> "$RUNNER_TEMP/skillset-ci-report.md"');
  expect(reverse[0]).not.toContain("--fix");
  const comments = steps.filter((step) => step.includes("gh pr comment"));
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("head.repo.full_name == github.repository");
  expect(steps.findIndex((step) => step.includes("check --reverse"))).toBeLessThan(
    steps.findIndex((step) => step.includes("GITHUB_STEP_SUMMARY"))
  );
});

describe("SET-578: check --reverse", () => {
  const sectionedWorkspace = async () => {
    const disposableRoot = await createTestGitFixtureRoot("skillset-check-reverse-");
    const root = join(disposableRoot, "workspace");
    await cp(join(process.cwd(), "fixtures/authoring-model"), root, { recursive: true });
    await buildSkillset(root);
    await initializeTestGitRepository(root, { disposableRoot });
    return {
      edit: async (path: string, from: string, to: string) => {
        const before = await readFile(join(root, path), "utf8");
        expect(before).toContain(from);
        await writeFile(join(root, path), before.replace(from, to));
      },
      root,
      run: (...args: readonly string[]) => {
        const result = Bun.spawnSync({
          cmd: [...skillsetCliArgv(), "check", "--reverse", ...args, "--root", root],
          stderr: "pipe",
          stdout: "pipe",
        });
        return { exitCode: result.exitCode, stderr: result.stderr.toString(), stdout: result.stdout.toString() };
      },
      status: () => runTestGit(root, "status", "--porcelain"),
    };
  };

  test("prints the patch reconcile prints, for every edited file, and writes nothing", async () => {
    const { edit, root, run, status } = await sectionedWorkspace();
    expect(run()).toMatchObject({ exitCode: 0 });

    await edit("AGENTS.md", "Run focused tests first.", "Run every test.");
    const before = await status();
    const one = run("--json");
    expect(one.exitCode).toBe(1);
    const report = JSON.parse(one.stdout).data;
    expect(report).toMatchObject({ mode: "reverse", ok: false });
    const { patch } = (await reconcileManagedPath(root, "AGENTS.md")).outputResolution;
    expect(patch).toContain("+++ b/.skillset/rules/testing.md\n");
    expect(report.sourceSuggestions.map((entry: { readonly patch?: string }) => entry.patch)).toEqual([patch]);

    await edit("AGENTS.md", "Keep source ownership explicit.", "Keep source ownership clear.");
    const two = run();
    expect(two.stdout).toContain("    +++ b/.skillset/RULES.md");
    expect(two.stdout).toContain("    +++ b/.skillset/rules/testing.md");
    expect(two.stdout).toContain("nothing was written");
    expect(await status()).toBe(before);
  });

  test("traces edits in several generated files, which reconcile takes one at a time", async () => {
    const { edit, root, run, status } = await sectionedWorkspace();
    await edit("AGENTS.md", "Run focused tests first.", "Run every test.");
    // The command runs from another directory, so it names the workspace.
    expect(run().stdout).toContain(`skillset reconcile AGENTS.md --use output --yes --root ${root}`);
    await edit("docs/AGENTS.md", "Keep documentation concrete.", "Keep it short.");
    const before = await status();
    const { stdout } = run();
    expect(stdout).toContain("    +++ b/.skillset/rules/testing.md");
    expect(stdout).toContain("    +++ b/.skillset/rules/docs/writing.md");
    expect(stdout).not.toContain("skillset reconcile");
    expect(await status()).toBe(before);

    // Reconcile itself still refuses one of them, and a write ignores the preview option.
    for (const options of [{}, { choice: "output" as const, ignoreOtherDrift: true, write: true }]) {
      await expect(reconcileManagedPath(root, "AGENTS.md", options)).rejects.toThrow(
        "unrelated generated drift exists: docs/AGENTS.md"
      );
    }
    expect(await status()).toBe(before);
  });

  test("writes the same patches to a Markdown report", async () => {
    const { edit, root, run } = await sectionedWorkspace();
    await edit("docs/AGENTS.md", "Keep documentation concrete.", "Keep it short.");
    const path = join(root, "reverse.md");
    expect(run("--report", path).exitCode).toBe(1);
    const report = await readFile(path, "utf8");
    expect(report).toStartWith("## Edits to move back to source\n");
    expect(report).toContain("```diff\n--- a/.skillset/rules/docs/writing.md\n");
    const { patch } = (await reconcileManagedPath(root, "docs/AGENTS.md")).outputResolution;
    expect(report).toContain(patch?.trimEnd() ?? "missing patch");
  });

  test("explains refusals and output that only lags its source", async () => {
    const { edit, run } = await sectionedWorkspace();
    await edit("docs/AGENTS.md", 'applies_to="', 'applies_to="extra/');
    const refused = run();
    expect(refused.stdout).toContain("Edit `paths:` in `.skillset/rules/docs/writing.md` instead.");
    expect(refused.stdout).not.toContain("+++ b/");

    const stale = await sectionedWorkspace();
    await stale.edit(".skillset/rules/testing.md", "Run focused tests first.", "Run every test.");
    const lagging = stale.run();
    expect(lagging.exitCode).toBe(1);
    expect(lagging.stdout).toContain("AGENTS.md: no edit to move back");
    expect(lagging.stdout).not.toContain("+++ b/");
  });

  test("warns before a rebuild removes an edited file whose source is gone", async () => {
    const { edit, root, run } = await sectionedWorkspace();
    await edit("docs/AGENTS.md", "Keep documentation concrete.", "Keep it short.");
    await rm(join(root, ".skillset/rules/docs/writing.md"));
    const { stdout } = run();
    expect(stdout).toContain("docs/AGENTS.md: its source no longer produces this file. Copy any text you want to keep");
    expect(stdout).not.toContain("docs/AGENTS.md: no edit to move back");
  });

  test("rejects the write flags before anything runs", async () => {
    const { edit, run, status } = await sectionedWorkspace();
    await edit(".skillset/rules/testing.md", "Run focused tests first.", "Run every test.");
    const before = await status();
    for (const flags of [["--fix"], ["--ci", "--fix"], ["--write"]]) {
      const result = run(...flags);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(`check --reverse cannot be combined with ${flags.at(-1)}`);
    }
    expect(run("--ci").stderr).toContain("only combines with --report, --json, and --root");
    expect(await status()).toBe(before);
  });
});

test("SET-578: the reverse report quotes a path a shell would split", () => {
  const generatedPath = "docs notes/AGENTS.md";
  const markdown = renderReverseReportMarkdown({
    drift: { added: [], changed: [generatedPath], missing: [], removed: [] },
    editedPaths: [generatedPath],
    mode: "reverse",
    ok: false,
    sourceSuggestions: [{ entries: [], generatedPath, message: "", nextSteps: [], patch: "+ edit\n", sourcePath: "rule.md", status: "suggestible", wouldWrite: true, wrote: false }],
  });
  expect(markdown).toContain("skillset reconcile 'docs notes/AGENTS.md' --use output --yes");
});

test("SET-578: a --fix report leaves the source patch to check --reverse", async () => {
  const root = await fixture(DEMO_FIXTURE);
  await buildSkillset(root);
  await writeFile(join(root, GENERATED_SKILL), (await readFile(join(root, GENERATED_SKILL), "utf8")).replace("Body.", "Edited."));
  const report = await ciSkillset(root, { fix: true });
  expect(renderCiReportMarkdown(report)).toContain("```diff");
  const fixReport = renderCiReportMarkdown(report, { sourcePatches: false });
  expect(fixReport).not.toContain("```diff");
  expect(fixReport).toContain("`skillset check --reverse` shows the source patch");
});

test("SET-692: init --include ci adds the workflow to an existing workspace with edited setup files", async () => {
  const parent = await fixture({});
  const created = await createSkillset({ cwd: parent, name: "content", useGitRoot: false, write: true });
  const root = created.rootPath;
  const rulesPath = join(root, ".skillset/RULES.md");
  const editedRules = `${await readFile(rulesPath, "utf8")}\nKeep this edit.\n`;
  await writeFile(rulesPath, editedRules);

  const report = await initSkillset({ cwd: root, include: ["ci"], useGitRoot: false, write: true });
  expect(report.files.find((file) => file.path === CI_WORKFLOW_PATH)?.status).toBe("create");
  expect(report.files.find((file) => file.path === ".skillset/RULES.md")?.status).toBe("exists");
  expect(await readFile(rulesPath, "utf8")).toBe(editedRules);
  expect(await readFile(join(root, CI_WORKFLOW_PATH), "utf8")).toBe(renderCiWorkflow());
});

test("init without --include ci does not plan a workflow", async () => {
  const root = await fixture({});
  const report = await initSkillset({ cwd: root, useGitRoot: false, write: false });
  expect(report.files.some((file) => file.path === CI_WORKFLOW_PATH)).toBe(false);
});

test("init --include rejects unknown values and non-setup commands", async () => {
  const root = await fixture({});

  const unknown = await runSkillsetCli("init", "--root", root, "--include", "bogus");
  expect(unknown.exitCode).toBe(2);
  expect(unknown.stderr).toContain("expected --include ci");

  const retiredAgents = await runSkillsetCli("init", "--root", root, "--include", "agents");
  expect(retiredAgents.exitCode).toBe(2);
  expect(retiredAgents.stderr).toContain("expected --include ci");

  const retiredAgentsList = await runSkillsetCli("init", "--root", root, "--include", "agents,ci");
  expect(retiredAgentsList.exitCode).toBe(2);
  expect(retiredAgentsList.stderr).toContain("expected --include ci");

  const wrongCommand = await runSkillsetCli("build", "--include", "ci");
  expect(wrongCommand.exitCode).toBe(2);
  expect(wrongCommand.stderr).toContain("setup options are only supported with init");
});

async function builtFixture(
  files: Readonly<Record<string, string>> = DEMO_FIXTURE
): Promise<string> {
  const root = await fixture(files);
  await commitFixture(root);
  await buildSkillset(root);
  return root;
}

async function builtCommittedFixture(
  files: Readonly<Record<string, string>>
): Promise<string> {
  const root = await fixture(files);
  await buildSkillset(root);
  await commitFixture(root);
  return root;
}

async function changelogFixture(): Promise<string> {
  const root = await fixture(DEMO_FIXTURE);
  await writeRawFiles(root, {
    ".skillset/changes/history.jsonl": `${JSON.stringify({
      bump: "patch",
      evidence: [{ scope: "skill:demo", sourceHash: "sha256:one" }],
      id: "111111aaaaaa",
      reason: "Clarified the standalone skill behavior for CI drift.",
      scope: "skill:demo",
    })}`,
  });
  await commitFixture(root);
  await buildSkillset(root);
  return root;
}

async function fixture(files: Readonly<Record<string, string>>): Promise<string> {
  const disposableRoot = await createTestGitFixtureRoot("skillset-ci-");
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}

async function writeRawFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, `${content.trim()}\n`, "utf8");
  }
}

async function commitFixture(root: string): Promise<void> {
  await initializeTestGitRepository(root, {
    disposableRoot: dirname(root),
  });
}

async function commitAll(root: string, message: string): Promise<void> {
  await runGit(root, "add", ".");
  await runGit(root, "commit", "-qm", message);
}

async function runGit(root: string, ...args: readonly string[]): Promise<void> {
  await runTestGit(root, ...args);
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
