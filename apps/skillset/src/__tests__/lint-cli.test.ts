import { describe, expect, test } from "bun:test";
import { chmod, mkdir, rename, rm, stat, symlink, utimes } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import type { LintReport } from "@skillset/schema";

import { runTestGit } from "../../../../scripts/test-helpers/git-remote";
import { readWorkingChanges } from "../git-changes";
import { commitFixture, contractFixture, runGit, runSkillsetCli } from "./contract-test-helpers";

const skill = (name: string, body = "Body.") => `---\nname: ${name}\ndescription: Use ${name}.\n---\n\n${body}\n`;

const FILES = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  ".skillset/shared/inner.md": "Inner.\n",
  ".skillset/shared/outer.md": "Outer.\n\n{{> shared:inner.md}}\n",
  ".skillset/skills/alpha/SKILL.md": skill("alpha", "{{> shared:outer.md}}"),
  ".skillset/skills/beta/SKILL.md": skill("beta"),
  ".skillset/skills/gamma/SKILL.md": skill("gamma"),
  // One finding for every skill.
  "skillset.lint.yaml": "version: 1\nrules: { eval/skill-coverage: warning }\n",
};
const { "skillset.lint.yaml": _policy, ...WITHOUT_POLICY } = FILES;
const BLOCKED = { ...FILES, ".skillset/skills/beta/SKILL.md": skill("beta", "!`a; b`") };
const BROKEN = { ...FILES, ".skillset/skills/gamma/SKILL.md": skill("gamma", "{{> shared:missing.md}}") };

async function lint(root: string, ...args: readonly string[]) {
  const result = await runSkillsetCli("check", "--only", "lint", "--json", "--root", root, ...args);
  expect(result.stderr).toBe("");
  const envelope = JSON.parse(result.stdout);
  expect(envelope).toMatchObject({ command: "check", exitCode: result.exitCode, ok: result.exitCode === 0 });
  return { ...result, envelope, report: envelope.data as LintReport };
}

const human = (root: string, ...args: readonly string[]) =>
  runSkillsetCli("check", "--only", "lint", "--root", root, ...args);

/** Findings and diagnostics must each name a problem once. */
function expectNoDuplicates({ envelope, report }: Awaited<ReturnType<typeof lint>>) {
  const keys = report.findings.map(({ owners, range, ruleId }) => JSON.stringify([ruleId, owners, range]));
  expect(new Set(keys).size).toBe(keys.length);
  const lines = envelope.diagnostics.map((item: unknown) => JSON.stringify(item));
  expect(new Set(lines).size).toBe(lines.length);
}

describe("check --only lint", () => {
  test("exits 0 and shows warnings when nothing blocks", async () => {
    const root = await contractFixture(FILES);
    const result = await lint(root);
    expect(result.exitCode).toBe(0);
    expect(result.report).toMatchObject({ status: "passed", summary: { errors: 0, warnings: 3 } });
    expect(result.report.selection).toBeUndefined();
    expectNoDuplicates(result);

    const text = await human(root);
    expect(text).toMatchObject({ exitCode: 0, stderr: "" });
    expect(text.stdout).toContain("warning eval/skill-coverage (3)");
    expect(text.stdout).toContain(".skillset/skills/alpha/SKILL.md");
    expect(text.stdout).toContain("skillset: lint passed with 3 warnings");
    // Rules that are off, and units a rule skips, are only in the JSON.
    expect(text.stdout).not.toMatch(/plugin-count|skipped/);
    expect(result.report.coverage).toContainEqual({ ruleId: "workspace/plugin-count", skipped: [], state: "disabled" });
    expect(Math.max(...text.stdout.split("\n").map((line) => line.length))).toBeLessThanOrEqual(80);
  });

  test("exits 1 for a blocking finding beside warnings", async () => {
    const root = await contractFixture(BLOCKED);
    const result = await lint(root);
    expect(result.exitCode).toBe(1);
    expect(result.report).toMatchObject({ status: "blocked", summary: { errors: 1, warnings: 3 } });
    expectNoDuplicates(result);
    const text = await human(root);
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toMatch(/\.skillset\/skills\/beta\/SKILL\.md:\d+\n/);
    expect(text.stdout).toContain("skillset: lint found 1 error and 3 warnings");
    // Errors come first.
    expect(text.stdout.startsWith("error ")).toBe(true);
  });

  test("exits 2 when rules cannot finish, and still reports the rest", async () => {
    const root = await contractFixture({ ...BROKEN, ".skillset/skills/beta/SKILL.md": skill("beta", "!`a; b`") });
    const result = await lint(root);
    expect(result.exitCode).toBe(2);
    expect(result.report.status).toBe("incomplete");
    expect(result.report.unrecognized).toHaveLength(1);
    expect(result.report.findings.map(({ severity }) => severity)).toContain("error");
    expect(result.envelope.diagnostics.map(({ code }: { code: string }) => code)).toContain("lint.rule-incomplete");
    expect(result.envelope.kind).not.toBe("failure");
    // Findings don't name the program; the terminal's summary line does.
    expect(result.stdout).not.toContain("skillset: ");
    expectNoDuplicates(result);
    const text = await human(root);
    expect(text.exitCode).toBe(2);
    expect(text.stdout).toContain("(no lint rule)");
    expect(text.stdout).toMatch(/incomplete \d+ rules/);
    expect(text.stdout).toContain("skillset: lint is incomplete:");
  });

  test("a workspace that cannot load fails as check --only outputs does", async () => {
    const root = await contractFixture({ ...FILES, "skillset.yaml": "compile:\n  targets: [nope]\n" });
    const [ours, theirs] = await Promise.all(
      ["lint", "outputs"].map((only) => runSkillsetCli("check", "--only", only, "--json", "--root", root))
    );
    expect(ours).toEqual(theirs as NonNullable<typeof theirs>);
    expect(ours?.exitCode).toBe(1);
    const [ourText, theirText] = await Promise.all(
      ["lint", "outputs"].map((only) => runSkillsetCli("check", "--only", only, "--root", root))
    );
    expect(ourText).toEqual(theirText as NonNullable<typeof theirText>);
  });

  test("writes nothing", async () => {
    const root = await contractFixture(FILES);
    await commitFixture(root);
    await lint(root, "--since", "HEAD");
    await runSkillsetCli("explain", ".skillset/shared/inner.md", "--root", root);
    // A touched file makes Git refresh its index on a plain `git diff`.
    const later = new Date(Date.now() + 60_000);
    await utimes(join(root, ".skillset/skills/beta/SKILL.md"), later, later);
    const index = join(root, ".git/index");
    const before = [Bun.hash(await Bun.file(index).bytes()), (await stat(index)).mtimeMs];
    await lint(root, "--since", "HEAD");
    expect([Bun.hash(await Bun.file(index).bytes()), (await stat(index)).mtimeMs]).toEqual(before);
    expect(await runTestGit(root, "status", "--porcelain")).toBe("");
  });

  test.each([
    ["--only", "outputs"],
    ["--only", "skills"],
    ["--write"],
    ["--ci"],
    ["--ci", "--fix"],
    ["--report", "report.md"],
    ["--isolated"],
    ["--all"],
    ["--updated"],
  ].map((flags) => ({ flags, name: flags.join(" ") })))("refuses to combine with $name", async ({ flags }) => {
    // The rejection comes from the arguments, before any workspace is read.
    const result = await runSkillsetCli("check", "--only", "lint", ...flags, "--json");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ diagnostics: [{ code: "cli.usage" }], exitCode: 2, ok: false });
  });

  test("an empty --since is a usage error, not a missing baseline", async () => {
    const result = await runSkillsetCli("check", "--only", "lint", "--since=", "--json");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ diagnostics: [{ code: "cli.usage" }] });
  });

  test("the retired command and an unselected --since are still usage errors", async () => {
    const [retired, since] = await Promise.all([runSkillsetCli("lint"), runSkillsetCli("check", "--since", "main")]);
    expect(retired.exitCode).toBe(2);
    expect(since.exitCode).toBe(2);
    expect(since.stderr).toContain("--report and --since require check --ci");
  });

  test("default check still passes over lint warnings and does not mention them", async () => {
    const root = await contractFixture(FILES);
    expect((await runSkillsetCli("build", "--yes", "--root", root)).exitCode).toBe(0);
    const [check, outputs] = await Promise.all([
      runSkillsetCli("check", "--root", root),
      runSkillsetCli("check", "--only", "outputs", "--root", root),
    ]);
    expect([check.exitCode, outputs.exitCode]).toEqual([0, 0]);
    expect(`${check.stdout}${check.stderr}${outputs.stdout}`).not.toContain("eval/skill-coverage");
  });
});

describe("check --only lint --since", () => {
  const selected = (report: LintReport) => report.selection?.units.filter((id) => id.startsWith("skill:")).toSorted();

  async function repository(files: Record<string, string> = FILES) {
    const root = await contractFixture(files);
    await commitFixture(root);
    return root;
  }
  const write = (root: string, path: string, text: string) => Bun.write(join(root, path), text);

  test("sees committed, staged, unstaged and untracked files, and readers of a shared one", async () => {
    const root = await repository();
    await runGit(root, "branch", "base");
    const clean = await lint(root, "--since", "base");
    expect(clean.exitCode).toBe(0);
    expect(clean.report.selection).toMatchObject({ changedPaths: [], units: [] });

    await write(root, ".skillset/skills/beta/SKILL.md", skill("beta", "Committed."));
    await runGit(root, "commit", "-qam", "beta");
    expect(selected((await lint(root, "--since", "base")).report)).toEqual(["skill:beta"]);

    await write(root, ".skillset/skills/gamma/SKILL.md", skill("gamma", "Staged."));
    await runGit(root, "add", "-A");
    expect(selected((await lint(root, "--since", "base")).report)).toEqual(["skill:beta", "skill:gamma"]);

    // Nested: alpha reads inner.md only through outer.md.
    await write(root, ".skillset/shared/inner.md", "Unstaged.\n");
    await write(root, ".skillset/skills/delta/SKILL.md", skill("delta", "Untracked."));
    const { report } = await lint(root, "--since", "base");
    expect(selected(report)).toEqual(["skill:alpha", "skill:beta", "skill:delta", "skill:gamma"]);
    expect(report.selection).toMatchObject({ missingEvidence: [], since: "base" });
  });

  test("ignores changes made on the other branch", async () => {
    const root = await repository();
    await runGit(root, "switch", "-qc", "topic");
    await runGit(root, "switch", "-qc", "trunk");
    await write(root, ".skillset/skills/gamma/SKILL.md", skill("gamma", "Trunk."));
    await runGit(root, "commit", "-qam", "gamma");
    await runGit(root, "switch", "-q", "topic");
    await write(root, ".skillset/skills/beta/SKILL.md", skill("beta", "Topic."));
    expect(selected((await lint(root, "--since", "trunk")).report)).toEqual(["skill:beta"]);
  });

  test("a rename counts at both paths, and a removed skill selects everything", async () => {
    const root = await repository({ ...FILES, ".skillset/skills/beta/references/old name.md": "Text.\n" });
    const references = join(root, ".skillset/skills/beta/references");
    await rename(join(references, "old name.md"), join(references, "new é.md"));
    await runGit(root, "add", "-A");
    const renamed = await lint(root, "--since", "HEAD");
    expect(renamed.report.selection).toMatchObject({
      changedPaths: [".skillset/skills/beta/references/new é.md", ".skillset/skills/beta/references/old name.md"],
      missingEvidence: [],
    });
    expect(selected(renamed.report)).toEqual(["skill:beta"]);

    await rm(join(root, ".skillset/skills/gamma"), { recursive: true });
    const removed = await lint(root, "--since", "HEAD");
    expect(removed.report.selection?.everything).toContain("was deleted");
    expect(removed.report.selection?.notSelected.units).toBe(0);
  });

  test("works in a workspace below the repository root", async () => {
    const root = await repository({ "readme.md": "Outside.", ...Object.fromEntries(Object.entries(FILES).map(([path, text]) => [`nested/${path}`, text])) });
    await write(root, "readme.md", "Changed.\n");
    await write(root, "nested/.skillset/skills/beta/SKILL.md", skill("beta", "Changed."));
    const { report } = await lint(join(root, "nested"), "--since", "HEAD");
    expect(report.selection?.changedPaths).toEqual([".skillset/skills/beta/SKILL.md"]);
  });

  test("counts an unselected error instead of passing it silently", async () => {
    const root = await repository(BLOCKED);
    await write(root, ".skillset/skills/gamma/SKILL.md", skill("gamma", "Changed."));
    const other = await human(root, "--since", "HEAD");
    expect(other.exitCode).toBe(0);
    expect(other.stdout.replaceAll(/\s+/g, " ")).toMatch(/not selected, with 1 error and \d warnings? not shown/);
    await write(root, ".skillset/skills/beta/SKILL.md", skill("beta", "Now.\n\n!`a; b`"));
    expect((await lint(root, "--since", "HEAD")).exitCode).toBe(1);
  });

  test("missing evidence is incomplete and named", async () => {
    const root = await repository();
    const bad = await lint(root, "--since", "no-such-ref");
    expect(bad.exitCode).toBe(2);
    expect(bad.report.selection?.missingEvidence).toMatchObject([{ code: "baseline-unavailable" }]);
    // Distinguishable from a usage error, which also exits 2.
    expect(bad.envelope.diagnostics.map(({ code }: { code: string }) => code)).toContain("lint.baseline-unavailable");
    expect((await human(root, "--since", "no-such-ref")).stdout).toContain("missing evidence baseline-unavailable");
    // A ref that looks like an option is a value, never a Git flag.
    expect((await lint(root, "--since=--all")).exitCode).toBe(2);

    const tree = await runTestGit(root, "rev-parse", "HEAD^{tree}");
    await runGit(root, "branch", "unrelated", await runTestGit(root, "commit-tree", tree, "-m", "unrelated"));
    const unrelated = await lint(root, "--since", "unrelated");
    expect(unrelated.report.selection?.missingEvidence[0]?.message).toContain("no merge base");
  });

  test("a changed file that nothing reads selects nothing, and is named", async () => {
    const root = await repository();
    await write(root, ".skillset/shared/unread.md", "Nobody reads this.\n");
    const result = await lint(root, "--since", "HEAD");
    expect(result.exitCode).toBe(0);
    expect(result.report.selection).toMatchObject({ units: [], unownedPaths: [".skillset/shared/unread.md"] });
    const text = await human(root, "--since", "HEAD");
    expect(text.stdout).toContain("1 changed source file belongs to no unit\n    .skillset/shared/unread.md");
  });

  test("source that Git ignores always counts as changed", async () => {
    const root = await repository({
      ...FILES,
      ".gitignore": ".skillset/skills/beta/\n.skillset/cache/\n",
      ".skillset/cache/run.json": "{}\n",
      ".skillset/skills/beta/SKILL.md": skill("beta", "!`a; b`"),
    });
    const result = await lint(root, "--since", "HEAD");
    expect(result.exitCode).toBe(1);
    expect(result.report.selection).toMatchObject({ changedPaths: [".skillset/skills/beta/SKILL.md"], ignoredPaths: 1 });
    expect((await human(root, "--since", "HEAD")).stdout.replaceAll(/\s+/g, " ")).toContain(
      "0 files changed since HEAD 1 source file counted as changed because Git ignores it"
    );
  });

  test("a workspace that Git ignores altogether selects everything", async () => {
    const root = await repository({
      ".gitignore": "scratch/\n",
      ...Object.fromEntries(Object.entries(BLOCKED).map(([path, text]) => [`scratch/${path}`, text])),
    });
    const { exitCode, report } = await lint(join(root, "scratch"), "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection?.everything).toContain("Git ignores");
  });

  test("a file added or deleted outside the source root selects the rules that read the tree", async () => {
    const root = await repository({
      ...FILES,
      ".skillset/rules/docs/guide.md": "Guidance.\n",
      "docs/page.md": "Page.\n",
    });
    await write(root, "docs/page.md", "Edited.\n");
    expect((await lint(root, "--since", "HEAD")).report.selection).toMatchObject({ otherChangedPaths: 1, units: [] });

    await runGit(root, "rm", "-rqf", "docs");
    const removed = await lint(root, "--since", "HEAD");
    expect(removed.report.findings.map(({ ruleId }) => ruleId)).toContain("rules/scope-directory-missing");

    await runGit(root, "reset", "-q", "--hard");
    await write(root, "docs/AGENTS.override.md", "Override.\n");
    const shadowed = await lint(root, "--since", "HEAD");
    expect(shadowed.report.findings.map(({ ruleId }) => ruleId)).toContain("rules/override-shadow");
  });

  async function nestedRepository(directory: string) {
    await runGit(directory, "init", "-q");
    await runGit(directory, "config", "user.email", "test@example.com");
    await runGit(directory, "config", "user.name", "Test");
    await runGit(directory, "add", "-A");
    await runGit(directory, "commit", "-qm", "nested");
  }
  const BLOCKING = skill("nest", "!`a; b`");
  const NEST = ".skillset/skills/nest";

  test.each([
    ["untracked", ""],
    ["ignored", `${NEST}/\n`],
  ])("a nested repository that is %s selects everything", async (_name, ignore) => {
    const root = await repository({ ...FILES, ".gitignore": ignore });
    await write(root, `${NEST}/SKILL.md`, BLOCKING);
    await nestedRepository(join(root, NEST));
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection).toMatchObject({ changedPaths: [`${NEST}/`], unownedPaths: [] });
    expect(report.selection?.everything).toContain(`${NEST}/`);
  });

  test("an edit inside a submodule selects everything, even when its config hides it", async () => {
    const root = await repository({ ...FILES, ".gitmodules": `[submodule "nest"]\n\tpath = ${NEST}\n\turl = ./nest\n\tignore = all\n` });
    await write(root, `${NEST}/SKILL.md`, skill("nest"));
    await nestedRepository(join(root, NEST));
    await runGit(root, "add", "-f", NEST);
    await runGit(root, "commit", "-qm", "nest");
    expect((await lint(root, "--since", "HEAD")).report.selection).toMatchObject({ changedPaths: [], units: [] });
    await write(root, `${NEST}/SKILL.md`, BLOCKING);
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection?.changedPaths).toEqual([`${NEST}/`]);
  });

  test("a source root that is its own repository selects everything", async () => {
    const root = await contractFixture(BLOCKED);
    await commitFixture(join(root, ".skillset"));
    await write(root, ".gitignore", ".skillset/\n");
    await runGit(root, "init", "-q");
    await runGit(root, "add", ".gitignore", "skillset.lint.yaml", "skillset.yaml");
    await runGit(root, "commit", "-qm", "base");
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection?.changedPaths).toEqual([".skillset/"]);
  });

  test("an override that Git ignores is seen, in a scope directory or beside a native AGENTS.md", async () => {
    const scoped = await repository({
      ...FILES,
      ".gitignore": "AGENTS.override.md\n",
      ".skillset/rules/docs/guide.md": "Guidance.\n",
      "docs/page.md": "Page.\n",
    });
    expect((await lint(scoped, "--since", "HEAD")).report.selection?.units).toEqual([]);
    await write(scoped, "docs/AGENTS.override.md", "Override.\n");
    expect((await lint(scoped, "--since", "HEAD")).report.findings.map(({ ruleId }) => ruleId)).toContain("rules/override-shadow");

    const native = await repository({
      ...FILES,
      ".gitignore": "AGENTS.override.md\n",
      "AGENTS.md": "Guidance.\n",
      "skillset.yaml": "compile:\n  targets: [claude, codex]\nworkspace:\n  nativeAgents: true\n",
    });
    await write(native, "AGENTS.override.md", "Override.\n");
    expect((await lint(native, "--since", "HEAD")).report.findings.map(({ ruleId }) => ruleId)).toContain("rules/override-shadow");
  });

  test("deleting the last generated file in a scope directory selects the rules", async () => {
    const root = await repository({ ...FILES, ".skillset/rules/src/guide.md": "Guidance.\n", "src/AGENTS.md": "Generated.\n" });
    await rm(join(root, "src"), { recursive: true });
    const { report } = await lint(root, "--since", "HEAD");
    expect(report.findings.map(({ ruleId }) => ruleId)).toContain("rules/scope-directory-missing");
  });

  /** `FILES` with its skills in `home`, and `.skillset/skills` a link to them. */
  async function linked(home: string, workspace = "", extra: Record<string, string> = {}) {
    const root = await contractFixture({
      ...extra,
      ...Object.fromEntries(Object.entries(FILES).map(([path, text]) =>
        path.startsWith(".skillset/skills/")
          ? [path.replace(".skillset/skills", home), text]
          : [join(workspace, path), text]
      )),
    });
    const link = join(root, workspace, ".skillset/skills");
    await symlink(relative(dirname(link), join(root, home)), link);
    await commitFixture(root);
    return root;
  }

  test.each([
    ["the workspace", "real", "", ""],
    ["an ignored directory", "real", "", "real/\n"],
    ["the source root", ".skillset/library", "", ""],
    ["a directory outside the workspace", "outside", "nested", ""],
  ])("a link in the source into %s selects everything", async (_name, home, workspace, ignore) => {
    const root = await linked(home, workspace, { ".gitignore": ignore });
    await write(root, `${home}/beta/SKILL.md`, skill("beta", "!`a; b`"));
    const { exitCode, report } = await lint(join(root, workspace), "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection?.everything).toContain(".skillset/skills is a symbolic link");
  });

  test("a link that another link leads through selects everything", async () => {
    const root = await linked("v1");
    await write(root, "v2/beta/SKILL.md", skill("beta", "!`a; b`"));
    await symlink("v1", join(root, "current"));
    await rm(join(root, ".skillset/skills"));
    await symlink("../current", join(root, ".skillset/skills"));
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "links");
    await rm(join(root, "current"));
    await symlink("v2", join(root, "current"));
    expect((await lint(root, "--since", "HEAD")).exitCode).toBe(1);
  });

  test("a link in the source to the workspace itself does not stop the check", async () => {
    const root = await repository(FILES);
    await symlink("../../..", join(root, ".skillset/skills/beta/repo"));
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "links");
    const { report } = await lint(root, "--since", "HEAD");
    expect(report.selection?.missingEvidence).toEqual([]);
    expect(report.selection?.everything).toContain(".skillset/skills/beta/repo is a symbolic link");
  });

  test("an override file that is a link selects everything", async () => {
    const root = await repository({ ...FILES, ".gitignore": "local.md\n", ".skillset/rules/docs/guide.md": "Guidance.\n", "docs/a.md": "A.\n" });
    await symlink("../local.md", join(root, "docs/AGENTS.override.md"));
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "link");
    await write(root, "local.md", "Override.\n");
    const { report } = await lint(root, "--since", "HEAD");
    expect(report.findings.map(({ ruleId }) => ruleId)).toContain("rules/override-shadow");
  });

  test("a rule that covers a directory behind a link selects everything", async () => {
    const root = await repository({
      ...FILES,
      ".gitignore": "AGENTS.override.md\n",
      ".skillset/rules/docs/guide.md": "Guidance.\n",
      "real/guide.md": "Guide.\n",
    });
    await symlink("real", join(root, "docs"));
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "links");
    await write(root, "real/AGENTS.override.md", "Override.\n");
    const { report } = await lint(root, "--since", "HEAD");
    expect(report.findings.map(({ ruleId }) => ruleId)).toContain("rules/override-shadow");
    await rm(join(root, "docs"));
    await symlink("nowhere", join(root, "docs"));
    const missing = await lint(root, "--since", "HEAD");
    expect(missing.report.findings.map(({ ruleId }) => ruleId)).toContain("rules/scope-directory-missing");
  });

  test.skipIf(process.platform === "win32")("a lost executable bit is a change when Git ignores modes", async () => {
    const root = await contractFixture({
      ...FILES,
      ".skillset/skills/beta/SKILL.md": "---\nname: beta\ndescription: Use beta.\nresources:\n  - shared:scripts/run.sh\n---\n\nBody.\n",
      ".skillset/shared/scripts/run.sh": "#!/bin/sh\n",
    });
    const script = join(root, ".skillset/shared/scripts/run.sh");
    await chmod(script, 0o755);
    await commitFixture(root);
    await runGit(root, "config", "core.filemode", "false");
    expect((await lint(root, "--since", "HEAD")).report.selection?.changedPaths).toEqual([]);
    await chmod(script, 0o644);
    // Until the index is refreshed, Git also lists a file whose timestamps moved.
    await runGit(root, "update-index", "--refresh");
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.findings.map(({ ruleId }) => ruleId)).toContain("skill/resource-script-not-executable");
  });

  test("a directory replaced by a file leaves its old files deleted", async () => {
    const root = await repository();
    const notes = ".skillset/skills/beta/references";
    await write(root, `${notes}/notes.md`, "Notes.\n");
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "notes");
    await rm(join(root, notes), { recursive: true });
    await write(root, notes, "Now a file.\n");
    expect(await readWorkingChanges(root, "HEAD", [])).toMatchObject({
      state: "observed",
      value: expect.arrayContaining([{ kind: "deleted", path: `${notes}/notes.md` }]),
    });
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(0);
    expect(selected(report)).toContain("skill:beta");
  });

  test("a missing Git is named", async () => {
    const root = await repository();
    const path = process.env.PATH;
    process.env.PATH = join(root, "no-such-directory");
    try {
      expect(await readWorkingChanges(root, "HEAD", [])).toEqual({
        reason: "Git is not installed, or is not on PATH",
        state: "unavailable",
      });
    } finally {
      process.env.PATH = path;
    }
  });

  test("a workspace outside Git has no baseline", async () => {
    const root = await contractFixture(FILES);
    const result = await lint(root, "--since", "main");
    expect(result.exitCode).toBe(2);
    expect(result.report.selection?.missingEvidence).toMatchObject([{ code: "baseline-unavailable" }]);
  });
});

describe("lint policy", () => {
  const TEAM = "version: 1\nrules:\n  skill/body-lines: { max: 1 }\n";
  const POLICY = {
    ...FILES,
    "policies/team.yaml": TEAM,
    "skillset.lint.yaml": [
      "version: 1",
      "extends: [strict, ./policies/team.yaml]",
      "rules: { eval/skill-coverage: off }",
      "overrides:",
      "  - files: [.skillset/skills/beta/, .skillset/skills/gamma/]",
      "    rules: { skill/body-lines: off }",
      "  - files: [nowhere/]",
      "    rules: { skill/body-lines: off }",
    ].join("\n"),
  };
  const flat = (text: string) => text.replaceAll(/\s+/g, " ");

  test("sets severity, limits and scope, and says which files it came from", async () => {
    const root = await contractFixture(POLICY);
    const { exitCode, report } = await lint(root);
    expect(exitCode).toBe(1);
    expect(report.findings).toMatchObject([{ owners: ["skill:alpha"], ruleId: "skill/body-lines", severity: "error", threshold: { max: 1 } }]);
    const text = await human(root);
    expect(text.stdout).toContain("policy: preset strict, policies/team.yaml, skillset.lint.yaml\n  skillset.lint.yaml overrides[1] applies to no unit");
  });

  test("explain shows the settings for a path and where each came from", async () => {
    const root = await contractFixture(POLICY);
    const alpha = flat((await runSkillsetCli("explain", ".skillset/skills/alpha/SKILL.md", "--root", root)).stdout);
    expect(alpha).toContain("skill/body-lines: error over 1 (severity: preset strict; limit: policies/team.yaml)");
    const beta = flat((await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", root)).stdout);
    expect(beta).toContain("skill/body-lines: off (skillset.lint.yaml overrides[0]); keeps a limit of 1 (policies/team.yaml)");
    // A policy that leaves this path alone still says so.
    const elsewhere = await contractFixture({
      ...FILES,
      "skillset.lint.yaml": "version: 1\noverrides:\n  - files: [.skillset/skills/alpha/]\n    rules: { skill/body-lines: off }\n",
    });
    expect(flat((await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", elsewhere)).stdout))
      .toContain("skill/body-lines: warning over 500 (default)");
    const plain = await contractFixture(WITHOUT_POLICY);
    expect((await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", plain)).stdout).not.toContain("policy");
  });

  test("--since compares the policy with the one at the baseline, below the repository root too", async () => {
    const root = await contractFixture(Object.fromEntries(Object.entries(POLICY).map(([path, text]) => [`nested/${path}`, text])));
    await commitFixture(root);
    const workspace = join(root, "nested");
    const same = await lint(workspace, "--since", "HEAD");
    expect(same.report.selection).toMatchObject({ policyChanges: { state: "observed", value: [] }, units: [] });

    await Bun.write(join(workspace, "policies/team.yaml"), TEAM.replace("max: 1", "max: 400, severity: warning"));
    const { exitCode, report } = await lint(workspace, "--since", "HEAD");
    expect(exitCode).toBe(0);
    expect(report.selection).toMatchObject({
      changedPaths: ["policies/team.yaml"],
      everything: "policies/team.yaml changed",
      policyChanges: { value: [{ after: { max: 400, severity: "warning" }, before: { max: 1, severity: "error" }, ruleId: "skill/body-lines", units: ["skill:alpha"] }] },
    });
    expect(flat((await human(workspace, "--since", "HEAD")).stdout)).toContain(
      "skill/body-lines: error over 1 (severity: preset strict; limit: policies/team.yaml), now warning over 400 (policies/team.yaml) skill:alpha"
    );
  });

  test("a rule without a limit reads as one that does not run", async () => {
    const root = await contractFixture({ ...FILES, "skillset.lint.yaml": "version: 1\nextends: [strict]\n" });
    await commitFixture(root);
    await Bun.write(join(root, "skillset.lint.yaml"), "version: 1\nextends: [strict]\nrules: { workspace/plugin-count: { max: 5 } }\n");
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain(
      "workspace/plugin-count: does not run, because no limit is set (severity error: preset strict), now error over 5 (severity: preset strict; limit: skillset.lint.yaml)"
    );
  });

  test("--since sees a policy that was added, and one that was deleted", async () => {
    const root = await contractFixture(WITHOUT_POLICY);
    await commitFixture(root);
    await Bun.write(join(root, "skillset.lint.json"), `{ "version": 1, "rules": { "eval/skill-coverage": "warning" } }`);
    const added = await lint(root, "--since", "HEAD");
    expect(added.report.selection).toMatchObject({
      everything: "skillset.lint.json changed",
      policyChanges: { value: [{ after: { severity: "warning" }, before: { severity: "off" }, ruleId: "eval/skill-coverage" }] },
    });
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "policy");
    await rm(join(root, "skillset.lint.json"));
    const deleted = await lint(root, "--since", "HEAD");
    expect(deleted.report.policy).toBeUndefined();
    expect(deleted.report.selection).toMatchObject({
      everything: "skillset.lint.json was deleted",
      policyChanges: { value: [{ after: { severity: "off" }, before: { severity: "warning" } }] },
    });
    expect((await human(root, "--since", "HEAD")).stdout).toContain("no lint policy\n  eval/skill-coverage: warning (skillset.lint.json), now off (default)");
  });

  test("--since compares with the policy where the branch left the ref", async () => {
    const root = await contractFixture(WITHOUT_POLICY);
    await commitFixture(root);
    await runGit(root, "branch", "base");
    await Bun.write(join(root, "skillset.lint.yaml"), "version: 1\nrules: { skill/body-lines: { max: 1 } }\n");
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "branch policy");
    await runGit(root, "branch", "topic");
    await runGit(root, "checkout", "-q", "base");
    await Bun.write(join(root, "skillset.lint.yaml"), "version: 1\nrules: { skill/body-lines: { max: 2 } }\n");
    await runGit(root, "add", "-A");
    await runGit(root, "commit", "-qm", "later policy");
    await runGit(root, "checkout", "-q", "topic");
    const { report } = await lint(root, "--since", "base");
    expect(report.selection).toMatchObject({
      policyChanges: { value: [{ after: { max: 1 }, before: { max: 500, origins: { max: { kind: "default" } } } }] },
    });
  });

  test("a baseline policy that cannot be read selects everything, so that no problem is hidden", async () => {
    const root = await contractFixture({
      ...FILES,
      "skillset.lint.ts": "",
      "skillset.lint.yaml": "version: 1\nrules: { skill/body-lines: { max: 1, severity: error } }\n",
    });
    await commitFixture(root);
    await rm(join(root, "skillset.lint.ts"));
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection).toMatchObject({
      everything: "the lint policy at HEAD can't be read, so what it changed is unknown",
      missingEvidence: [],
      policyChanges: { state: "unavailable" },
    });
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain(
      "changes since HEAD unknown: lint policy: found skillset.lint.yaml and skillset.lint.ts; keep one lint policy"
    );
  });

  test("a policy that cannot be used stops lint and explain, and nothing else", async () => {
    const root = await contractFixture({ ...FILES, "skillset.lint.yaml": "version: 1\nrules: { skill/typo: off }\n" });
    const message = `skillset: lint policy: skillset.lint.yaml: rules names "skill/typo", which a policy cannot set`;
    const result = await runSkillsetCli("check", "--only", "lint", "--json", "--root", root);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).diagnostics).toMatchObject([{ code: "cli.failure", message: expect.stringContaining(message) }]);
    const explained = await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", root);
    expect(explained.exitCode).toBe(1);
    expect(explained.stderr).toContain(message);
    expect((await runSkillsetCli("build", "--yes", "--root", root)).exitCode).toBe(0);
    expect((await runSkillsetCli("check", "--root", root)).exitCode).toBe(0);
  });
});

describe("lint packages", () => {
  const SHORT = "acme/short-body";
  const manifest = (max = 5) => [
    "version: 1",
    "namespace: acme",
    "rules:",
    `  ${SHORT}:`,
    "    subject: skill",
    "    count: bodyCharacters",
    `    max: ${max}`,
    "    message: Keep the body short",
    "    remediation: Cut it.",
    "    examples:",
    `      - { facts: { bodyCharacters: ${max} }, expect: pass }`,
    `      - { facts: { bodyCharacters: ${max + 1} }, expect: finding }`,
    "presets:",
    "  acme/team:",
    `    rules: { ${SHORT}: error }`,
  ].join("\n");
  const policy = (source: string) => [
    "version: 1",
    `packages: { acme: ${source} }`,
    "extends: [acme/team]",
    "overrides:",
    "  - files: [.skillset/skills/beta/]",
    `    rules: { ${SHORT}: off }`,
  ].join("\n");
  const LOCAL = { ...WITHOUT_POLICY, "lint/acme/skillset.lint-package.yaml": manifest(), "skillset.lint.yaml": policy("./lint/acme") };
  const installed = (version: string, max?: number) => ({
    "node_modules/acme-rules/package.json": JSON.stringify({ name: "acme-rules", version }),
    "node_modules/acme-rules/skillset.lint-package.yaml": manifest(max),
  });
  const pinned = (version: string) => policy(`{ name: acme-rules, version: ${version} }`);
  const flat = (text: string) => text.replaceAll(/\s+/g, " ");

  test("the report names a package's rules, and where the package and its presets came from", async () => {
    const root = await contractFixture(LOCAL);
    const { envelope, exitCode, report } = await lint(root);
    expect(exitCode).toBe(1);
    // The body is a blank line, the text and a newline. Beta has the rule off.
    expect(report.findings).toMatchObject([
      { message: expect.stringContaining("Keep the body short: body characters is"), owners: ["skill:alpha"], remediation: "Cut it.", ruleId: SHORT, scope: "skill", severity: "error" },
      { actual: 7, message: "Keep the body short: body characters is 7; the limit is 5", owners: ["skill:gamma"], ruleId: SHORT, threshold: { max: 5, unit: "characters" } },
    ]);
    expect(envelope.diagnostics).toMatchObject([{ code: SHORT, help: "Cut it.", severity: "error" }, { code: SHORT }]);
    expect(report.coverage.find(({ ruleId }) => ruleId === SHORT)).toMatchObject({ evaluated: 2, skipped: [{ reason: "disabled", unit: "skill:beta" }], state: "ran" });
    const source = { namespace: "acme", path: "lint/acme" };
    expect(report.policy).toEqual({
      layers: [{ ...source, kind: "package", preset: "acme/team" }, { kind: "policy", path: "skillset.lint.yaml" }],
      packages: [{ ...source, rules: [SHORT] }],
      unusedOverrides: [],
    });
    const text = (await human(root)).stdout;
    expect(text).toContain(`error ${SHORT} (2)`);
    expect(text).toContain("policy: preset acme/team in lint/acme, skillset.lint.yaml\n  package acme in lint/acme defines 1 rule");
  });

  test("explain says which package, preset or file set each option", async () => {
    const root = await contractFixture({ ...LOCAL, ...installed("1.2.0"), "skillset.lint.yaml": `${pinned("1.2.0")}\nrules: { ${SHORT}: { max: 6 } }` });
    const gamma = flat((await runSkillsetCli("explain", ".skillset/skills/gamma/SKILL.md", "--root", root)).stdout);
    expect(gamma).toContain(`${SHORT}: error over 6 (severity: preset acme/team of acme-rules 1.2.0; limit: skillset.lint.yaml)`);
    const beta = flat((await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", root)).stdout);
    expect(beta).toContain(`${SHORT}: off (skillset.lint.yaml overrides[0]); keeps a limit of 6 (skillset.lint.yaml)`);
    const { stdout } = await runSkillsetCli("explain", ".skillset/skills/gamma/SKILL.md", "--root", root, "--json");
    const { lint: { value } } = JSON.parse(stdout).data;
    const identity = { name: "acme-rules", namespace: "acme", path: "node_modules/acme-rules", version: "1.2.0" };
    expect(value.policyLayers[0]).toEqual({ ...identity, kind: "package", preset: "acme/team" });
    expect(value.policy.find(({ ruleId }: { ruleId: string }) => ruleId === SHORT)).toEqual({
      max: 6,
      origins: { max: { kind: "policy", path: "skillset.lint.yaml" }, severity: { ...identity, kind: "package", preset: "acme/team" } },
      ruleId: SHORT,
      severity: "error",
      unit: "skill:gamma",
    });
    // Without a preset or a setting, the package's own default applies.
    await Bun.write(join(root, "skillset.lint.yaml"), "version: 1\npackages: { acme: ./lint/acme }\n");
    expect(flat((await runSkillsetCli("explain", ".skillset/skills/gamma/SKILL.md", "--root", root)).stdout))
      .toContain(`${SHORT}: warning over 5 (package acme in lint/acme)`);
  });

  test("--since reads a package in the workspace from Git, and a change to it selects everything", async () => {
    const root = await contractFixture(LOCAL);
    await commitFixture(root);
    const same = await lint(root, "--since", "HEAD");
    expect(same.report.selection).toMatchObject({ changedPaths: [], policyChanges: { state: "observed", value: [] }, units: [] });

    await Bun.write(join(root, "lint/acme/skillset.lint-package.yaml"), manifest(7));
    const { exitCode, report } = await lint(root, "--since", "HEAD");
    expect(exitCode).toBe(1);
    expect(report.selection).toMatchObject({
      changedPaths: ["lint/acme/skillset.lint-package.yaml"],
      everything: "lint/acme/skillset.lint-package.yaml changed",
      policyChanges: { value: [{ after: { max: 7, severity: "error" }, before: { max: 5, severity: "error" }, ruleId: SHORT, units: ["skill:alpha", "skill:gamma"] }] },
    });
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain(
      `${SHORT}: error over 5 (severity: preset acme/team in lint/acme; limit: package acme in lint/acme), now error over 7 (severity: preset acme/team in lint/acme; limit: package acme in lint/acme) skill:alpha, skill:gamma`
    );

    // A package that was not there at the baseline is all new.
    await runGit(root, "rm", "-q", "--cached", "-r", "lint", "skillset.lint.yaml");
    await runGit(root, "commit", "-qm", "no policy");
    const added = await lint(root, "--since", "HEAD");
    expect(added.report.selection?.policyChanges).toMatchObject({ value: [{ after: { max: 7 }, ruleId: SHORT }] });
    expect(added.report.selection?.policyChanges).not.toMatchObject({ value: [{ before: {} }] });
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain(`${SHORT}: doesn't apply, now error over 7`);
  });

  test("a rule with a condition reports, explains and compares like a counted one", async () => {
    const EXPANDED = "acme/expanded";
    const USAGE = "acme/usage";
    const REACH = "acme/reach";
    const conditions = (fact = "bodyCharacters") => [
      "version: 1",
      "namespace: acme",
      "rules:",
      `  ${EXPANDED}:`,
      "    subject: skill",
      `    when: { fact: ${fact}, phase: rendered, gt: max }`,
      "    max: 10",
      "    message: Too much loads with the skill",
      "    examples:",
      `      - { facts: { ${fact}: { source: 1, rendered: 10 } }, expect: pass }`,
      `      - { facts: { ${fact}: { source: 1, rendered: 11 } }, expect: finding }`,
      `  ${REACH}:`,
      "    subject: workspace",
      "    when: { fact: sharedReaderCount, gt: max }",
      "    max: 0",
      "    message: A shared file is read",
      "    examples:",
      "      - { facts: { sharedReaderCount: 0 }, expect: pass }",
      "      - { facts: { sharedReaderCount: 1 }, expect: finding }",
      `  ${USAGE}:`,
      "    subject: skill",
      "    when: { heading: Notes, level: 2, phase: source }",
      "    message: Move notes out of the skill",
      "    examples:",
      `      - { body: "## Notes\\n", expect: finding }`,
      `      - { body: "~~~\\n## Notes\\n~~~\\n", expect: pass }`,
    ].join("\n");
    const root = await contractFixture({
      ...WITHOUT_POLICY,
      ".skillset/shared/inner.md": "Inner text that is long enough to count.\n",
      ".skillset/skills/beta/SKILL.md": skill("beta", "# Beta\n\n```md\n## Notes\n```"),
      ".skillset/skills/gamma/SKILL.md": skill("gamma", "# Gamma\n\n## Notes"),
      "lint/acme/skillset.lint-package.yaml": conditions(),
      "skillset.lint.yaml": `version: 1\npackages: { acme: ./lint/acme }\nrules: { ${EXPANDED}: { max: 30 } }\n`,
    });
    const { exitCode, report } = await lint(root);
    expect(exitCode).toBe(0);
    expect(report.findings).toMatchObject([
      {
        // Alpha is one line as authored. What it includes is what loads, and the include is where to look.
        contributors: [{ path: ".skillset/shared/outer.md" }],
        message: "Too much loads with the skill: body characters (rendered) is 50; the limit is 30",
        owners: ["skill:alpha"],
        phase: "rendered",
        range: { line: 6, path: ".skillset/skills/alpha/SKILL.md" },
        ruleId: EXPANDED,
        threshold: { max: 30, unit: "characters" },
      },
      {
        // Inner is read by alpha through outer. One finding names the file that reaches furthest.
        actual: 1,
        message: "A shared file is read: shared reader count is 1; the limit is 0",
        owners: ["workspace"],
        range: { path: ".skillset/shared/inner.md" },
        ruleId: REACH,
      },
      {
        // Beta has the same line inside a code fence, and is not reported.
        message: 'Move notes out of the skill: heading "Notes" on line 8',
        owners: ["skill:gamma"],
        phase: "source",
        range: { line: 8, path: ".skillset/skills/gamma/SKILL.md" },
        ruleId: USAGE,
        severity: "warning",
      },
    ]);
    expect(report.coverage.filter(({ ruleId }) => ruleId.startsWith("acme/"))).toMatchObject([
      { evaluated: 3, ruleId: EXPANDED, state: "ran" },
      { evaluated: 1, ruleId: REACH, state: "ran" },
      { evaluated: 3, ruleId: USAGE, state: "ran" },
    ]);

    const gamma = flat((await runSkillsetCli("explain", ".skillset/skills/gamma/SKILL.md", "--root", root)).stdout);
    expect(gamma).toContain(`${EXPANDED}: warning over 30 (severity: package acme in lint/acme; limit: skillset.lint.yaml)`);
    expect(gamma).toContain(`${USAGE}: warning (package acme in lint/acme)`);

    // The shared file has no unit of its own, and the finding that points at it still shows.
    expect(flat((await runSkillsetCli("explain", ".skillset/shared/inner.md", "--root", root)).stdout)).toContain("A shared file is read: shared reader count is 1; the limit is 0");

    // A rule that reads no max takes none, in a policy as in the types.
    await Bun.write(join(root, "skillset.lint.yaml"), `version: 1\npackages: { acme: ./lint/acme }\nrules: { ${USAGE}: { max: 1 } }\n`);
    const refused = await runSkillsetCli("check", "--only", "lint", "--root", root);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain(`rules.${USAGE} has an unknown key "max"; expected severity`);

    await Bun.write(join(root, "skillset.lint.yaml"), "version: 1\npackages: { acme: ./lint/acme }\n");
    await commitFixture(root);
    await Bun.write(join(root, "lint/acme/skillset.lint-package.yaml"), conditions("bodyLines"));
    const since = await lint(root, "--since", "HEAD");
    expect(since.report.selection?.policyChanges).toMatchObject({
      state: "observed",
      value: [{ judges: { after: "bodyLines (rendered) > max", before: "bodyCharacters (rendered) > max" }, ruleId: EXPANDED }],
    });
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain("it judged bodyCharacters (rendered) > max, and now judges bodyLines (rendered) > max");
  });

  test("--since trusts a pin that did not move, and says so when the pinned version is no longer installed", async () => {
    const root = await contractFixture({ ...WITHOUT_POLICY, ...installed("1.2.0"), ".gitignore": "node_modules/", "skillset.lint.yaml": pinned("1.2.0") });
    await commitFixture(root);
    const same = await lint(root, "--since", "HEAD");
    expect(same.report.selection).toMatchObject({ changedPaths: [], ignoredPaths: 0, policyChanges: { state: "observed", value: [] }, units: [] });
    expect(same.report.selection?.everything).toBeUndefined();

    // An upgrade: another version is installed, and the pin moves with it.
    for (const [file, text] of Object.entries({ ...installed("1.3.0", 7), "skillset.lint.yaml": pinned("1.3.0") })) await Bun.write(join(root, file), text);
    const { report } = await lint(root, "--since", "HEAD");
    expect(report.status).toBe("blocked");
    expect(report.selection).toMatchObject({
      changedPaths: ["skillset.lint.yaml"],
      everything: "the lint policy at HEAD can't be read, so what it changed is unknown",
      notSelected: { units: 0 },
      policyChanges: { reason: expect.stringContaining("packages.acme pins acme-rules 1.2.0, but node_modules/acme-rules holds acme-rules 1.3.0"), state: "unavailable" },
    });
    expect(flat((await human(root, "--since", "HEAD")).stdout)).toContain("changes since HEAD unknown: lint policy: skillset.lint.yaml: packages.acme pins acme-rules 1.2.0");

    // The pin is the only record of what is installed, so a version that moved without it stops the run.
    await Bun.write(join(root, "skillset.lint.yaml"), pinned("1.2.0"));
    const stale = await runSkillsetCli("check", "--only", "lint", "--root", root);
    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain("install 1.2.0, or change the pin and review what the new version sets");
  });
});

describe("explain", () => {
  const explain = async (root: string, path: string) => {
    const result = await runSkillsetCli("explain", path, "--json", "--root", root);
    return { ...result, data: JSON.parse(result.stdout).data };
  };
  const LARGE = { ...FILES, ".skillset/shared/inner.md": `${"Long line of text. ".repeat(1200)}\n` };

  test("a partial lists its readers and what it adds to", async () => {
    const root = await contractFixture(LARGE);
    const { data, exitCode } = await explain(root, ".skillset/shared/inner.md");
    expect(exitCode).toBe(0);
    expect(data).toMatchObject({
      kind: "source-shared",
      lint: { state: "observed", value: { readers: { value: { direct: [], transitive: ["skill:alpha"] } } } },
    });
    expect(data.lint.value.findings.map(({ ruleId }: { ruleId: string }) => ruleId)).toEqual(["skill/body-characters"]);
    const text = await runSkillsetCli("explain", ".skillset/shared/inner.md", "--root", root);
    expect(text.stdout).toContain("read by 1 unit, 0 directly");
  });

  test("a skill shows its measurements and findings", async () => {
    const root = await contractFixture(LARGE);
    const text = await runSkillsetCli("explain", ".skillset/skills/alpha/SKILL.md", "--root", root);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("warning skill/body-characters");
    expect(text.stdout).toMatch(/\+[\d,]+ characters from\s+\.skillset\/shared\/outer\.md/);
    expect(text.stdout).toMatch(/body is 22,\d{3} characters; the limit is 20,000/);
    expect(text.stdout).toMatch(/measured \.skillset\/skills\/alpha\/SKILL\.md\n\s+description characters \d+, body characters \d+, body lines \d+/);
  });

  test("a source file keeps its findings when the render fails", async () => {
    const root = await contractFixture({ ...FILES, ".skillset/skills/beta/SKILL.md": skill("beta", "[a](references/none.md)") });
    const { data, exitCode, stdout } = await explain(root, ".skillset/skills/beta/SKILL.md");
    expect(exitCode).toBe(1);
    expect(JSON.parse(stdout).diagnostics).toMatchObject([{ code: "explain.render-failed", severity: "error" }]);
    expect(data).toMatchObject({ entries: [], kind: "source-skill", lint: { value: { status: "incomplete", units: ["skill:beta"] } } });
    expect(data.lint.value.findings.map(({ ruleId }: { ruleId: string }) => ruleId)).toContain("skill/bundle-link-missing");
    const text = await runSkillsetCli("explain", ".skillset/skills/beta/SKILL.md", "--root", root);
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain("skill/bundle-link-missing");
    expect(text.stdout).toContain("the render failed");
    // Nothing is known about a path that no unit owns, so the error stands alone.
    const other = await runSkillsetCli("explain", ".skillset/shared/inner.md", "--root", root);
    expect(other.exitCode).toBe(1);
    expect(other.stdout).toBe("");
  });

  test("answers when lint cannot finish, and keeps unknown paths unknown", async () => {
    const root = await contractFixture({ ...FILES, ".skillset/tests/probe.yaml": "nope: [\n" });
    const known = await explain(root, ".skillset/skills/beta/SKILL.md");
    expect(known.data.lint).toMatchObject({ state: "observed", value: { status: "incomplete" } });
    await mkdir(join(root, "docs"));
    await Bun.write(join(root, "docs/note.md"), "Note.\n");
    const unknown = await explain(root, "docs/note.md");
    expect(unknown).toMatchObject({ data: { kind: "unknown", lint: { state: "absent" } }, exitCode: 1 });
  });
});
