import { describe, expect, test } from "bun:test";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import type { LintReport } from "@skillset/schema";

import { runTestGit } from "../../../../scripts/test-helpers/git-remote";
import { commitFixture, contractFixture, runGit, runSkillsetCli } from "./contract-test-helpers";

const skill = (name: string, body = "Body.") => `---\nname: ${name}\ndescription: Use ${name}.\n---\n\n${body}\n`;

const FILES = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  ".skillset/shared/inner.md": "Inner.\n",
  ".skillset/shared/outer.md": "Outer.\n\n{{> shared:inner.md}}\n",
  ".skillset/skills/alpha/SKILL.md": skill("alpha", "{{> shared:outer.md}}"),
  ".skillset/skills/beta/SKILL.md": skill("beta"),
  ".skillset/skills/gamma/SKILL.md": skill("gamma"),
};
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
    expect(text.stdout).toMatch(/off, with no limit set: .*workspace\/plugin-count/);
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

    await write(root, ".skillset/shared/unread.md", "Nobody reads this.\n");
    const unmapped = await lint(root, "--since", "HEAD");
    expect(unmapped.exitCode).toBe(2);
    expect(unmapped.report.selection?.missingEvidence).toMatchObject([
      { code: "unmapped-path", path: ".skillset/shared/unread.md" },
    ]);

    const tree = await runTestGit(root, "rev-parse", "HEAD^{tree}");
    await runGit(root, "branch", "unrelated", await runTestGit(root, "commit-tree", tree, "-m", "unrelated"));
    const unrelated = await lint(root, "--since", "unrelated");
    expect(unrelated.report.selection?.missingEvidence[0]?.message).toContain("no merge base");
  });

  test("a workspace outside Git has no baseline", async () => {
    const root = await contractFixture(FILES);
    const result = await lint(root, "--since", "main");
    expect(result.exitCode).toBe(2);
    expect(result.report.selection?.missingEvidence).toMatchObject([{ code: "baseline-unavailable" }]);
  });
});

describe("explain", () => {
  const explain = async (root: string, path: string) => {
    const result = await runSkillsetCli("explain", path, "--json", "--root", root);
    return { ...result, data: JSON.parse(result.stdout).data };
  };
  const LARGE = { ...FILES, ".skillset/shared/inner.md": `${"Long line of text. ".repeat(600)}\n` };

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
    expect(text.stdout).toMatch(/\+\d+ characters from \.skillset\/shared\/outer\.md/);
    expect(text.stdout).toContain("measured .skillset/skills/alpha/SKILL.md");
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
