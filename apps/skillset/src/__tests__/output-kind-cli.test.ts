import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset } from "@skillset/core";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { parseCliRequest } from "../cli-args";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const context = { cwd: "/workspace/repo" };

test("output kinds repeat and reserve scope for hook destinations", () => {
  for (const route of [["build"], ["diff"], ["list"], ["explain", "AGENTS.md"], ["check"]]) {
    const parsed = parseCliRequest([...route, "--only", "skills", "--only=instructions", "--only", "skills"], context);
    expect(parsed.request).toMatchObject({ options: { scopes: ["repo", "project"] } });
    for (const value of ["repo", "project", "user", "all", "skills,plugins"]) {
      expect(() => parseCliRequest([...route, "--only", value], context)).toThrow("expected --only");
    }
    expect(() => parseCliRequest([...route, "--scope", "plugins"], context)).toThrow("unknown option --scope");
  }
  expect(() => parseCliRequest(["check", "--only", "outputs", "--only", "skills"], context)).toThrow("cannot be combined");
  expect(() => parseCliRequest(["change", "add", "--scope", "skill:demo", "--bump", "patch"], context)).toThrow("unknown option --scope");
  expect(() => parseCliRequest(["new", "skill", "demo", "--scope", "repo"], context)).toThrow("unknown option --scope");
  expect(() => parseCliRequest(["hooks", "setup", "--target", "claude", "--scope", "project"], context)).toThrow("use --scope local");
  expect(() => parseCliRequest(["hooks", "setup", "--target", "codex", "--scope", "local"], context)).toThrow("use --scope local");
});

test("filtered output checks report selected drift and builds preserve other output", async () => {
  const root = await createTestFixtureRoot("output-kind-cli-");
  const files = normalizeSkillsetFixtureFiles({
    "skillset.yaml": "skillset:\n  name: output-kind-fixture\nclaude: true\ncodex: true\n",
    ".skillset/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo.\n---\n\nOriginal skill.\n",
    ".skillset/rules/guide.md": "---\nname: guide\ndescription: Guide.\n---\n\nOriginal rule.\n",
  });
  for (const [name, content] of Object.entries(files)) await Bun.write(join(root, name), content);
  await buildSkillset(root);
  const guidance = join(root, "AGENTS.md");
  await writeFile(guidance, "An intentional destination edit.\n");
  expect((await run("check", "--root", root, "--only", "skills")).code).toBe(0);
  expect((await run("check", "--root", root, "--only", "outputs")).code).toBe(1);
  expect((await run("check", "--root", root, "--only", "instructions")).code).toBe(1);
  await writeFile(join(root, ".skillset/skills/demo/SKILL.md"), files[".skillset/skills/demo/SKILL.md"]!.replace("Original skill", "Updated skill"));
  expect((await run("check", "--root", root, "--only", "skills")).code).toBe(1);
  expect((await run("build", "--root", root, "--only", "skills", "--yes")).code).toBe(0);
  expect(await readFile(guidance, "utf8")).toBe("An intentional destination edit.\n");
  expect((await run("check", "--root", root, "--only", "skills")).code).toBe(0);
  expect((await run("check", "--root", root, "--only", "outputs")).code).toBe(1);
});

test("skills-only builds and checks retain unsupported standalone hook diagnostics", async () => {
  const root = await createTestFixtureRoot("output-kind-hook-cli-");
  const files = normalizeSkillsetFixtureFiles({
    "skillset.yaml": "skillset:\n  name: output-kind-hooks\nclaude: false\ncodex: true\ncursor: false\n",
    ".skillset/skills/writer/SKILL.md": "---\nname: writer\ndescription: Demo writer.\nhooks:\n  Stop:\n    - local-stop\n---\n\nBody.\n",
    ".skillset/skills/writer/hooks/local-stop.json": JSON.stringify({ events: ["Stop"], run: { command: "echo skill" } }),
    ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo\n",
    ".skillset/plugins/demo/skills/example/SKILL.md": "---\nname: example\ndescription: Plugin example.\n---\n\nPlugin skill.\n",
  });
  for (const [name, content] of Object.entries(files)) await Bun.write(join(root, name), content);
  for (const args of [["build", "--yes"], ["check"]]) {
    const { code, result } = await run(...args, "--root", root, "--only", "skills");
    expect(code).toBe(1);
    expect(JSON.stringify(result)).toContain("Codex has no faithful skill-local hook destination");
  }
  const plugin = await run("build", "--yes", "--root", root, "--only", "plugins");
  expect(plugin.code).toBe(0);
  expect(JSON.stringify(plugin.result)).not.toContain("adaptive-hook-destination-unsupported");
});

async function run(...args: string[]) {
  const child = Bun.spawn([...skillsetCliArgv(), ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  const result = JSON.parse(stdout);
  expect(result.exitCode).toBe(code);
  return { code, result };
}
