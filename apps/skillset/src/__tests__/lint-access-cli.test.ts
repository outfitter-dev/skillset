import { describe, expect, test } from "bun:test";
import { chmod, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import type { LintReport } from "@skillset/schema";

import { tempEntriesLeftBy } from "../../../../scripts/test-helpers/fixture-root";
import { runTestGit } from "../../../../scripts/test-helpers/git-remote";
import { commitFixture, contractFixture, runGit, runSkillsetCli } from "./contract-test-helpers";

const RULE = "workspace/grant-widened";
const skill = (name: string, extra = "", body = "Body.") => `---\nname: ${name}\ndescription: Use ${name}.\n${extra}---\n\n${body}\n`;
const MANUAL = "implicit_invocation: false\n";
const DEPLOY = ".skillset/skills/deploy/SKILL.md";
const FILES = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  [DEPLOY]: skill("deploy", MANUAL),
  ".skillset/skills/review/SKILL.md": skill("review"),
  "skillset.lint.yaml": `version: 1\nrules: { ${RULE}: error }\n`,
};

async function repository(files: Record<string, string> = FILES) {
  const root = await contractFixture(files);
  await commitFixture(root);
  return root;
}

async function lint(root: string, since = "HEAD") {
  const result = await runSkillsetCli("check", "--only", "lint", "--json", "--root", root, "--since", since);
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout).data as LintReport;
  return {
    coverage: report.coverage.find(({ ruleId }) => ruleId === RULE),
    exitCode: result.exitCode,
    findings: report.findings.filter(({ ruleId }) => ruleId === RULE),
    report,
  };
}

describe("access compared with a baseline", () => {
  test("a skill that no longer waits for a person blocks, and a harmless edit does not", async () => {
    const root = await repository();
    await Bun.write(join(root, DEPLOY), skill("deploy", MANUAL, "Clearer body."));
    const harmless = await lint(root);
    expect(harmless).toMatchObject({ coverage: { state: "ran" }, exitCode: 0, findings: [] });

    await Bun.write(join(root, DEPLOY), skill("deploy"));
    // Staged, so a baseline read through the real index would show.
    await runGit(root, "add", DEPLOY);
    await runGit(root, "config", "core.hooksPath", ".git/hooks");
    const hook = join(root, ".git/hooks/post-index-change");
    await Bun.write(hook, "#!/bin/sh\ntouch written-by-hook\n");
    await chmod(hook, 0o755);
    // Newer Git also takes hooks from its config, and any Git can run a file monitor or a filter from there.
    await runGit(root, "config", "hook.extra.command", "touch written-by-config-hook");
    await runGit(root, "config", "hook.extra.event", "post-index-change");
    const { leftovers, result: { exitCode, findings } } = await tempEntriesLeftBy("skillset-baseline-", () => lint(root));
    expect(leftovers).toEqual([]);
    expect(exitCode).toBe(1);
    expect(findings).toMatchObject([{
      message: "claude, codex: no longer waits for a person to invoke it",
      owners: ["skill:deploy"],
      range: { path: DEPLOY },
      severity: "error",
    }]);
    // Reading the baseline leaves the index and the working tree alone.
    await rm(hook);
    await runGit(root, "config", "--remove-section", "hook.extra");
    expect(await runTestGit(root, "status", "--porcelain")).toBe(`M  ${DEPLOY}`);
  });

  test("a workspace below the top of the repository", async () => {
    const top = await repository(Object.fromEntries(Object.entries(FILES).map(([path, text]) => [`tools/my agents/${path}`, text])));
    const root = join(top, "tools/my agents");
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    expect(await lint(root)).toMatchObject({ exitCode: 1, findings: [{ owners: ["skill:deploy"] }] });
  });

  test("the text report names a unit that a rename left without a comparison", async () => {
    const root = await repository();
    await rename(join(root, ".skillset/skills/deploy"), join(root, ".skillset/skills/ship"));
    await Bun.write(join(root, ".skillset/skills/ship/SKILL.md"), skill("ship"));
    const { stdout } = await runSkillsetCli("check", "--only", "lint", "--root", root, "--since", "HEAD");
    expect(stdout).toContain("access not compared for what is new since the baseline\n    skill:ship");
  });

  test("a config that is a symbolic link at the baseline makes the comparison incomplete", async () => {
    const { "skillset.yaml": config, ...files } = FILES;
    const root = await contractFixture({ ...files, "config/skillset.yaml": config });
    await symlink(join(root, "config/skillset.yaml"), join(root, "skillset.yaml"));
    await commitFixture(root);
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    expect(await lint(root)).toMatchObject({ coverage: { state: "incomplete" }, exitCode: 2 });
  });

  test("the baseline is where the branch left the ref", async () => {
    const root = await repository();
    await runGit(root, "branch", "base");
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    await runGit(root, "commit", "-qam", "widen");
    expect((await lint(root, "base")).findings).toHaveLength(1);
    expect((await lint(root)).findings).toEqual([]);
  });

  test("a changed workspace default counts for each agent that inherits it", async () => {
    const config = FILES["skillset.yaml"];
    const root = await repository({
      ...FILES,
      ".skillset/subagents/helper.md": "---\nname: helper\ndescription: Help.\n---\n\nBody.\n",
      "skillset.yaml": `${config}claude:\n  defaults:\n    agents:\n      permissionMode: plan\n`,
    });
    await Bun.write(join(root, "skillset.yaml"), config);
    expect((await lint(root)).findings).toMatchObject([{ message: "claude: no longer runs in plan mode", owners: ["agent:helper"] }]);
  });

  test("a new skill has nothing to compare with", async () => {
    const root = await repository();
    await Bun.write(join(root, ".skillset/skills/fresh/SKILL.md"), skill("fresh"));
    const { coverage, exitCode } = await lint(root);
    expect(exitCode).toBe(0);
    expect(coverage).toMatchObject({ evaluated: 2, skipped: [{ reason: "absent", unit: "skill:fresh" }], state: "ran" });
  });

  test("a workspace that is new to the repository has no earlier access", async () => {
    const root = await contractFixture({ "README.md": "Readme.\n" });
    await commitFixture(root);
    for (const [path, text] of Object.entries(FILES)) await Bun.write(join(root, path), text);
    expect(await lint(root)).toMatchObject({ exitCode: 0, findings: [] });
  });

  test("a baseline that cannot be rendered is incomplete, not clean", async () => {
    const root = await repository({ ...FILES, [DEPLOY]: skill("deploy", MANUAL, "{{> shared:missing.md}}") });
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    const { coverage, exitCode } = await lint(root);
    expect(exitCode).toBe(2);
    expect(coverage).toMatchObject({ skipped: [{ detail: expect.stringContaining("missing.md"), reason: "unavailable" }], state: "incomplete" });
  });

  test("a symbolic link in the source at the baseline makes the comparison incomplete", async () => {
    const root = await contractFixture(FILES);
    await symlink("SKILL.md", join(root, ".skillset/skills/deploy/link.md"));
    await commitFixture(root);
    await rm(join(root, ".skillset/skills/deploy/link.md"));
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    const { coverage, exitCode } = await lint(root);
    expect(exitCode).toBe(2);
    expect(coverage?.skipped).toMatchObject([{ reason: "unavailable" }]);
  });

  test("a skill that Git stores through a filter makes the comparison incomplete", async () => {
    const root = await repository({ ...FILES, ".gitattributes": "SKILL.md filter=lfs\n*.png filter=lfs\n" });
    await Bun.write(join(root, DEPLOY), skill("deploy"));
    const { coverage, exitCode } = await lint(root);
    expect(exitCode).toBe(2);
    expect(coverage).toMatchObject({ skipped: [{ detail: expect.stringContaining("Git filter") }], state: "incomplete" });
  });

  test("without --since the rule does not apply", async () => {
    const root = await contractFixture(FILES);
    const result = await runSkillsetCli("check", "--only", "lint", "--json", "--root", root);
    const report = JSON.parse(result.stdout).data as LintReport;
    expect(result.exitCode).toBe(0);
    expect(report.coverage).toContainEqual({ evaluated: 0, ruleId: RULE, skipped: [], state: "not-applicable" });
  });
});
