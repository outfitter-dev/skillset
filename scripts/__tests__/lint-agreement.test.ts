import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { lintWorkspace } from "@skillset/core/internal/lint-operation";
import { loadLintPolicy } from "@skillset/core/internal/lint-policy-files";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import { workbenchDiagnosticsFromLintFindings } from "../../packages/workbench/src/index";

import { createTestFixtureRoot } from "../test-helpers/fixture-root";
import { skillsetCliArgv } from "../test-helpers/skillset-cli";

const SKILL = ".skillset/skills/demo/SKILL.md";
const PARTIAL = ".skillset/shared/long.md";

test("the CLI and an editor report one problem from a partial in the same place", async () => {
  const root = await createTestFixtureRoot("lint-agreement-");
  const files = {
    "skillset.yaml": "skillset:\n  schema: 1\ncompile:\n  targets: [claude, codex]\n",
    "skillset.lint.yaml": "version: 1\noverrides:\n  - files: [.skillset/skills/]\n    rules: { skill/body-characters: { max: 9000, severity: error } }\n",
    // Neither file is over the limit alone; only the rendered skill is.
    [PARTIAL]: `${"x".repeat(6000)}\n`,
    [SKILL]: `---\nname: demo\ndescription: Use demo.\n---\n\n${"y".repeat(6000)}\n\n{{> shared:long.md}}\n`,
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }

  const cli = Bun.spawnSync([...skillsetCliArgv(), "check", "--only", "lint", "--json", "--root", root]);
  const { data, diagnostics } = JSON.parse(cli.stdout.toString());
  const isRule = ({ ruleId }: { readonly ruleId: string }) => ruleId.endsWith("skill/body-characters");
  const findings = data.findings.filter(isRule);
  const policy = await loadLintPolicy(root) ?? [];
  const editor = workbenchDiagnosticsFromLintFindings(
    (await lintWorkspace(await loadBuildGraph(root), { policy })).findings
  ).filter(isRule);

  expect([findings.length, editor.length]).toEqual([1, 1]);
  expect(findings[0]).toMatchObject({
    contributors: [{ path: PARTIAL }],
    range: { line: 8, path: SKILL },
    ruleId: "skill/body-characters",
    severity: "error",
    threshold: { max: 9000 },
  });
  expect(editor[0]).toMatchObject({
    location: findings[0].range,
    message: findings[0].message,
    ruleId: `lint/${findings[0].ruleId}`,
    severity: findings[0].severity,
  });
  expect(diagnostics.filter(({ code }: { code: string }) => code === findings[0].ruleId)).toMatchObject([
    { line: 8, message: findings[0].message, path: SKILL },
  ]);
});
