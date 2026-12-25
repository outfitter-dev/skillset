import { describe, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LintReport } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { explainLint, explainWithLint } from "../lint-explain";
import { lintWorkspace } from "../lint-operation";
import { loadLintPolicy } from "../lint-policy-files";
import { lintedLocations, type LintChanges } from "../lint-selection";
import { loadBuildGraph } from "../resolver";
import { targetNames } from "../targets";

const skill = (name: string, body = "Body.") => `---\nname: ${name}\ndescription: Use ${name}.\n---\n\n${body}\n`;

const WORKSPACE = {
  "skillset.yaml": `compile:\n  targets: ${JSON.stringify(targetNames())}\n`,
  ".skillset/plugins/one/shared/local.md": "Local.\n",
  ".skillset/plugins/one/skills/a/SKILL.md": skill("a", "{{> shared:outer.md}}"),
  ".skillset/plugins/one/skills/a/references/more.md": "More.\n",
  ".skillset/plugins/one/skills/b/SKILL.md": skill("b"),
  ".skillset/plugins/one/skillset.yaml": "skillset:\n  name: one\n  description: One.\n",
  ".skillset/plugins/two/skills/c/SKILL.md": skill("c"),
  ".skillset/plugins/two/skillset.yaml": "skillset:\n  name: two\n  description: Two.\n",
  ".skillset/rules/house.md": "Guidance.\n",
  ".skillset/shared/inner.md": "Inner.\n",
  ".skillset/shared/outer.md": "Outer.\n\n{{> shared:inner.md}}\n",
  ".skillset/skills/d/SKILL.md": skill("d", "{{> shared:inner.md}}"),
  // One finding for every skill, so that a selection has something to leave out.
  "skillset.lint.yaml": "version: 1\nrules: { eval/skill-coverage: warning }\n",
};

async function load(files: Record<string, string>) {
  const root = await createTestFixtureRoot("lint-selection-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return loadBuildGraph(root);
}

async function loadWithPolicy(files: Record<string, string>) {
  const graph = await load({ ...WORKSPACE, ...files });
  const policy = await loadLintPolicy(graph.rootPath);
  if (policy === undefined) throw new Error("expected a policy");
  return { graph, policy };
}

const KINDS = { "!": "ignored", "+": "added", "-": "deleted" } as const;

/** A path starts with `+`, `-` or `!` when it was added, deleted, or is ignored by Git. */
const changes = (...paths: string[]): LintChanges => ({
  paths: {
    state: "observed",
    value: paths.map((path) => {
      const mark = path[0];
      return mark === "!" || mark === "+" || mark === "-"
        ? { kind: KINDS[mark], path: path.slice(1) }
        : { kind: "modified", path };
    }),
  },
  since: "main",
});

async function select(paths: readonly string[], files: Record<string, string> = WORKSPACE) {
  const graph = await load(files);
  const policy = await loadLintPolicy(graph.rootPath);
  const report = await lintWorkspace(graph, { changes: changes(...paths), ...(policy === undefined ? {} : { policy }) });
  if (report.selection === undefined) throw new Error("expected a selection");
  return { report, selection: report.selection };
}

const ONE = "plugin:one";
const A = "plugin.one.skill:a";
const B = "plugin.one.skill:b";
const ownersOf = ({ findings }: LintReport) => findings.flatMap(({ owners }) => owners).toSorted();

describe("changed-only selection", () => {
  test.each([
    ["a skill", [".skillset/skills/d/SKILL.md"], ["workspace", "skill:d"]],
    ["a file beside a skill", [".skillset/plugins/one/skills/a/references/more.md"], ["workspace", ONE, A]],
    ["a file removed from a skill that is still there", ["-.skillset/skills/d/references/gone.md"], ["workspace", "skill:d"]],
    ["direct and transitive readers", [".skillset/shared/inner.md"], ["workspace", ONE, "skill:d", A]],
    ["readers through one shared file", [".skillset/shared/outer.md"], ["workspace", ONE, A]],
    ["a plugin's own file", [".skillset/plugins/one/README.md"], ["workspace", ONE]],
    ["a plugin manifest and its members", [".skillset/plugins/one/skillset.yaml"], ["workspace", ONE, A, B]],
    ["a rule", [".skillset/rules/house.md"], ["workspace", "rule:house"]],
    ["an ignored file, whose history is unknown", ["!.skillset/skills/d/SKILL.md"], ["workspace", "skill:d"]],
  ])("covers %s", async (_name, paths, units) => {
    const { report, selection } = await select(paths);
    expect(selection.units.toSorted()).toEqual(units.toSorted());
    expect(selection).toMatchObject({
      changedPaths: paths.map((path) => path.replace(/^[-!]/u, "")).toSorted(),
      missingEvidence: [],
      otherChangedPaths: 0,
      since: "main",
      unownedPaths: [],
    });
    expect(selection.everything).toBeUndefined();
    expect(report.status).toBe("passed");
    // Every finding here is a missing eval, one for each live skill.
    expect(ownersOf(report)).toEqual(units.filter((id) => id.includes("skill:")).toSorted());
    expect(selection.notSelected.warnings).toBe(4 - report.summary.warnings);
  });

  test.each([
    ["the workspace manifest", "skillset.yaml", "skillset.yaml changed"],
    ["a test declaration", ".skillset/tests/probe.yaml", ".skillset/tests/probe.yaml changed"],
    ["a workspace hook", ".skillset/hooks/a.json", ".skillset/hooks/a.json changed"],
    ["the workspace license", ".skillset/LICENSE.txt", ".skillset/LICENSE.txt changed"],
    ["an ignored manifest", "!skillset.yaml", "Git ignores skillset.yaml, so whether it changed is unknown"],
    ["a deleted shared file", "-.skillset/shared/gone.md", ".skillset/shared/gone.md was deleted"],
    ["a directory whose files Git doesn't list", ".skillset/skills/d/", "Git lists .skillset/skills/d/ but not what changed inside it"],
    ["a directory around the source root", "!.skillset/", "Git lists .skillset/ but not what changed inside it"],
    ["a deleted skill", "-.skillset/plugins/one/skills/gone/SKILL.md", ".skillset/plugins/one/skills/gone/SKILL.md was deleted"],
  ])("selects everything for %s", async (_name, path, everything) => {
    const { report, selection } = await select([path]);
    expect(selection).toMatchObject({ everything, missingEvidence: [], notSelected: { errors: 0, units: 0, warnings: 0 } });
    expect(selection.units).toHaveLength(8);
    expect(report.status).toBe("passed");
  });

  test("a source file that nothing owns or reads selects nothing and is listed", async () => {
    const unread = [".skillset/shared/.gitkeep", ".skillset/shared/unused.md", ".skillset/skills/README.md"];
    const { report, selection } = await select(unread, {
      ...WORKSPACE,
      ...Object.fromEntries(unread.map((path) => [path, "Unread.\n"])),
    });
    expect(selection).toMatchObject({ changedPaths: unread, missingEvidence: [], units: [], unownedPaths: unread });
    expect(report.status).toBe("passed");
  });

  test("files that are not source are only counted", async () => {
    const { selection } = await select([
      "README.md",
      "!.skillset/cache/run.json",
      ".skillset/changes/ledger.jsonl",
      "+.skillset/snapshots/1/a.md",
      "+plugins/one/skills/a/SKILL.md",
    ]);
    expect(selection).toMatchObject({ changedPaths: [], ignoredPaths: 0, otherChangedPaths: 4, units: [] });
    expect(selection.everyRule).toBeUndefined();
  });

  test.each([
    ["+docs/new/page.md", ["workspace", "rule:house"]],
    ["-docs/guide.md", ["workspace", "rule:house"]],
    ["docs/guide.md", []],
    ["-AGENTS.md", ["workspace", "rule:house"]],
    ["+AGENTS.md", []],
    ["!AGENTS.override.md", ["workspace", "rule:house"]],
    ["vendor/", ["workspace", "rule:house"]],
  ])("%s outside the source root selects %j, because rules read the tree", async (path, units) => {
    const { selection } = await select([path]);
    expect(selection.units.toSorted()).toEqual(units.toSorted());
    expect(selection.everyRule).toBe(units.length === 0 ? undefined : "1 change outside the source root can add or remove what rules check");
    expect(selection).toMatchObject({ changedPaths: [], otherChangedPaths: 1 });
  });

  test("an unknown baseline is missing evidence", async () => {
    const report = await lintWorkspace(await load(WORKSPACE), {
      changes: { paths: { reason: "no such ref", state: "unavailable" }, since: "gone" },
    });
    expect(report).toMatchObject({
      selection: { missingEvidence: [{ code: "baseline-unavailable", message: "no such ref" }], notSelected: { units: 0 } },
      status: "incomplete",
    });
  });

  test("a failed render leaves readers unknown, reported once and not as unowned files", async () => {
    const { report, selection } = await select([".skillset/shared/inner.md"], {
      ...WORKSPACE,
      ".skillset/skills/d/SKILL.md": skill("d", "{{> shared:missing.md}}"),
    });
    expect(selection.missingEvidence.map(({ code }) => code)).toEqual(["references-unavailable"]);
    expect(report.status).toBe("incomplete");
    expect(report.unrecognized).toHaveLength(1);
  });

  test("an error outside the selection is counted, and one inside blocks", async () => {
    const files = { ...WORKSPACE, ".skillset/skills/d/SKILL.md": skill("d", "!`a; b`") };
    const outside = await select([".skillset/plugins/two/skills/c/SKILL.md"], files);
    expect(outside.report).toMatchObject({ status: "passed", summary: { errors: 0 } });
    expect(outside.selection.notSelected.errors).toBe(1);
    const inside = await select([".skillset/skills/d/SKILL.md"], files);
    expect(inside.report).toMatchObject({ status: "blocked", summary: { errors: 1 } });
    expect(inside.selection.notSelected.errors).toBe(0);
  });

  test("an advisory on a composed rule file is reported for each rule in it", async () => {
    const { report } = await select([".skillset/rules/style.md"], {
      ...WORKSPACE,
      ".skillset/RULES.md": "Front page.\n",
      ".skillset/rules/style.md": "{{> shared:big.md}}\n",
      ".skillset/shared/big.md": `${"x".repeat(260 * 1024)}\n`,
    });
    expect(report.findings.find(({ artifacts, ruleId }) =>
      artifacts?.[0] === "AGENTS.md" && ruleId === "rules/import-size"
    )).toMatchObject({
      owners: ["rule:RULES", "rule:house", "rule:style"],
      range: { path: ".skillset/RULES.md" },
    });
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "SET-647: a missing override path is not a link and an unreadable parent raises",
    async () => {
      const files = {
        ...WORKSPACE,
        ".skillset/rules/docs/guide.md": "Guidance.\n",
        "docs/page.md": "Page.\n",
      };
      const graph = await load(files);
      const clean = await lintWorkspace(graph, { changes: changes() });
      expect(clean.selection?.everything).toBeUndefined();

      const parent = join(graph.rootPath, "docs");
      await chmod(parent, 0o000);
      try {
        await expect(lintWorkspace(graph, { changes: changes() })).rejects.toMatchObject({
          code: "EACCES",
        });
      } finally {
        await chmod(parent, 0o755);
      }
    }
  );

  test("a plugin total is reported when one member changed", async () => {
    const { graph, policy } = await loadWithPolicy({
      "skillset.lint.yaml": "version: 1\nrules:\n  plugin/skill-count: { max: 1 }\n",
    });
    const report = await lintWorkspace(graph, { changes: changes(".skillset/plugins/one/skills/b/SKILL.md"), policy });
    expect(report.findings.map(({ ruleId }) => ruleId)).toContain("plugin/skill-count");
  });

  test("a policy file can affect everything, wherever it is", async () => {
    const { graph, policy } = await loadWithPolicy({
      "policies/team.yaml": "version: 1\n",
      "skillset.lint.yaml": "version: 1\nextends: [./policies/team.yaml]\n",
    });
    expect(lintedLocations(graph, policy)).toEqual(
      expect.arrayContaining(["policies/team.yaml", "skillset.lint.json", "skillset.lint.yaml"])
    );
    for (const [path, everything] of [
      ["policies/team.yaml", "policies/team.yaml changed"],
      ["-skillset.lint.json", "skillset.lint.json was deleted"],
      ["!skillset.lint.yaml", "Git ignores skillset.lint.yaml, so whether it changed is unknown"],
      ["policies/other.yaml", undefined],
    ] as const) {
      const { selection } = await lintWorkspace(graph, { changes: changes(path), policy });
      expect(selection?.everything).toBe(everything);
    }
  });

  test("a policy file in Skillset's own cache still counts when Git ignores it", async () => {
    const { graph, policy } = await loadWithPolicy({
      ".skillset/cache/team.yaml": "version: 1\n",
      "skillset.lint.yaml": "version: 1\nextends: [./.skillset/cache/team.yaml]\n",
    });
    for (const [path, everything] of [
      ["!.skillset/cache/team.yaml", "Git ignores .skillset/cache/team.yaml, so whether it changed is unknown"],
      ["!.skillset/cache/", "Git lists .skillset/cache/ but not what changed inside it"],
      ["!.skillset/cache/other.yaml", undefined],
    ] as const) {
      const { selection } = await lintWorkspace(graph, { changes: changes(path), policy });
      expect(selection?.everything).toBe(everything);
    }
  });

  test("the comparison covers every unit, whichever ones are selected", async () => {
    const { graph, policy } = await loadWithPolicy({
      "skillset.lint.yaml": "version: 1\noverrides:\n  - files: ['.skillset/plugins/two/**']\n    rules: { eval/skill-coverage: error }\n",
    });
    const compare = async (before: LintChanges["policy"]) =>
      (await lintWorkspace(graph, { changes: { ...changes(), ...(before === undefined ? {} : { policy: before }) }, policy })).selection;
    expect(await compare({ state: "observed", value: [] })).toMatchObject({
      policyChanges: { state: "observed", value: [{ ruleId: "eval/skill-coverage", units: ["plugin.two.skill:c"] }] },
      units: [],
    });
    expect((await compare({ state: "observed", value: policy }))?.policyChanges).toEqual({ state: "observed", value: [] });
    const gone = { reason: "gone", state: "unavailable" } as const;
    expect(await compare(gone)).toMatchObject({
      everything: "the lint policy at main can't be read, so what it changed is unknown",
      missingEvidence: [],
      policyChanges: gone,
    });
    expect(await compare(undefined)).not.toHaveProperty("policyChanges");
  });
});

/** One file for each kind of source the compiler reads, and a unit that must be selected when it changes. */
const LAYOUT = {
  "skillset.yaml": ["plugin:kit", "skillset:\n  name: layout\ncompile:\n  targets: [claude, codex, cursor]\n"],
  ".skillset/LICENSE.txt": ["plugin:kit", "License.\n"],
  ".skillset/RULES.md": ["rule:RULES", "Guidance.\n"],
  ".skillset/_claude/settings.json": ["claude.settingsjson:settings.json", "{}\n"],
  ".skillset/hooks/root.json": ["plugin:kit", `{"SessionStart": [{"hooks": [{"command": "true", "type": "command"}]}]}\n`],
  ".skillset/plugins/kit/LICENSE.txt": ["plugin:kit", "License.\n"],
  ".skillset/plugins/kit/README.md": ["plugin:kit", "Kit.\n"],
  ".skillset/plugins/kit/_cursor/note.txt": ["plugin:kit", "Native.\n"],
  ".skillset/plugins/kit/commands/go.md": ["plugin:kit", "---\ndescription: Go.\n---\n\nGo.\n"],
  ".skillset/plugins/kit/scripts/run.sh": ["plugin:kit", "#!/bin/sh\n"],
  ".skillset/plugins/kit/shared/part.md": ["plugin.kit.skill:cut", "Part.\n"],
  ".skillset/plugins/kit/skills/cut/SKILL.md": ["plugin.kit.skill:cut", skill("cut", "{{> plugin:part.md}}")],
  ".skillset/plugins/kit/skills/cut/_claude/extra.md": ["plugin.kit.skill:cut", "Extra.\n"],
  ".skillset/plugins/kit/skills/cut/evals/evals.json": ["plugin.kit.skill:cut", "{}\n"],
  ".skillset/plugins/kit/skillset.yaml": ["plugin.kit.skill:cut", "skillset:\n  name: kit\n  description: Kit.\n"],
  ".skillset/plugins/kit/subagents/helper.md": ["plugin:kit", "---\nname: helper\ndescription: Help.\n---\n\nHelp.\n"],
  ".skillset/rules/docs/style.md": ["rule:docs/style", "Style.\n"],
  ".skillset/shared/guide.md": ["skill:solo", "Guide.\n"],
  ".skillset/skills/solo/SKILL.md": ["skill:solo", "---\nname: solo\ndescription: Use solo.\nresources:\n  - shared:guide.md\n---\n\nBody.\n"],
  ".skillset/skills/solo/scripts/run.sh": ["skill:solo", "#!/bin/sh\n"],
  ".skillset/subagents/reviewer.md": ["agent:reviewer", "---\nname: reviewer\ndescription: Review.\n---\n\nReview.\n"],
  ".skillset/subagents/reviewer/hooks/own.json": ["agent:reviewer", "{}\n"],
  ".skillset/tests.yaml": ["plugin:kit", "tests: {}\n"],
  ".skillset/tests/probe.yaml": ["plugin:kit", "{}\n"],
} as const satisfies Record<string, readonly [unit: string, content: string]>;

describe("every kind of source selects its unit", () => {
  // Selection depends on where a file is, so files whose content is checked elsewhere are only named here.
  const UNWRITTEN = [
    ".skillset/hooks/root.json",
    ".skillset/subagents/reviewer/hooks/own.json",
    ".skillset/tests.yaml",
    ".skillset/tests/probe.yaml",
    ".skillset/plugins/kit/skills/cut/evals/evals.json",
  ];
  const files = Object.fromEntries(
    Object.entries(LAYOUT).filter(([path]) => !UNWRITTEN.includes(path)).map(([path, [, content]]) => [path, content])
  );

  test.each(Object.entries(LAYOUT).map(([path, [unit]]) => [path, unit] as const))("%s selects %s", async (path, unit) => {
    const { report, selection } = await select([path], files);
    expect(selection.units).toContain(unit);
    expect(selection).toMatchObject({ changedPaths: [path], missingEvidence: [], unownedPaths: [] });
    expect(report.status).not.toBe("incomplete");
  });

  test("a native AGENTS.md is source, though it is outside the source root", async () => {
    const { ".skillset/RULES.md": _rules, ...rest } = files;
    const { selection } = await select(["AGENTS.md"], {
      ...rest,
      "AGENTS.md": "Guidance.\n",
      "skillset.yaml": "skillset:\n  name: layout\nworkspace:\n  nativeAgents: true\n",
    });
    expect(selection).toMatchObject({ changedPaths: ["AGENTS.md"], everything: "AGENTS.md changed" });
  });
});

describe("explaining a path", () => {
  test("a skill's evals belong to it", async () => {
    const graph = await load({
      ...WORKSPACE,
      ".skillset/skills/d/evals/evals.json": JSON.stringify({ evals: [{ expected_output: "Done.", id: 1, prompt: "Try it." }], skill_name: "d" }),
    });
    expect(await explainWithLint(graph.rootPath, ".skillset/skills/d/evals/evals.json")).toMatchObject({
      kind: "source-skill",
      notes: ["Evals for this skill."],
      lint: { state: "observed", value: { units: ["skill:d"] } },
    });
  });

  const files = {
    ...WORKSPACE,
    ".skillset/shared/inner.md": `${"x".repeat(20_001)}\n`,
  };

  test("a nested shared file lists its readers and what it adds to", async () => {
    const found = await explainLint(await load(files), ".skillset/shared/inner.md");
    expect(found.readers).toEqual({
      state: "observed",
      value: { characters: 20_002, direct: ["skill:d"], lines: 1, transitive: [A, "skill:d"] },
    });
    expect(found.units).toEqual([]);
    expect(found.findings.map(({ owners, ruleId }) => [ruleId, owners[0]]).toSorted()).toEqual([
      ["skill/body-characters", A],
      ["skill/body-characters", "skill:d"],
    ]);
  });

  test("a skill gives its own measurements and findings", async () => {
    const { graph, policy } = await loadWithPolicy(files);
    const found = await explainLint(graph, ".skillset/plugins/one/skills/b/SKILL.md", { policy });
    expect(found.units).toEqual([B]);
    expect(found.readers.state).toBe("absent");
    expect(found.facts.every(({ owners }) => owners.includes(B))).toBe(true);
    expect(found.findings.map(({ ruleId }) => ruleId)).toEqual(["eval/skill-coverage"]);
  });

  test("a file below a link does not add to the body", async () => {
    const graph = await load({
      ...WORKSPACE,
      ".skillset/shared/inner.md": "Inner.\n",
      ".skillset/shared/outer.md": `${"x".repeat(20_001)}\n\n@{{shared:references/page.md}}\n`,
      ".skillset/shared/references/page.md": "Page.\n\n{{> shared:inner.md}}\n",
      ".skillset/skills/d/SKILL.md": skill("d"),
    });
    const outer = await explainLint(graph, ".skillset/shared/outer.md");
    expect(outer.findings.map(({ ruleId }) => ruleId)).toEqual(["skill/body-characters"]);
    const inner = await explainLint(graph, ".skillset/shared/inner.md");
    expect(inner.readers).toMatchObject({ state: "observed", value: { transitive: [A] } });
    expect(inner.findings).toEqual([]);
  });

  test("a generated plugin manifest belongs to its plugin", async () => {
    const graph = await load(WORKSPACE);
    expect(await explainWithLint(graph.rootPath, "plugins/one/plugin.json")).toMatchObject({
      kind: "generated",
      lint: { state: "observed", value: { units: [ONE] } },
    });
  });

  test.each([
    ["with a front page", { ".skillset/RULES.md": "Front page.\n" }, ["rule:RULES", "rule:house", "rule:style"]],
    ["without one", {}, ["rule:house", "rule:style"]],
  ])("a composed rule file belongs to every rule in it, %s", async (_name, extra, units) => {
    const graph = await load({ ...WORKSPACE, ".skillset/rules/style.md": "Style.\n", ...extra });
    expect(await explainWithLint(graph.rootPath, "AGENTS.md")).toMatchObject({
      kind: "generated",
      lint: { state: "observed", value: { units } },
    });
  });

  test("explain shows what a path's rules do and where each option comes from", async () => {
    const { graph } = await loadWithPolicy({
      "skillset.lint.yaml": [
        "version: 1",
        "extends: [strict]",
        "overrides:",
        "  - { files: ['.skillset/skills/'], rules: { skill/body-lines: { max: 7 }, eval/skill-coverage: off } }",
      ].join("\n"),
    });
    const { lint } = await explainWithLint(graph.rootPath, ".skillset/skills/d/SKILL.md");
    if (lint?.state !== "observed") throw new Error("expected an explanation");
    const override = { kind: "policy", override: 0, path: "skillset.lint.yaml" };
    const unit = "skill:d";
    expect(lint.value.policy).toHaveLength(9);
    expect(lint.value.policy).toEqual(expect.arrayContaining([
      { origins: { severity: override }, ruleId: "eval/skill-coverage", severity: "off", unit },
      { max: 7, origins: { max: override, severity: { kind: "preset", name: "strict" } }, ruleId: "skill/body-lines", severity: "error", unit },
      { origins: { severity: { kind: "default" } }, ruleId: "skill/duplicate-description", severity: "warning", unit },
    ]));
  });

  test("a rendered path uses the sources it came from", async () => {
    const found = await explainLint(await load(files), "plugins/one/skills/b/SKILL.md", {
      sources: [".skillset/plugins/one/skills/b/SKILL.md"],
    });
    expect(found.units).toEqual([B]);
  });
});
