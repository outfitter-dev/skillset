import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { tempEntriesLeftBy } from "../../../../scripts/test-helpers/fixture-root";
import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";
import { replayLintDraft, type LintReplayRequest } from "../lint-replay";
import { withLintFixture } from "../lint-snapshot";
import { writeTree } from "./lint-fix-fixture";

const DRAFT = "drafts/size.yaml";
const COUNT = "plugin/skill-count";
const BODY = "skill/body-characters";
const draftOf = (rules: string): string => `version: 1\nrules:\n${rules}`;

const git = (root: string, ...args: readonly string[]): string => {
  const { status, stderr, stdout } = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: testGitEnv() });
  if (status !== 0) throw new Error(stderr);
  return stdout.trim();
};

async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

const commit = (root: string, name: string): string => {
  git(root, "add", "-A");
  git(root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", name, "--allow-empty");
  git(root, "tag", name);
  return git(root, "rev-parse", "HEAD");
};

const skillFile = (name: string, body = "Do the work.") => `---\nname: ${name}\ndescription: Use it for ${name}.\n---\n\n${body}\n`;
const PLUGIN = ".skillset/plugins/kit";
const WORKSPACE = { "skillset.yaml": "compile:\n  targets: [claude, codex]\n" };
const skills = (count: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: count }, (_one, index) => [`${PLUGIN}/skills/skill-${index}/SKILL.md`, skillFile(`skill-${index}`)]));
const plugin = (count: number): Record<string, string> => ({
  ...WORKSPACE,
  [`${PLUGIN}/skillset.yaml`]: "skillset:\n  name: kit\n  description: A kit.\n",
  ...skills(count),
});

/** Every file under a directory, Git's own included, with its bytes. */
async function tree(root: string): Promise<Record<string, string>> {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name)).toSorted();
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, (await readFile(file).catch(() => Buffer.from("link"))).toString("base64")] as const)));
}

/** Replay, and check that nothing in the workspace or its repository changed. */
async function replay(root: string, request: Partial<LintReplayRequest>) {
  const before = await tree(root);
  const report = await replayLintDraft(root, { draftPath: DRAFT, fixtures: [], revisions: [], ...request });
  expect(await tree(root)).toEqual(before);
  return report;
}

async function repository(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await writeTree(files);
  git(root, "init", "-q");
  return root;
}

describe("a draft over pinned revisions", () => {
  test("shows 48 skills become 29, at a limit of 30 and of 50", async () => {
    const root = await repository(plugin(48));
    const before = commit(root, "before");
    await rm(join(root, PLUGIN, "skills"), { recursive: true });
    await write(root, skills(29));
    const after = commit(root, "after");
    await write(root, { [DRAFT]: draftOf(`  ${COUNT}: { max: 30 }\n`), "drafts/loose.yaml": draftOf(`  ${COUNT}: { max: 50 }\n`) });

    const tight = await replay(root, { revisions: ["before", "after"] });
    expect(tight).toMatchObject({
      comparisons: [{
        from: "before",
        rules: [{ added: [], changed: [], removed: [{ actual: 48, owners: ["plugin:kit"], subject: "present" }], ruleId: COUNT, state: "compared" }],
        to: "after",
      }],
      draft: { path: DRAFT, rules: { [COUNT]: { max: 30 } } },
      snapshots: [
        { input: { commit: before, revision: "before" }, rules: [{ evaluated: 1, findings: [{ actual: 48 }], measured: [{ unit: "plugin:kit", value: 48 }], state: "ran" }], state: "judged" },
        { input: { commit: after, revision: "after" }, rules: [{ evaluated: 1, findings: [], measured: [{ unit: "plugin:kit", value: 29 }], state: "ran" }], state: "judged" },
      ],
      status: "complete",
    });
    const loose = await replay(root, { draftPath: "drafts/loose.yaml", revisions: ["before", "after"] });
    expect(loose.snapshots.map(({ rules }) => [rules[0]?.findings.length, rules[0]?.measured?.[0]?.value])).toEqual([[0, 48], [0, 29]]);
    expect(loose.comparisons[0]?.rules).toEqual([{ added: [], changed: [], removed: [], ruleId: COUNT, state: "compared", unchanged: 0 }]);

    // The inputs are the same, so their digests are. The rules differ, so theirs is not.
    expect(loose.snapshots.map(({ digest }) => digest)).toEqual(tight.snapshots.map(({ digest }) => digest));
    expect(tight.snapshots[0]?.digest).not.toBe(tight.snapshots[1]?.digest);
    expect(loose.draft.digest).not.toBe(tight.draft.digest);
  }, 60_000);

  test("keeps a missing revision in place, and claims no change across it", async () => {
    const root = await repository({ ...plugin(3), [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
    commit(root, "first");
    const report = await replay(root, { revisions: ["first", "never-made", "HEAD"] });
    expect(report.status).toBe("incomplete");
    expect(report.snapshots.map(({ state }) => state)).toEqual(["judged", "missing", "judged"]);
    expect(report.snapshots[1]).toEqual({
      input: { kind: "revision", revision: "never-made" },
      omitted: [],
      reason: "never-made names no commit in this clone; nothing was fetched",
      rules: [],
      state: "missing",
      units: [],
    });
    expect(report.comparisons.map(({ from, rules, to }) => [from, to, rules.map(({ state }) => state)])).toEqual([
      ["first", "never-made", ["incomplete"]],
      ["never-made", "HEAD", ["incomplete"]],
    ]);
  });

  test("shows a renamed skill as one that is gone and one that is new", async () => {
    const long = "A long line of the body.\n".repeat(10);
    const root = await repository({ ...WORKSPACE, ".skillset/skills/old/SKILL.md": skillFile("old", long), ".skillset/skills/same/SKILL.md": skillFile("same", long) });
    commit(root, "before");
    await rm(join(root, ".skillset/skills/old"), { recursive: true });
    await write(root, { ".skillset/skills/new/SKILL.md": skillFile("new", long), ".skillset/skills/same/SKILL.md": skillFile("same", `${long}More.`) });
    commit(root, "after");
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 100 }\n`) });
    const [comparison] = (await replay(root, { revisions: ["before", "after"] })).comparisons;
    expect(comparison?.rules).toMatchObject([{
      added: [{ owners: ["skill:new"], subject: "absent" }],
      changed: [{ owners: ["skill:same"] }],
      removed: [{ owners: ["skill:old"], subject: "absent" }],
      unchanged: 0,
    }]);
  });

  test("judges only with the draft, not with the policy the revision had", async () => {
    const root = await repository({ ...WORKSPACE, ".skillset/skills/a/SKILL.md": skillFile("a"), "skillset.lint.yaml": `version: 1\nrules:\n  ${BODY}: { max: 1 }\n` });
    commit(root, "first");
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 1000 }\n`) });
    const [snapshot] = (await replay(root, { revisions: ["first"] })).snapshots;
    expect(snapshot?.rules.map(({ findings, ruleId }) => [ruleId, findings.length])).toEqual([[BODY, 0]]);
  });

  test("reads a workspace in a subdirectory, and says when a revision doesn't have it", async () => {
    const outer = await repository({ "README.md": "Outer.\n" });
    commit(outer, "empty");
    const root = join(outer, "tools");
    await write(root, { ...WORKSPACE, ".skillset/skills/a/SKILL.md": skillFile("a"), [DRAFT]: draftOf(`  ${BODY}: { max: 10 }\n`) });
    commit(outer, "tools");
    const report = await replay(root, { revisions: ["empty", "tools"] });
    expect(report.snapshots).toMatchObject([{ reason: expect.stringContaining("does not have tools/"), state: "missing" }, { state: "judged", units: ["skill:a", "workspace"] }]);
  });

  test("says that a revision that isn't a workspace can't be used", async () => {
    const root = await repository({ "README.md": "Early.\n" });
    commit(root, "early");
    await write(root, { ...WORKSPACE, ".skillset/skills/a/SKILL.md": "---\nname: [\n---\n\nBody.\n" });
    commit(root, "broken");
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 10 }\n`) });
    const report = await replay(root, { revisions: ["broken"] });
    expect(report).toMatchObject({ snapshots: [{ digest: expect.any(String), rules: [], state: "unusable" }], status: "incomplete" });
    expect(report.snapshots[0]?.reason).toContain(".skillset/skills/a/SKILL.md");
    expect(report.snapshots[0]?.reason).not.toContain("skillset-lint-snapshot-");
  });

  test("runs nothing a repository configures, fetches nothing, and leaves no copy", async () => {
    const root = await repository({ ...WORKSPACE, ".gitattributes": "* filter=trap text eol=crlf\n", ".skillset/skills/a/SKILL.md": skillFile("a") });
    commit(root, "first");
    const trap = join(root, "trap.sh");
    const ran = join(root, "ran");
    await writeFile(trap, `#!/bin/sh\ntouch '${ran}'\ncat\n`);
    await chmod(trap, 0o755);
    for (const key of ["filter.trap.smudge", "filter.trap.clean", "filter.trap.process", "core.fsmonitor", "diff.trap.textconv"]) git(root, "config", key, trap);
    await writeFile(join(root, ".git/hooks/post-checkout"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 1 }\n`) });
    const { leftovers } = await tempEntriesLeftBy("skillset-lint-snapshot-", async () => {
      expect((await replay(root, { revisions: ["first"] })).status).toBe("complete");
    });
    expect(leftovers).toEqual([]);
    expect(existsSync(ran)).toBe(false);
  });

  test("compares a revision that is given again", async () => {
    const root = await repository({ ...plugin(3), [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
    commit(root, "over");
    await rm(join(root, PLUGIN, "skills/skill-0"), { recursive: true });
    commit(root, "under");
    const report = await replay(root, { revisions: ["over", "under", "over"] });
    expect(report.snapshots.map(({ rules }) => rules[0]?.findings.length)).toEqual([1, 0, 1]);
    expect(report.comparisons).toMatchObject([{ from: "over", rules: [{ removed: [{}] }], to: "under" }, { from: "under", rules: [{ added: [{}] }], to: "over" }]);
  });

  test("shows the length of a description past the providers' own maximum", async () => {
    const described = (length: number) => ({ ".skillset/skills/a/SKILL.md": `---\nname: a\ndescription: ${"d".repeat(length)}\n---\n\nBody.\n` });
    const root = await repository({ ...WORKSPACE, ...described(600) });
    commit(root, "long");
    await write(root, described(1100));
    commit(root, "longer");
    await write(root, { [DRAFT]: draftOf("  skill/description-budget: { max: 500 }\n") });
    const report = await replay(root, { revisions: ["long", "longer"] });
    expect(report.snapshots.map(({ rules }) => [rules[0]?.findings[0]?.actual, rules[0]?.measured])).toEqual([
      [600, [{ unit: "skill:a", value: 600 }]],
      [1100, [{ unit: "skill:a", value: 1100 }]],
    ]);
    expect(report.comparisons[0]?.rules).toMatchObject([{ added: [], changed: [{ after: 1100, before: 600 }], removed: [] }]);
  });

  test("measures the value that decides, when a condition compares more than one with max", async () => {
    const rule = (id: string, join: string) => `  team/${id}:
    subject: skill
    when: { ${join}: [{ fact: bodyCharacters, gt: max, phase: source }, { fact: descriptionCharacters, gt: max, phase: source }] }
    max: 5
    message: Too much
    examples:
      - { facts: { bodyCharacters: 9, descriptionCharacters: 9 }, expect: finding }
      - { facts: { bodyCharacters: 1, descriptionCharacters: 1 }, expect: pass }
`;
    const root = await writeTree({
      ...WORKSPACE,
      ".skillset/skills/a/SKILL.md": `---\nname: a\ndescription: ${"d".repeat(40)}\n---\n\n${"b".repeat(90)}\n`,
      [DRAFT]: "version: 1\npackages:\n  team: ../lint/team\nrules:\n  team/both: { max: 50 }\n  team/either: { max: 50 }\n",
      "lint/team/skillset.lint-package.yaml": `version: 1\nnamespace: team\nrules:\n${rule("both", "all")}${rule("either", "any")}`,
    });
    const [snapshot] = (await replay(root, { fixtures: ["."] })).snapshots;
    const [both, either] = snapshot?.rules ?? [];
    expect(both).toMatchObject({ findings: [], measured: [{ value: 40 }], ruleId: "team/both" });
    expect(either?.findings[0]?.actual).toBe(either?.measured?.[0]?.value);
    expect(either?.measured?.[0]?.value).toBeGreaterThanOrEqual(90);
  });

  test("says which units another limit could not judge", async () => {
    const files = (join: string, max: number) => ({
      ...WORKSPACE,
      ".skillset/skills/a/SKILL.md": skillFile("a", "[a](references/none.md)"),
      [DRAFT]: `version: 1\npackages:\n  team: ../lint/team\nrules:\n  team/both: { max: ${max} }\n`,
      "lint/team/skillset.lint-package.yaml": `version: 1
namespace: team
rules:
  team/both:
    subject: skill
    when: { ${join}: [{ fact: bodyCharacters, gt: max, phase: source }, { fact: bodyCharacters, gt: max, phase: rendered }] }
    max: 5
    message: Too much
    examples:
      - { facts: { bodyCharacters: 9 }, expect: finding }
      - { facts: { bodyCharacters: 1 }, expect: pass }
`,
    });
    // The first passes on the authored length alone, and the second reports it. The rendered one could move both.
    for (const [join, max, reported] of [["all", 500, 0], ["any", 5, 1]] as const) {
      const root = await writeTree(files(join, max));
      const [snapshot] = (await replay(root, { fixtures: ["."] })).snapshots;
      expect(snapshot).toMatchObject({ renderFailure: {}, state: "judged" });
      expect(snapshot?.rules).toMatchObject([{ evaluated: 1, skipped: [], unmeasured: [{ reason: "unavailable", unit: "skill:a" }] }]);
      expect(snapshot?.rules[0]?.findings).toHaveLength(reported);
      expect(snapshot?.rules[0]).not.toHaveProperty("measured");
    }
  });

  test("uses the ignore files of the snapshot, not those of the checkout or the user", async () => {
    // Skillset places its own hooks when the skill directories are ignored, and it can't add them to settings that already differ from their source.
    const IGNORED = "tools/.claude/skills/\ntools/.agents/skills/\n";
    const outer = await repository({ ".gitignore": IGNORED });
    const root = join(outer, "tools");
    await write(root, { ...WORKSPACE, ".claude/settings.json": "{\"permissions\":{}}\n", ".skillset/_claude/settings.json": "{\"model\":\"example\"}\n", ".skillset/skills/a/SKILL.md": skillFile("a") });
    commit(outer, "ignored");
    await write(outer, { ".gitignore": "" });
    commit(outer, "tracked");
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 1 }\n`) });
    const outcome = async () => (await replay(root, { revisions: ["ignored", "tracked"] })).snapshots;
    const now = await outcome();
    expect(now.map(({ state }) => state)).toEqual(["incomplete", "judged"]);
    await write(outer, { ".git/info/exclude": IGNORED, ".gitignore": IGNORED, excludes: IGNORED });
    git(outer, "config", "core.excludesFile", join(outer, "excludes"));
    expect(await outcome()).toEqual(now);
  });

  test("doesn't fetch what a partial clone lacks", async () => {
    const origin = await repository({ ...WORKSPACE, ".skillset/skills/a/SKILL.md": skillFile("a") });
    commit(origin, "first");
    await write(origin, { ".skillset/skills/a/SKILL.md": skillFile("a", "Changed.") });
    commit(origin, "second");
    git(origin, "config", "uploadpack.allowFilter", "true");
    const root = join(await writeTree({}), "clone");
    git(origin, "clone", "-q", "--filter=blob:none", pathToFileURL(origin).href, root);
    await write(root, { [DRAFT]: draftOf(`  ${BODY}: { max: 1 }\n`) });
    const report = await replay(root, { revisions: ["first", "second"] });
    expect(report.snapshots).toMatchObject([{ reason: expect.stringContaining("nothing was fetched"), state: "missing" }, { state: "judged" }]);
  });

  test("leaves out a link that leads outside the snapshot, and says so", async () => {
    const outside = await writeTree({ "secret.md": "Secret.\n" });
    const root = await repository({ ...WORKSPACE, ".skillset/skills/a/SKILL.md": skillFile("a"), [DRAFT]: draftOf(`  ${BODY}: { max: 1000 }\n`) });
    await symlink(join(outside, "secret.md"), join(root, ".skillset/skills/a/secret.md"));
    await symlink("SKILL.md", join(root, ".skillset/skills/a/COPY.md"));
    commit(root, "first");
    const report = await replay(root, { fixtures: ["."], revisions: ["first"] });
    for (const snapshot of report.snapshots) {
      expect(snapshot).toMatchObject({ omitted: [".skillset/skills/a/secret.md"], state: "incomplete" });
    }
  });
});

describe("a draft over fixtures", () => {
  const FIXTURE = "fixtures/big";
  const nested = (files: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(files).map(([path, content]) => [`${FIXTURE}/${path}`, content]));

  test("needs no Git repository, and leaves a missing fixture visible", async () => {
    const root = await writeTree({ ...WORKSPACE, ...nested(plugin(3)), [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
    const report = await replay(root, { fixtures: [FIXTURE, `${FIXTURE}/`, "fixtures/none"] });
    expect(report).toMatchObject({
      comparisons: [],
      snapshots: [
        { input: { kind: "fixture", path: FIXTURE }, rules: [{ findings: [{ actual: 3 }] }], state: "judged" },
        { input: { kind: "fixture", path: "fixtures/none" }, state: "missing" },
      ],
      status: "incomplete",
    });
  });

  test("keeps its empty directories", async () => {
    const root = await writeTree({ ...WORKSPACE, ".skillset/rules/src/a.md": "Rule.\n", [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
    const [without] = (await replay(root, { fixtures: ["."] })).snapshots;
    await mkdir(join(root, "src"));
    const [kept] = (await replay(root, { fixtures: ["."] })).snapshots;
    expect(kept?.digest).not.toBe(without?.digest);
    let there: boolean | undefined;
    await withLintFixture(root, ".", async ({ rootPath }) => { there = existsSync(join(rootPath, "src")); });
    expect(there).toBe(true);
  });

  test("must be inside the workspace", async () => {
    const root = await writeTree({ ...WORKSPACE, [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
    const outside = await writeTree(WORKSPACE);
    await expect(replay(root, { fixtures: ["../other"] })).rejects.toThrow("outside the workspace");
    await symlink(outside, join(root, "linked"));
    expect((await replay(root, { fixtures: ["linked"] })).snapshots).toMatchObject([{ reason: expect.stringContaining("leads outside"), state: "unusable" }]);
  });

  test("uses a package rule as the package is now, and its version is part of the digest", async () => {
    const manifest = (present: boolean): string => `version: 1
namespace: team
rules:
  team/licensed:
    subject: skill
    when: { property: license, phase: source, present: ${present} }
    message: Check the license
    examples:
      - { properties: { license: MIT }, expect: ${present ? "finding" : "pass"} }
      - { properties: { license: null }, expect: ${present ? "pass" : "finding"} }
`;
    const root = await writeTree({
      ...WORKSPACE,
      ".skillset/skills/a/SKILL.md": skillFile("a"),
      [DRAFT]: "version: 1\npackages:\n  team: ../lint/team\nrules:\n  team/licensed: warning\n",
      "lint/team/skillset.lint-package.yaml": manifest(false),
    });
    const before = await replay(root, { fixtures: ["."] });
    expect(before.snapshots[0]?.rules).toMatchObject([{ findings: [{ owners: ["skill:a"] }], ruleId: "team/licensed" }]);
    await write(root, { "lint/team/skillset.lint-package.yaml": manifest(true) });
    const after = await replay(root, { fixtures: ["."] });
    expect(after.snapshots[0]?.rules).toMatchObject([{ findings: [] }]);
    expect(after.draft.digest).not.toBe(before.draft.digest);
  });
});

test("a revision that looks like an option is not given to Git", async () => {
  const root = await repository({ ...WORKSPACE, [DRAFT]: draftOf(`  ${COUNT}: { max: 2 }\n`) });
  commit(root, "first");
  expect((await replay(root, { revisions: ["--all"] })).snapshots).toMatchObject([{ reason: '"--all" is not a revision', state: "missing" }]);
});
