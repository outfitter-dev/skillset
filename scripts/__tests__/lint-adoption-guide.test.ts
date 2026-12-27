import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { workshop } from "../../packages/core/src/__tests__/source-refactor-fixture";
import { skillsetCliArgv } from "../test-helpers/skillset-cli";

const GUIDE = resolve(import.meta.dir, "../../docs/guides/lint-adoption.md");

/** What the guide's `@team/lint-rules` stands for: one rule on files, on in the preset the guide extends. */
const TEAM_PACKAGE = {
  namespace: "team",
  presets: { "team/recommended": { extends: ["lean"], rules: { "team/few-files": "warning" } } },
  rules: {
    "team/few-files": {
      count: "fileCount",
      examples: [
        { expect: "pass", facts: { fileCount: 2 }, name: "at the limit" },
        { expect: "finding", facts: { fileCount: 3 }, name: "one over" },
      ],
      max: 2,
      message: "A skill should ship few files",
      subject: "skill",
    },
  },
  version: 1,
};

/** The YAML files the guide shows, by the path in each file's first comment. */
function guideFiles(guide: string): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const [, path, body] of guide.matchAll(/```yaml\n# (\S+)\n([\s\S]*?)```/gu)) {
    if (path !== undefined && body !== undefined) files.set(path, body);
  }
  return files;
}

/** Runs a command the guide shows, with the reviewed digest in place of the guide's placeholder. */
function skillset(guide: string, root: string, ...args: readonly string[]) {
  const shown = `skillset ${args.join(" ").replace(/sha256:[0-9a-f]{64}/u, "sha256:<digest>")}\n`;
  expect(guide, `the guide shows: ${shown}`).toContain(shown);
  const run = Bun.spawnSync(skillsetCliArgv(...args, "--root", root), { cwd: root, stderr: "pipe", stdout: "pipe" });
  return { exit: run.exitCode, text: `${run.stdout.toString()}${run.stderr.toString()}` };
}

/** The digest in the command a preview ends with. A refactor plan prints others before it. */
function digestOf(text: string): string {
  return /--reviewed (sha256:[0-9a-f]{64})/u.exec(text)?.[1] ?? "no digest";
}

async function put(root: string, path: string, body: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), body);
}

test("the adoption guide's files and commands work in the order it gives them", async () => {
  const guide = await readFile(GUIDE, "utf8");
  const files = guideFiles(guide);
  expect([...files.keys()]).toEqual(["lint/shop/skillset.lint-package.yaml", "drafts/examples.yaml", "skillset.lint.yaml"]);
  const root = await workshop();
  const run = (...args: readonly string[]) => skillset(guide, root, ...args);
  for (const path of ["lint/shop/skillset.lint-package.yaml", "drafts/examples.yaml"]) await put(root, path, files.get(path) ?? "");

  expect(run( "check", "--only", "lint").exit).toBe(0);
  expect(run( "trial", "facts").text).toContain("headings");
  expect(run( "trial", "check", "lint/shop").exit).toBe(0);
  expect(run( "trial", "check", "drafts/examples.yaml").exit).toBe(0);

  const preview = run( "trial", "drafts/examples.yaml");
  expect(preview.exit, preview.text).toBe(0);
  expect(existsSync(join(root, "skillset.lint.yaml"))).toBe(false);
  const adopted = run( "trial", "drafts/examples.yaml", "--adopt", "shop/has-examples", "--reviewed", digestOf(preview.text), "--yes");
  expect(adopted.exit, adopted.text).toBe(0);
  expect(adopted.text).toContain("to undo");
  expect(run( "check", "--only", "lint").text).toContain("shop/has-examples");

  // The shared policy the guide shows next, with a stand-in for the installed package.
  await put(root, "node_modules/@team/lint-rules/package.json", JSON.stringify({ name: "@team/lint-rules", version: "1.2.0" }));
  await put(root, "node_modules/@team/lint-rules/skillset.lint-package.json", JSON.stringify(TEAM_PACKAGE));
  await put(root, "skillset.lint.yaml", files.get("skillset.lint.yaml") ?? "");
  const shared = run( "check", "--only", "lint");
  expect(shared.exit, shared.text).toBe(0);
  expect(shared.text).not.toContain("team/few-files");
  // The override exempts patch-tube and leaves the other two.
  expect(shared.text).toContain("shop/has-examples (2)");
  expect(shared.text).not.toContain("skills/patch-tube/");
  expect(run("explain", ".skillset/skills/tune-gears/SKILL.md").text).toContain("team/recommended");

  const fold = ["refactor", "fold", ".skillset/skills/true-wheel", ".skillset/skills/tune-gears/references/true-wheel.md"];
  const plan = run( ...fold);
  expect(plan.exit, plan.text).toBe(0);
  const written = run( ...fold, "--reviewed", digestOf(plan.text), "--yes");
  expect(written.exit, written.text).toBe(0);
  await appendFile(join(root, ".skillset/skills/tune-gears/SKILL.md"), "\nWhen the wheel wobbles, follow [true a wheel](references/true-wheel.md).\n");
  expect(run( "build", "--yes").exit).toBe(0);
  expect(run( "check").exit).toBe(0);
  // The refactor plan doesn't run the policy: the other skill now ships more files.
  const after = run( "check", "--only", "lint");
  expect(after.text).toMatch(/team\/few-files[^\n]*\n\s+\S*tune-gears/u);
}, 180_000);
