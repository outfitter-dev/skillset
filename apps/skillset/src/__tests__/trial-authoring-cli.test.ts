import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { LintDraftReport } from "@skillset/schema";

import { DRAFT_PATH, POLICY_PATH, WORKSPACE, WRONG_PACKAGE, PACKAGE_PATH } from "../../../../packages/core/src/__tests__/lint-draft-fixture";
import { BREAKING, DETAIL, FIX_WORKSPACE, GUIDE, MOVING, patchOf } from "../../../../packages/core/src/__tests__/lint-fix-fixture";
import { parseTrialCommandRequest } from "../trial-args";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";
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

  test("trial check prints an example that breaks its promise, and what is unknown about one", async () => {
    const pack = (example: string) => `version: 1
namespace: catalog
rules:
  catalog/described:
    subject: skill
    when: { property: description, phase: source, present: false }
    message: A skill says when to use it
    examples:
      - { properties: { description: null }, expect: finding }
      - { name: an entry, promise: policy, ${example}, expect: pass }
presets:
  catalog/short: { rules: { skill/description-budget: { max: 300 } } }
  catalog/team: { extends: [catalog/short] }
`;
    const root = await contractFixture({
      ...WORKSPACE,
      "lint/long/skillset.lint-package.yaml": pack(`properties: { description: ${"x".repeat(380)} }`),
      "lint/plain/skillset.lint-package.yaml": pack("properties: { description: Use it }"),
    });
    const broken = await runSkillsetCli("trial", "check", "lint/long", "--root", root);
    expect(broken.exitCode).toBe(1);
    const text = broken.stdout.replaceAll(/\s+/gu, " ");
    expect(text).toContain("BROKEN catalog/described an entry under catalog/team: reported by skill/description-budget");
    expect(text).toContain("under catalog/team skill/description-budget reports it: descriptionCharacters is 380, over the limit of 300 (set by catalog/short; catalog/team extends catalog/short)");

    const unknown = await runSkillsetCli("trial", "check", "lint/plain", "--root", root);
    expect(unknown.exitCode).toBe(0);
    expect(unknown.stdout).toContain("  unknown catalog/described an entry under catalog/team\n");
    expect(unknown.stdout).toContain("    skill/body-lines: the example doesn't give bodyLines (source)\n");
  });

  test("trial check puts a name into a command only when trial brief takes it, and prints no control character", async () => {
    const names = ["x; touch pwned #", "$(touch pwned)", "two\\nlines", "clear\\e[2J", "code-blocks", ""];
    const rules = names.map((name, index) => `  bad/r${index}: { subject: skill, when: { fact: "${name}", gt: 1 }, message: x, examples: [] }\n`);
    const root = await contractFixture({
      ...WORKSPACE,
      "lint/bad/skillset.lint-package.yaml": `version: 1\nnamespace: bad\nrules:\n${rules.join("")}  "bad/\\e[2J\\nskillset: is valid": { subject: skill, count: codeBlockCount }\n`,
    });
    const { exitCode, stdout } = await runSkillsetCli("trial", "check", "lint/bad", "--root", root);
    expect(exitCode).toBe(1);
    expect(stdout.match(/^ +skillset trial brief .*$/gmu)).toEqual([`  skillset trial brief skill/codeBlockCount --kind count --reason "<what the rule should catch>"`]);
    const text = stdout.replaceAll(/\s+/gu, " ");
    expect(text).toContain(`bad/r1 needs a count of the skill named "$(touch pwned)", which no fact can be named.`);
    expect(text).toContain(String.raw`bad/r2 needs a count of the skill named "two\nlines"`);
    expect(text).toContain(String.raw`bad/r3 needs a count of the skill named "clear\u001b[2J"`);
    expect(text).toContain(String.raw`bad/\u{1b}[2J skillset: is valid needs skill/codeBlockCount`);
    expect(stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(stdout).not.toMatch(/^skillset: is valid/mu);
  });

  test("trial facts prints a sample from the workspace with no control character", async () => {
    const root = await contractFixture({ ...WORKSPACE, ".skillset/skills/a1/SKILL.md": `---\nname: a1\ndescription: "Use \\x7F\\u202E\\e[2J it."\n---\n\nBody.\n` });
    const { stdout } = await runSkillsetCli("trial", "facts", "--root", root);
    expect(stdout).toContain(String.raw`"Use \u{7f}\u{202e}\u001b[2J it."`);
    expect(stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  test("says nothing when standard output is closed", async () => {
    const root = await contractFixture(WORKSPACE);
    for (const args of [["facts"], ["check", DRAFT_PATH], ["check", DRAFT_PATH, "--json"], [DRAFT_PATH], ["serve"]]) {
      const proc = Bun.spawn({
        cmd: ["sh", "-c", `{ "$@"; echo "exit $?" >&2; } | :`, "sh", ...skillsetCliArgv("trial", ...args, "--root", root)],
        env: process.env,
        stderr: "pipe",
        stdin: "pipe",
        stdout: "ignore",
      });
      if (args[0] === "serve") {
        // The input stays open, so the server has to end on its own once nobody can read its answer.
        proc.stdin.write(`{"id":1,"jsonrpc":"2.0","method":"ping"}\n{"id":2,"jsonrpc":"2.0","method":"ping"}\n`);
        proc.stdin.flush();
      }
      const stderr = await new Response(proc.stderr).text();
      expect([args[0], stderr.replace(/^skillset: serving .*\n/u, "")]).toEqual([args[0], "exit 0\n"]);
      proc.stdin.end();
    }
  }, 60_000);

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

    const other = await runSkillsetCli("trial", "brief", "skill/headings", "--kind", "count", "--reason", "Few headings");
    expect(other.exitCode).toBe(0);
    expect(other.stdout).toContain("fact of another kind skill/headings (count)\n");
    expect(other.stdout).toContain("facts a skill has\n");
    expect(other.stdout).not.toContain("nothing to ask for");
    expect(other.stdout).not.toContain("Write the rule with");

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

  test("an adoption that replaces a setting prints what to set it back to", async () => {
    const root = await contractFixture({ ...WORKSPACE, [POLICY_PATH]: "version: 1\nrules:\n  skill/description-budget: { max: 500, severity: error }\n" });
    const args = ["trial", DRAFT_PATH, "--adopt", "skill/description-budget", "--root", root];
    const { digest } = (JSON.parse((await runSkillsetCli(...args, "--json")).stdout) as { readonly data: LintDraftReport }).data;
    const { stdout } = await runSkillsetCli(...args, "--reviewed", digest, "--yes");
    expect(stdout.replaceAll(/\s+/gu, " ")).toContain(`to undo set rules.skill/description-budget back to error, max 500 (adoption wrote error, max 300, from ${DRAFT_PATH})`);
  });
});

describe("skillset trial fix", () => {
  test("prints what each fix changes and which one works, and writes nothing", async () => {
    const root = await contractFixture({
      ...FIX_WORKSPACE,
      "cut.patch": await patchOf(FIX_WORKSPACE, BREAKING),
      "move.patch": await patchOf(FIX_WORKSPACE, MOVING),
    });
    const before = await tree(root);
    const both = await runSkillsetCli("trial", "fix", "cut.patch", "move.patch", "--root", root);
    expect([both.exitCode, both.stderr]).toEqual([0, ""]);
    const text = both.stdout.replaceAll(/\s+/gu, " ");
    expect(text).toContain(`cut.patch: REGRESSION changed ${GUIDE} removed ${DETAIL}`);
    expect(text).toContain(`adds error skill/bundle-link-missing ${GUIDE}: bundle Markdown link "references/detail.md"`);
    expect(text).toContain(`move.patch: works changed ${GUIDE} changed ${DETAIL} removes warning skill/body-characters ${GUIDE}: body is 298 characters; the limit is 200`);
    expect(text).toContain("skillset: move.patch works; nothing was written, so apply the one you choose yourself");

    const one = await runSkillsetCli("trial", "fix", "cut.patch", "--json", "--root", root);
    expect(one.exitCode).toBe(1);
    expect(JSON.parse(one.stdout)).toMatchObject({
      command: "trial fix",
      data: { status: "blocked", works: [] },
      diagnostics: [{ code: "lint.fix-regression" }],
      ok: false,
    });
    expect(await tree(root)).toEqual(before);
  });

  test("trial replay shows each snapshot, and exits 2 while one is missing", async () => {
    const root = await contractFixture({ ...WORKSPACE, "drafts/size.yaml": "version: 1\nrules:\n  skill/body-characters: { max: 39 }\n" });
    const before = await tree(root);
    const one = await runSkillsetCli("trial", "replay", "drafts/size.yaml", "--fixture", ".", "--root", root);
    expect([one.exitCode, one.stderr]).toEqual([0, ""]);
    expect(one.stdout).toContain("fixture .: judged, ");
    expect(one.stdout.replaceAll(/\s+/gu, " ")).toContain("skill/body-characters: 1 finding, 11 judged; largest skill:a5 40, ");
    expect(one.stdout).toContain("skillset: judged 1 snapshot; nothing was written\n");

    const both = await runSkillsetCli("trial", "replay", "drafts/size.yaml", "--fixture", ".", "--fixture", "gone", "--json", "--root", root);
    expect(both.exitCode).toBe(2);
    expect(JSON.parse(both.stdout)).toMatchObject({
      data: { schema: "skillset.lint.replay@1", snapshots: [{ state: "judged" }, { state: "missing" }], status: "incomplete" },
      diagnostics: [{ code: "lint.replay-missing" }],
    });
    expect(await tree(root)).toEqual(before);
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
    expect(parse("fix", "a.patch", "b.patch")).toEqual({ jsonOutput: false, paths: ["a.patch", "b.patch"], rootPath: "/work", subcommand: "fix" });
    expect(parse("serve")).toEqual({ rootPath: "/work", subcommand: "serve", write: false });
    expect(parse("serve", "--write", "--root", "/repo")).toEqual({ rootPath: "/repo", subcommand: "serve", write: true });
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
      [[], "skillset: trial requires <draft-path>, or one of facts, check, brief, fix, replay, compare, and serve"],
      [["compare"], "skillset: trial compare requires --at for the earlier revision, and takes one more for the later"],
      [["compare", "--at", "a", "--at", "b", "--at", "c"], "takes one more for the later"],
      [["replay", "--at", "main"], "skillset: trial replay requires <draft-path>"],
      [["replay", "a.yaml"], "skillset: trial replay requires a snapshot; name a Git revision with --at, or a directory with --fixture"],
      [["fix"], "skillset: trial fix requires at least one <patch>"],
      [["fix", "a.patch", "--yes"], "skillset: trial fix only supports --json, and --root; received --yes"],
    ] as const) {
      expect(() => parse(...args), args.join(" ")).toThrow(message);
    }
  });
});
