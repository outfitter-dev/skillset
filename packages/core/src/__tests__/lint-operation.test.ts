import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { lintRules, registerLintRule } from "@skillset/lint";
import type { LintReport } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { diffSkillsetResult } from "../build";
import { inspectSkillset } from "../lint";
import { lintWorkspace } from "../lint-operation";
import { loadLintPolicy } from "../lint-policy-files";
import { renderBuildGraph } from "../render";
import { loadBuildGraph } from "../resolver";
import { targetNames } from "../targets";

const REPO = join(import.meta.dir, "../../../..");
const WORKSPACE = `compile:\n  targets: ${JSON.stringify(targetNames())}\n`;
const UNKNOWN_RULE = "test-unmapped-check";

registerLintRule({
  check: ({ body, path }) =>
    (["error", "warn"] as const)
      .filter((severity) => body.includes(`UNMAPPED-${severity}`))
      .map((severity) => ({ message: `found ${severity}`, path, rule: UNKNOWN_RULE, severity })),
  description: "Test-only rule outside the skill- naming convention.",
  name: UNKNOWN_RULE,
  severity: "error",
});
afterAll(() => {
  lintRules.delete(UNKNOWN_RULE);
});

async function load(files: Record<string, string>, config = WORKSPACE) {
  const root = await createTestFixtureRoot("lint-operation-");
  for (const [path, content] of Object.entries({ "skillset.yaml": config, ...files })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return loadBuildGraph(root);
}

const lint = async (files: Record<string, string>) => {
  const graph = await load(files);
  const policy = await loadLintPolicy(graph.rootPath);
  return lintWorkspace(graph, policy === undefined ? {} : { policy });
};

function skill(name: string, body: string, { description = `Use ${name}.`, extra = "" } = {}): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;
}

const PLUGIN = { ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo\n  description: Demo.\n" };
const pluginSkill = (name: string, ...rest: [string, Parameters<typeof skill>[2]?]) =>
  ({ [`.skillset/plugins/demo/skills/${name}/SKILL.md`]: skill(name, ...rest) });

const findings = (report: LintReport, ruleId: string) => report.findings.filter((finding) => finding.ruleId === ruleId);
const coverage = (report: LintReport, ruleId: string) => report.coverage.find((entry) => entry.ruleId === ruleId);

/** What the report says about checks that existed before it, in their own terms. */
const wrapped = ({ findings: list, unrecognized }: LintReport) =>
  [
    ...list.filter(({ code, ruleId }) => code !== ruleId).map(({ artifacts, code, message, range, severity }) =>
      ({ code, message, path: range?.path ?? artifacts?.[0], severity })
    ),
    ...unrecognized.map(({ code, message, path, severity }) => ({ code, message, path, severity })),
  ].map((item) => JSON.stringify(item)).toSorted();

/**
 * What build reports and lint leaves out on purpose: loss under the
 * unsupported-destination policy, and managed output already on disk.
 */
const BUILD_ONLY = new Set(["claude-instructions-duplicate-root", "unsupported-destination-warn"]);

const NOISY = {
  ...PLUGIN,
  ".skillset/plugins/demo/hooks/hooks.json": "{",
  ".skillset/skills/dynamic/SKILL.md": skill("dynamic", "Read $ARGUMENTS and ${CLAUDE_PLUGIN_ROOT}/a.\n\n{{$ARGUMENTS}}"),
  ".skillset/skills/escape/SKILL.md": skill("escape", "[a](../other/a.md)"),
  ".skillset/skills/links/SKILL.md": skill("links", "[a](shared:references/a.md) [b](../../scripts/run.sh)"),
  ".skillset/skills/other/SKILL.md": skill("renamed", "UNMAPPED-error UNMAPPED-warn"),
  ".skillset/skills/shell/SKILL.md": skill("shell", "Body.\n\n!`a; b`"),
  ".skillset/skills/tools/SKILL.md": skill("tools", "Body.", { extra: "allowed_tools: [Read]\n" }),
};

describe("existing checks", () => {
  test("keep their codes, messages, paths and severities", async () => {
    const graph = await load(NOISY);
    const { issues } = await inspectSkillset(graph);
    const report = await lintWorkspace(graph);
    expect(new Set(issues.map(({ code }) => code)).size).toBeGreaterThan(8);
    // The render fails here too, which is the one thing check does not list.
    expect(report.unrecognized.filter(({ code }) => code === "render-failed")).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain(graph.rootPath);
    const listed = wrapped({ ...report, unrecognized: report.unrecognized.filter(({ code }) => code !== "render-failed") });
    expect(listed).toEqual(
      issues.map(({ code, message, path, severity }) =>
        JSON.stringify({ code, message, path, severity: severity === "warn" ? "warning" : severity })
      ).toSorted()
    );
    expect(issues.every((issue) => !("line" in issue) && !("remediation" in issue))).toBe(true);
    for (const target of targetNames().filter((name) => issues.some(({ code }) => code === `${name}-allowed-tools-unsupported`))) {
      expect(findings(report, "skill/allowed-tools-unsupported").some(({ targets }) => targets?.[0] === target)).toBe(true);
    }
  });

  test.each(["authoring-model", "cursor-parity", "kitchen-sink", "standards-adoption"])(
    "agree with check and build on the %s fixture",
    async (name) => {
      const root = join(REPO, "fixtures", name);
      const graph = await loadBuildGraph(root);
      const { issues } = await inspectSkillset(graph);
      const build = (await diffSkillsetResult(root)).diagnostics.filter(({ code }) => !BUILD_ONLY.has(code));
      expect(issues.length + build.length).toBeGreaterThan(0);
      expect(wrapped(await lintWorkspace(graph))).toEqual(
        [...issues, ...build].map((item) => {
          const path = item.path ?? ("outputPath" in item ? item.outputPath : undefined);
          return JSON.stringify({
            code: item.code,
            message: item.message,
            path,
            severity: item.severity === "error" ? "error" : "warning",
          });
        }).toSorted()
      );
    }
  );

  test("include the source warnings that build prints", async () => {
    const graph = await load({ ".skillset/skills/s/SKILL.md": skill("s", "Body.", { extra: "model: opus\n" }) });
    expect(graph.warnings).toHaveLength(1);
    const report = await lintWorkspace(graph);
    expect(findings(report, "workspace/source-warning")).toMatchObject([
      { code: "source-warning", message: graph.warnings[0], severity: "warning" },
    ]);
    expect(coverage(report, "workspace/source-warning")?.state).toBe("ran");
  });

  test("drop the description budget when the description is past what providers accept", async () => {
    const describe = (length: number) => lint({
      ".skillset/skills/s/SKILL.md": skill("s", "Body.", { description: "x".repeat(length) }),
    });
    const over = await describe(1025);
    expect(findings(over, "skill/description-length")).toHaveLength(1);
    expect(findings(over, "skill/description-budget")).toEqual([]);
    expect(findings(await describe(1024), "skill/description-budget")).toHaveLength(1);
  });

  test("do not claim to have run over rules a workspace does not have", async () => {
    const files = { ".skillset/skills/s/SKILL.md": skill("s", "Body.") };
    expect(coverage(await lint(files), "rules/import-size")?.state).toBe("not-applicable");
    const ruled = await lint({ ...files, ".skillset/rules/a.md": "Guidance.\n" });
    expect(coverage(ruled, "rules/import-size")?.state).toBe("ran");
  });

  test("carry the authored line and the rule's advice", async () => {
    const report = await lint({ ".skillset/skills/shell/SKILL.md": skill("shell", "Body.\n\n!`a; b`") });
    expect(findings(report, "skill/preresolve-semicolon")).toMatchObject([{
      code: "skill-preresolve-semicolon",
      owners: ["skill:shell"],
      range: { line: 8, path: ".skillset/skills/shell/SKILL.md" },
      remediation: expect.stringContaining("Chain with"),
      severity: "error",
    }]);
    expect(report.status).toBe("blocked");
  });

  test("an unmapped code is listed and its error still blocks", async () => {
    const report = await lint({ ".skillset/skills/s/SKILL.md": skill("s", "UNMAPPED-error UNMAPPED-warn") });
    expect(report.unrecognized.map(({ code, severity }) => [code, severity]))
      .toEqual([[UNKNOWN_RULE, "error"], [UNKNOWN_RULE, "warning"]]);
    expect(report).toMatchObject({ status: "blocked", summary: { errors: 1, warnings: 1 } });
  });

  test("report rule scope problems under their own rules", async () => {
    const report = await lint({
      ".skillset/rules/gone/a.md": "---\npaths: [gone/x.ts]\n---\n\nGuidance.\n",
      ".skillset/rules/pkgs/[any]/b.md": "Guidance.\n",
    });
    expect(findings(report, "rules/scope-path-double-prefix")).toMatchObject([
      { code: "rule-scope-path-double-prefix", phase: "source", range: { path: ".skillset/rules/gone/a.md" }, scope: "rules" },
    ]);
    expect(findings(report, "rules/scope-directory-missing").length).toBeGreaterThan(0);
  });
});

describe("a failed render", () => {
  const files = { ".skillset/skills/escape/SKILL.md": skill("escape", "[a](../other/a.md)") };

  test("lists an escape once though the lint rule and the compiler both report it", async () => {
    const graph = await load(files);
    expect((await inspectSkillset(graph)).issues.map(({ code }) => code)).toEqual(["skill-file-reference-escape"]);
    await expect(renderBuildGraph(graph)).rejects.toMatchObject({
      code: "bundle-markdown-link-missing",
      path: ".skillset/skills/escape/SKILL.md",
    });
    const report = await lintWorkspace(graph);
    expect(report.findings.filter(({ severity }) => severity === "error").map(({ code }) => code))
      .toEqual(["skill-file-reference-escape"]);
    expect(report.unrecognized).toEqual([]);
  });

  test("lists an escape once when the parser spells the link differently", async () => {
    for (const link of ["../other/café.md", "../other/a&amp;b.md"]) {
      const report = await lint({ ".skillset/skills/s/SKILL.md": skill("s", `[a](${link})`) });
      expect(report.findings.filter(({ severity }) => severity === "error").map(({ code }) => code))
        .toEqual(["skill-file-reference-escape"]);
    }
  });

  test("lists the link it stopped on beside an escape elsewhere in the same file", async () => {
    const report = await lint({
      ".skillset/skills/s/SKILL.md": skill("s", "[gone](references/none.md)\n\n[a](../other/a.md)"),
    });
    expect(report.findings.filter(({ severity }) => severity === "error").map(({ message, ruleId }) => [ruleId, message]))
      .toEqual([
        ["skill/file-reference-escape", expect.stringContaining("../other/a.md")],
        ["skill/bundle-link-missing", expect.stringContaining("references/none.md")],
      ]);
  });

  test("lists an error that is not a diagnostic once, with its message", async () => {
    const report = await lint({ ".skillset/skills/s/SKILL.md": skill("s", "{{> nothere}}") });
    expect(report.unrecognized).toEqual([
      { code: "render-failed", message: expect.stringContaining("nothere"), severity: "error" },
    ]);
    expect(report).toMatchObject({ status: "incomplete", summary: { errors: 1 } });
    expect(JSON.stringify(report).split(report.unrecognized[0]?.message ?? "").length - 1).toBe(1);
  });

  test("names the plugin rule for a missing link in a plugin's own file", async () => {
    const report = await lint({
      ...PLUGIN,
      ...pluginSkill("s", "Body."),
      ".skillset/plugins/demo/README.md": "[a](none.md)\n",
    });
    expect(findings(report, "plugin/bundle-link-missing")).toMatchObject([{ owners: ["plugin:demo"], scope: "plugin" }]);
  });

  test("lists an escape in a companion file, which only the compiler checks", async () => {
    const report = await lint({
      ".skillset/skills/s/SKILL.md": skill("s", "Body."),
      ".skillset/skills/s/references/a.md": "[a](../../other/a.md)\n",
    });
    expect(findings(report, "skill/file-reference-escape")).toMatchObject([
      {
        code: "skill-file-reference-escape",
        owners: ["skill:s"],
        range: { path: ".skillset/skills/s/references/a.md" },
        severity: "error",
      },
    ]);
  });

  test("is incomplete, which wins over the error it still lists", async () => {
    const report = await lint(files);
    expect(report).toMatchObject({ status: "incomplete", summary: { errors: 1 } });
    expect(coverage(report, "skill/body-characters")).toMatchObject({
      skipped: [{ detail: expect.stringContaining("the render failed"), reason: "unavailable", unit: "skill:escape" }],
      state: "incomplete",
    });
    expect(coverage(report, "rules/import-size")).toMatchObject({ skipped: [{ unit: "workspace" }], state: "incomplete" });
    expect(coverage(report, "skill/name-directory-mismatch")?.state).toBe("ran");
  });

  test("still reports the rule scopes that need no render", async () => {
    const report = await lint({
      ...files,
      ".skillset/rules/gone/a.md": "---\npaths: [gone/x.ts]\n---\nText.\n",
    });
    expect(findings(report, "rules/scope-path-double-prefix")).toHaveLength(1);
    expect(findings(report, "rules/scope-directory-missing")).toHaveLength(1);
    expect(coverage(report, "rules/scope-directory-missing")?.state).toBe("ran");
  });

  test("reports a `paths:` value the compiler cannot read, without throwing", async () => {
    const report = await lint({ ".skillset/rules/gone/a.md": "---\npaths: [/abs]\n---\nText.\n" });
    expect(report.status).toBe("incomplete");
    expect(report.unrecognized).toMatchObject([{ message: expect.stringContaining("paths"), severity: "error" }]);
  });

  test("reports a problem that only the compiler finds", async () => {
    const report = await lint({ ".skillset/skills/s/SKILL.md": skill("s", "[a](references/none.md)") });
    expect(findings(report, "skill/bundle-link-missing")).toMatchObject([
      { code: "bundle-markdown-link-missing", owners: ["skill:s"], severity: "error" },
    ]);
    expect(report.status).toBe("incomplete");
  });
});

describe("capability rules on a real workspace", () => {
  test("do not read a lock that a skill ships as an example", async () => {
    const report = await lint({
      ".skillset/skills/s/SKILL.md": skill("s", "Body."),
      ".skillset/skills/s/examples/skillset.lock": JSON.stringify({ items: [], schemaVersion: 99 }),
    });
    expect(report.status).toBe("passed");
  });

  test("point a line budget at included text, not at text behind a link", async () => {
    const report = await lint({
      ".skillset/shared/partials/overview.md": "See @{{shared:references/page.md}}.\n",
      ".skillset/shared/partials/long.md": "line\n".repeat(1000),
      ".skillset/shared/partials/tutorial.md": "line\n".repeat(600),
      ".skillset/shared/references/page.md": "{{> long}}\n",
      ".skillset/skills/s/SKILL.md": skill("s", "{{> overview}}\n\n{{> tutorial}}"),
    });
    expect(findings(report, "skill/body-lines")).toMatchObject([{
      contributors: [
        { amount: 600, path: ".skillset/shared/partials/tutorial.md" },
        { amount: 1, path: ".skillset/shared/partials/overview.md" },
      ],
    }]);
  });

  test("point a line budget at the longest include, not the largest", async () => {
    const report = await lint({
      ".skillset/shared/partials/tall.md": "line\n".repeat(600),
      ".skillset/shared/partials/wide.md": "x".repeat(5000),
      ".skillset/skills/s/SKILL.md": skill("s", "{{> wide}}\n\n{{> tall}}"),
    });
    expect(findings(report, "skill/body-lines")).toMatchObject([{
      contributors: [
        { amount: 600, path: ".skillset/shared/partials/tall.md" },
        { amount: 1, path: ".skillset/shared/partials/wide.md" },
      ],
      range: { line: 8 },
    }]);
  });

  test("measure rendered text at 20,000 and 20,001 characters", async () => {
    const include = "{{> plugin:note}}";
    // A rendered body starts with a blank line and ends with a newline.
    const build = (size: number) => lint({
      ...PLUGIN,
      ...pluginSkill("s", `Intro.\n\n${include}`),
      ".skillset/plugins/demo/shared/partials/note.md": "x".repeat(size - "\nIntro.\n\n\n".length),
    });
    expect(findings(await build(20_000), "skill/body-characters")).toEqual([]);
    const report = await build(20_001);
    expect(findings(report, "skill/body-characters")).toMatchObject([{
      actual: 20_001,
      artifacts: ["plugins/demo/skills/s/SKILL.md"],
      contributors: [{ path: ".skillset/plugins/demo/shared/partials/note.md" }],
      phase: "rendered",
      range: { column: 1, line: 8, path: ".skillset/plugins/demo/skills/s/SKILL.md" },
      targets: [...targetNames()].toSorted(),
    }]);
    expect(report).toMatchObject({ status: "passed", summary: { errors: 0 } });
  });

  test("group the standalone copies of one skill", async () => {
    const report = await lint({
      ".skillset/shared/partials/note.md": "line\n".repeat(600),
      ".skillset/skills/s/SKILL.md": skill("s", "{{> note}}"),
    });
    const [finding, ...rest] = findings(report, "skill/body-lines");
    expect(rest).toEqual([]);
    expect(finding?.artifacts).toHaveLength(targetNames().length);
  });

  test("compare descriptions within a plugin and among standalone skills", async () => {
    const same = { description: "Review  a change." };
    const report = await lint({
      ...PLUGIN,
      ...pluginSkill("a", "Body.", same),
      ...pluginSkill("b", "Body.", { description: "Review a change." }),
      ...pluginSkill("c", "Body.", { description: "review a change." }),
      ".skillset/skills/alone/SKILL.md": skill("alone", "Body.", same),
      ".skillset/skills/x/SKILL.md": skill("x", "Body.", { description: "Ship it." }),
      ".skillset/skills/y/SKILL.md": skill("y", "Body.", { description: "Ship it." }),
    });
    expect(findings(report, "skill/duplicate-description").map(({ owners }) => owners).toSorted())
      .toEqual([["plugin.demo.skill:a", "plugin.demo.skill:b"], ["skill:x", "skill:y"]]);
  });

  test("leave explicit-only skills out of discovery, per target", async () => {
    const same = { description: "Review a change." };
    const policy = { "skillset.lint.yaml": "version: 1\nrules:\n  plugin/discovery-budget: { max: 16 }\n" };
    const manual = await lint({
      ...policy,
      ...PLUGIN,
      ...pluginSkill("a", "Body.", same),
      ...pluginSkill("b", "Body.", { ...same, extra: "implicit_invocation: false\n" }),
    });
    const skipped = [{ reason: "explicit-only", targets: [...targetNames()].toSorted(), unit: "plugin.demo.skill:b" }];
    for (const ruleId of ["plugin/discovery-budget", "skill/duplicate-description"]) {
      expect(findings(manual, ruleId)).toEqual([]);
      expect(coverage(manual, ruleId)).toMatchObject({ evaluated: 1, skipped, state: "ran" });
    }
    const automatic = await lint({ ...policy, ...PLUGIN, ...pluginSkill("a", "Body.", same), ...pluginSkill("b", "Body.", same) });
    expect(findings(automatic, "plugin/discovery-budget")).toMatchObject([{
      actual: 32,
      contributors: [{ amount: 16 }, { amount: 16 }],
      targets: [...targetNames()].toSorted(),
    }]);
    expect(findings(automatic, "skill/duplicate-description")).toHaveLength(1);
  });

  test("the report names the policy it used, and overrides that reach nothing the rule judges", async () => {
    const files = { ...PLUGIN, ...pluginSkill("a", "Body.") };
    expect(await lint(files)).not.toHaveProperty("policy");
    const report = await lint({
      ...files,
      "policies/team.json": JSON.stringify({ overrides: [{ files: ["elsewhere/**"], rules: { "skill/body-lines": "off" } }], version: 1 }),
      "skillset.lint.yaml": [
        "version: 1",
        "extends: [strict, ./policies/team.json]",
        "overrides:",
        "  - { files: ['.skillset/plugins/*/skills/'], rules: { eval/skill-coverage: off } }",
        "  - { files: ['.skillset/plugins/*/skillset.yaml'], rules: { skill/body-lines: off } }",
        "  - { files: ['.skillset/skills/**'], rules: { skill/body-lines: off } }",
      ].join("\n"),
    });
    expect(report.policy).toEqual({
      layers: [
        { kind: "preset", name: "strict" },
        { kind: "policy", path: "policies/team.json" },
        { kind: "policy", path: "skillset.lint.yaml" },
      ],
      unusedOverrides: [1, 2],
    });
    expect(coverage(report, "eval/skill-coverage")?.state).toBe("disabled");
  });

  test("an unknown test declaration makes eval coverage incomplete", async () => {
    const report = await lint({
      ".skillset/skills/s/SKILL.md": skill("s", "Body."),
      ".skillset/tests/smoke.yaml": "vibes: true\n",
      "skillset.lint.yaml": "version: 1\nrules: { eval/skill-coverage: warning }\n",
    });
    expect(coverage(report, "eval/skill-coverage")).toMatchObject({
      skipped: [{ detail: expect.stringContaining("vibes"), reason: "unavailable", unit: "skill:s" }],
      state: "incomplete",
    });
  });
});

test("a clean report survives JSON, lists every rule once and makes no request", async () => {
  const request = spyOn(globalThis, "fetch");
  const report = await lint({ ".skillset/skills/s/SKILL.md": skill("s", "Body.") });
  expect(request).not.toHaveBeenCalled();
  request.mockRestore();
  expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  expect(report).toMatchObject({ schema: "skillset.lint.report@1", status: "passed", summary: { errors: 0, warnings: 0 } });
  const ruleIds = report.coverage.map(({ ruleId }) => ruleId);
  expect(new Set(ruleIds).size).toBe(ruleIds.length);
  expect(report.summary.rulesRun).toBe(report.coverage.filter(({ state }) => state === "ran").length);
  expect(coverage(report, "workspace/plugin-count")?.state).toBe("disabled");
  expect(coverage(report, "plugin/skill-count")?.state).toBe("not-applicable");
});

test("a workspace that cannot load throws before linting, as check does", async () => {
  await expect(load({}, "compile:\n  targets: [nowhere]\n")).rejects.toThrow();
});
