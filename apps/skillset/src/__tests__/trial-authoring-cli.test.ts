import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { LintDraftReport } from "@skillset/schema";

import { DRAFT_PATH, POLICY_PATH, WORKSPACE, WRONG_PACKAGE, PACKAGE_PATH } from "../../../../packages/core/src/__tests__/lint-draft-fixture";
import { parseTrialCommandRequest } from "../trial-args";
import { contractFixture, runSkillsetCli } from "./contract-test-helpers";

/** Every file under the root with its bytes, to show that a command wrote nothing. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of (await readdir(join(root, at), { withFileTypes: true })).toSorted((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) Object.assign(files, { [`${path}/`]: "" }, await tree(root, path));
    else files[path] = await readFile(join(root, path), "utf8");
  }
  return files;
}

const BLOCKS = {
  "lint/blocks/skillset.lint-package.yaml": "version: 1\nnamespace: blocks\nrules:\n  blocks/few:\n    subject: skill\n    count: codeBlockCount\n    max: 3\n    message: Few code blocks\n    examples: []\n",
};

describe("the steps of writing a rule, as commands", () => {
  test("trial facts lists each fact with what the workspace has", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    const { exitCode, stderr, stdout } = await runSkillsetCli("trial", "facts", "--root", root);

    expect([exitCode, stderr]).toEqual([0, ""]);
    expect(stdout).toContain("skill\n  bodyCharacters: count of characters, source and rendered, read with fact\n");
    expect(stdout).toContain("    source: 11 values read, such as 350 in .skillset/skills/a1/SKILL.md\n");
    expect(stdout).toContain("  headings: headings, source and rendered, read with heading\n");
    expect(stdout).toContain("  license: text, source and rendered, read with property\n");
    expect(stdout).toContain("    source: 0 values read; 11 that don't exist\n");
    expect(stdout).toContain("  bodyLines: count of lines, source and rendered, not for package rules\n");
    expect(stdout).toContain("skillset: 20 facts; every value in this workspace was read\n");
    expect(await tree(root)).toEqual(before);
  });

  test("trial check prints each problem with its file and line, and how to ask for a missing fact", async () => {
    const root = await contractFixture({ ...WORKSPACE, ...BLOCKS, "lint/wrong/skillset.lint-package.yaml": WRONG_PACKAGE.replaceAll("markers", "wrong") });
    const before = await tree(root);

    const valid = await runSkillsetCli("trial", "check", DRAFT_PATH, "--root", root);
    expect([valid.exitCode, valid.stderr]).toEqual([0, ""]);
    expect(valid.stdout).toContain(`draft ${DRAFT_PATH}: markers/alpha, markers/beta, skill/description-budget\n`);
    expect(valid.stdout).toContain("  ok    markers/alpha without it: expected a pass, got a pass\n");
    expect(valid.stdout).toContain(`skillset: ${DRAFT_PATH} is valid\n`);

    const wrong = await runSkillsetCli("trial", "check", "lint/wrong", "--root", root);
    expect(wrong.exitCode).toBe(1);
    expect(wrong.stdout).toContain("  WRONG wrong/beta wrong on purpose: expected a pass, got a finding\n");
    expect(wrong.stdout.replaceAll(/\s+/gu, " ")).toContain("error lint/wrong/skillset.lint-package.yaml:18:9: rules.wrong/beta.examples[2] expects a pass, but heading");

    const missing = await runSkillsetCli("trial", "check", "lint/blocks", "--root", root);
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout.replaceAll(/\s+/gu, " ")).toContain(`error lint/blocks/skillset.lint-package.yaml:6:12: rules.blocks/few.count must be a count of a skill`);
    expect(missing.stdout).toContain(`  skillset trial brief skill/codeBlockCount --kind count --reason "<what the rule should catch>"\n`);
    expect(missing.stdout.replaceAll(/\s+/gu, " ")).toContain("skillset: lint/blocks has 1 problem; reading a file stops at its first, so check again after each fix");
    expect(await tree(root)).toEqual(before);
    expect(PACKAGE_PATH in before).toBe(true);
  });

  test("trial brief prints the request and writes nothing", async () => {
    const root = await contractFixture(WORKSPACE);
    const before = await tree(root);
    const intent = "A skill should have at most three code blocks";
    // Run inside the workspace, to show that even there it leaves no file behind.
    const proc = Bun.spawn({
      cmd: [...(await import("../../../../scripts/test-helpers/skillset-cli")).skillsetCliArgv("trial", "brief", "skill/codeBlockCount", "--kind", "count", "--reason", intent)],
      cwd: root,
      env: process.env,
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);

    expect([exitCode, stderr]).toEqual([0, ""]);
    expect(stdout).toContain("missing fact skill/codeBlockCount (count)\n");
    expect(stdout).toContain(`intent ${intent}\n`);
    expect(stdout).toContain("proposed file proposals/code-block-count/skillset.lint-package.yaml\n");
    expect(stdout).toContain("        fact: codeBlockCount\n");
    expect(stdout).toContain("check it skillset trial check proposals/code-block-count\n");
    expect(stdout).toContain("an issue must say\n");
    expect(stdout).toContain("skillset: brief only; nothing was written, and this is not a rule\n");
    expect(await tree(root)).toEqual(before);

    const exists = await runSkillsetCli("trial", "brief", "skill/license", "--kind", "text", "--reason", "A license");
    expect(exists.exitCode).toBe(0);
    expect(exists.stdout).toContain("fact exists skill/license (text)\n");
    expect(exists.stdout).toContain("skillset: the fact exists, so there is nothing to ask for\n");
    expect(exists.stdout).not.toContain("proposed file");

    const refused = await runSkillsetCli("trial", "brief", "rules/owner", "--kind", "text", "--reason", "An owner");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("skillset: lint brief: a rule in a package judges a plugin, a skill, or the workspace");
  });

  test("an adoption prints what to remove to undo it", async () => {
    const root = await contractFixture(WORKSPACE);
    const args = ["trial", DRAFT_PATH, "--adopt", "markers/alpha", "--adopt", "skill/description-budget", "--root", root];
    const { digest } = (JSON.parse((await runSkillsetCli(...args, "--json")).stdout) as { readonly data: LintDraftReport }).data;
    const { exitCode, stdout } = await runSkillsetCli(...args, "--reviewed", digest, "--yes");

    expect(exitCode).toBe(0);
    const text = stdout.replaceAll(/\s+/gu, " ");
    expect(text).toContain(`to undo remove packages.markers (adoption wrote ./lint/markers, from ${DRAFT_PATH}, package lint/markers)`);
    expect(text).toContain(`remove rules.markers/alpha (adoption wrote warning, from ${DRAFT_PATH}, package lint/markers)`);
    expect(text).toContain(`remove rules.skill/description-budget (adoption wrote max 300, from ${DRAFT_PATH})`);
    expect(text).toContain(`Edit ${POLICY_PATH} by hand.`);
    expect(text).toContain(`skillset: adopted 2 rules into ${POLICY_PATH}`);
  });
});

describe("trial arguments", () => {
  const parse = (...args: readonly string[]) => parseTrialCommandRequest(["trial", ...args], { cwd: "/work" });

  test("reads each route", () => {
    expect(parse("facts", "--json")).toEqual({ jsonOutput: true, rootPath: "/work", subcommand: "facts" });
    expect(parse("check", "lint/acme", "--root", "repo")).toEqual({ jsonOutput: false, path: "lint/acme", rootPath: "/work/repo", subcommand: "check" });
    expect(parse("brief", "skill/codeBlockCount", "--kind=count", "--reason", "Few blocks", "--json")).toEqual({
      jsonOutput: true,
      request: { intent: "Few blocks", kind: "count", name: "codeBlockCount", subject: "skill" },
      rootPath: "/work",
      subcommand: "brief",
    });
    expect(parse("serve")).toEqual({ rootPath: "/work", subcommand: "serve", write: false });
    expect(parse("serve", "--write", "--root", "/repo")).toEqual({ rootPath: "/repo", subcommand: "serve", write: true });
    // A draft with a route's name is still reachable by its path.
    expect(parse("./facts")).toMatchObject({ draftPath: "./facts", yes: false });
    expect(parse("drafts/facts.yaml")).toMatchObject({ draftPath: "drafts/facts.yaml" });
  });

  test("refuses what a route doesn't take", () => {
    for (const [args, message] of [
      [["facts", "extra"], "skillset: trial facts accepts no positional argument"],
      [["facts", "--yes"], "skillset: trial facts only supports --json, and --root; received --yes"],
      [["check"], "skillset: trial check requires <path>"],
      [["check", "a", "b"], "skillset: trial check accepts exactly <path>"],
      [["check", "a", "--adopt", "x"], "skillset: trial check only supports --json, and --root; received --adopt"],
      [["brief", "--kind", "count", "--reason", "x"], "skillset: trial brief requires <subject>/<name>"],
      [["brief", "codeBlockCount", "--kind", "count", "--reason", "x"], `skillset: name the fact as <subject>/<name>, such as skill/codeBlockCount; received "codeBlockCount"`],
      [["brief", "skill/x", "--reason", "x"], "skillset: trial brief requires --kind count or --kind text"],
      [["brief", "skill/x", "--kind", "number", "--reason", "x"], "skillset: trial brief --kind must be count or text; received number"],
      [["brief", "skill/x", "--kind", "count"], "skillset: trial brief requires --reason with what the rule should catch"],
      [["brief", "skill/x", "--kind", "count", "--reason", "x", "--root", "."], "skillset: trial brief only supports --kind, --reason, and --json; received --root"],
      [["serve", "--yes"], "skillset: trial serve only supports --write, and --root; received --yes"],
      [["serve", "--write=1"], "--write"],
      [["serve", "drafts/x.yaml"], "skillset: trial serve accepts no positional argument"],
      [[], "skillset: trial requires <draft-path>, or one of facts, check, brief, and serve"],
    ] as const) {
      expect(() => parse(...args), args.join(" ")).toThrow(message);
    }
  });
});
