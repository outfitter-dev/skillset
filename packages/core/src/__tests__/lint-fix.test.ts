import { describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { previewLintFixes } from "../lint-fix";
import { BREAKING, DETAIL, FIX_WORKSPACE, GUIDE, MOVING, patchOf, writeTree } from "./lint-fix-fixture";

async function tree(root: string): Promise<Record<string, string>> {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).toSorted();
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(file, "utf8")] as const)));
}

/** Try each patch text against the workspace, and check that nothing in it was written. */
async function previewFixes(patches: Readonly<Record<string, string>>, files: Readonly<Record<string, string>> = FIX_WORKSPACE) {
  const root = await writeTree({ ...files, ...patches });
  const before = await tree(root);
  const report = await previewLintFixes(root, Object.keys(patches));
  expect(await tree(root)).toEqual(before);
  return report;
}

const only = async (patch: string, files?: Readonly<Record<string, string>>) => (await previewFixes({ "fix.patch": patch }, files)).candidates[0];

/** A package whose one rule reports a heading, and says the line it is on. */
const NO_NOTES = `version: 1
namespace: team
rules:
  team/no-notes:
    subject: skill
    when: { phase: source, heading: Notes }
    severity: warning
    message: Move notes out of the skill
    examples:
      - { name: without, body: "# Guide", expect: pass }
      - { name: with, body: "## Notes", expect: finding }
presets:
  team/base: { rules: { team/no-notes: warning } }
`;

describe("a suggested fix", () => {
  test("that shortens a skill and breaks its link is a regression, beside one that works", async () => {
    const report = await previewFixes({
      "fixes/cut.patch": await patchOf(FIX_WORKSPACE, BREAKING),
      "fixes/move.patch": await patchOf(FIX_WORKSPACE, MOVING),
    });
    expect(report).toMatchObject({ status: "ready", works: ["fixes/move.patch"] });
    const [cut, move] = report.candidates;
    expect(cut).toMatchObject({
      comparison: {
        added: [{ message: expect.stringContaining("references/detail.md"), ruleId: "skill/bundle-link-missing" }],
        // The render stopped at the link, so the shorter body is not claimed as a fix.
        incomplete: expect.arrayContaining(["skill/body-characters"]),
        removed: [],
      },
      files: [{ change: "changed", path: GUIDE }, { change: "removed", path: DETAIL }],
      state: "regression",
    });
    expect(move).toMatchObject({
      comparison: { added: [], changed: [], incomplete: [], removed: [{ ruleId: "skill/body-characters" }] },
      files: [{ change: "changed", path: GUIDE }, { change: "changed", path: DETAIL }],
      state: "works",
    });
  });

  test("has no effect when no problem goes away, though one gets smaller", async () => {
    const candidate = await only(await patchOf(FIX_WORKSPACE, { [GUIDE]: FIX_WORKSPACE[GUIDE].replace("Step 12 of the guide.\n", "") }));
    expect(candidate).toMatchObject({ comparison: { changed: [{ worse: false }] }, state: "no-effect" });
  });

  test("is a regression when it makes the same problem larger", async () => {
    const candidate = await only(await patchOf(FIX_WORKSPACE, { [GUIDE]: `${FIX_WORKSPACE[GUIDE]}One more step.\n` }));
    expect(candidate).toMatchObject({ comparison: { changed: [{ worse: true }] }, state: "regression" });
  });

  test("is a regression when it swaps one missing link for another", async () => {
    const files = { ...FIX_WORKSPACE, [GUIDE]: FIX_WORKSPACE[GUIDE].replace("detail.md", "gone.md") };
    const candidate = await only(await patchOf(files, { [GUIDE]: files[GUIDE].replace("gone.md", "lost.md") }), files);
    expect(candidate).toMatchObject({ comparison: { changed: [{ worse: true }] }, state: "regression" });
  });

  const twin = (name: string, description = "Use it for the twins.") => `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`;
  const TWINS = { ...FIX_WORKSPACE, ...Object.fromEntries(["one", "three", "two"].map((name) => [`.skillset/skills/${name}/SKILL.md`, twin(name)])) };

  test("works when it also takes one skill out of three that share a description", async () => {
    const candidate = await only(await patchOf(TWINS, { ...MOVING, ".skillset/skills/one/SKILL.md": twin("one", "Use it for one thing.") }), TWINS);
    expect(candidate).toMatchObject({
      comparison: { added: [], changed: [{ after: { owners: [expect.stringContaining("three"), expect.stringContaining("two")] }, worse: false }], removed: [{ ruleId: "skill/body-characters" }] },
      state: "works",
    });
  });

  test("is a regression when a skill joins those that share a description", async () => {
    const files = { ...TWINS, ".skillset/skills/one/SKILL.md": twin("one", "Use it for one thing.") };
    const candidate = await only(await patchOf(files, { ...MOVING, ".skillset/skills/one/SKILL.md": twin("one") }), files);
    expect(candidate).toMatchObject({ comparison: { added: [{ ruleId: "skill/duplicate-description" }] }, state: "regression" });
  });

  test("is a regression when it also widens what the skill may do, under a policy that says so", async () => {
    const wider = MOVING[GUIDE].replace("---\n\n", "allowed-tools: Bash\n---\n\n");
    const strict = { ...FIX_WORKSPACE, "skillset.lint.yaml": `${FIX_WORKSPACE["skillset.lint.yaml"]}  workspace/grant-widened: error\n` };
    const added = [{ ruleId: "workspace/grant-widened" }];
    expect(await only(await patchOf(strict, { ...MOVING, [GUIDE]: wider }), strict)).toMatchObject({ comparison: { added }, state: "regression" });
    expect(await only(await patchOf(strict, MOVING), strict)).toMatchObject({ comparison: { added: [] }, state: "works" });
    expect(await only(await patchOf(FIX_WORKSPACE, { ...MOVING, [GUIDE]: wider }))).toMatchObject({ comparison: { added: [] }, state: "works" });
  });

  test("can also change the root guidance that a workspace authors in place", async () => {
    const native = { ...FIX_WORKSPACE, "AGENTS.md": "# Guide\n\nRead the guide.\n", "skillset.yaml": `${FIX_WORKSPACE["skillset.yaml"]}workspace:\n  nativeAgents: true\n` };
    const change = { ...MOVING, "AGENTS.md": "# Guide\n\nRead the guide first.\n" };
    expect(await only(await patchOf(native, change), native)).toMatchObject({ files: [{ path: GUIDE }, { path: DETAIL }, { change: "changed", path: "AGENTS.md" }], state: "works" });
    // Where the guidance is authored in the source directory, the root file is output.
    const generated = { ...FIX_WORKSPACE, ".skillset/RULES.md": "Read the guide.\n" };
    expect(await only(await patchOf(generated, change), generated)).toMatchObject({ reason: "the patch changes AGENTS.md, which is not authored source", state: "unusable" });
  });

  test("works when a heading that a rule already reports only moves to another line", async () => {
    const files = {
      ...FIX_WORKSPACE,
      [GUIDE]: `${FIX_WORKSPACE[GUIDE]}\n## Notes\n\nA note.\n`,
      "lint/team/skillset.lint-package.yaml": NO_NOTES,
      "skillset.lint.yaml": "version: 1\npackages: { team: ./lint/team }\nextends: [team/base]\nrules:\n  skill/body-characters: { max: 200 }\n",
    };
    const candidate = await only(await patchOf(files, { ...MOVING, [GUIDE]: `${MOVING[GUIDE]}\n## Notes\n\nA note.\n` }), files);
    expect(candidate).toMatchObject({ comparison: { added: [], changed: [], removed: [{ ruleId: "skill/body-characters" }] }, state: "works" });
  });

  test("can add a file and keep its mode", async () => {
    const script = ".skillset/skills/guide/scripts/run.sh";
    const candidate = await only(await patchOf(FIX_WORKSPACE, { ...MOVING, [script]: "#!/bin/sh\n" }, [script]));
    expect(candidate).toMatchObject({ files: [{ path: GUIDE }, { path: DETAIL }, { change: "added", path: script }], state: "works" });
  });

  test("that doesn't load says why, without the name of the disposable copy", async () => {
    const candidate = await only(await patchOf(FIX_WORKSPACE, { [GUIDE]: "---\nname: [\n---\n\nBody.\n" }));
    expect(candidate?.state).toBe("does-not-render");
    expect(candidate?.reason).toContain(GUIDE);
    expect(candidate?.reason).not.toContain("skillset-source-rename-");
  });
});

describe("a patch that can't be tried", () => {
  const add = (path: string, mode = "100644", text = "x") =>
    `diff --git a/${path} b/${path}\nnew file mode ${mode}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${text}\n`;

  test.each([
    ["the policy", add("skillset.lint.yaml.new"), "which is not authored source"],
    ["the workspace config", add("skillset.yaml"), "which is not authored source"],
    ["a release record", add(".skillset/changes/x.md"), "which is not authored source"],
    ["generated output", add(".claude/skills/guide/SKILL.md"), "which is not authored source"],
    ["a file outside the workspace", add("../outside.md"), "does not apply"],
    ["a file outside, under an absolute path", add("/tmp/outside.md").replaceAll("a//tmp", "/tmp").replaceAll("b//tmp", "/tmp"), "not authored source"],
    ["a symbolic link", `${add(".skillset/skills/guide/link.md", "120000", "../../../../etc/passwd")}\\ No newline at end of file\n`, "which is not a regular file"],
    ["text that isn't a patch", "Shorten the body.\n", "does not apply"],
    ["an empty file", "", "does not apply"],
  ])("%s is refused with the reason", async (_name, patch, reason) => {
    const report = await previewFixes({ "fix.patch": patch });
    expect(report).toMatchObject({ candidates: [{ state: "unusable" }], status: "blocked", works: [] });
    expect(report.candidates[0]?.reason).toContain(reason);
    expect(report.candidates[0]?.reason).not.toContain("skillset-lint-fix-");
  });

  test("a policy kept beside the source is part of the policy, though the patch also fixes a skill", async () => {
    const shared = ".skillset/policies/team.yaml";
    const files = { ...FIX_WORKSPACE, "skillset.lint.yaml": `version: 1\nextends: [./${shared}]\n`, [shared]: "version: 1\nrules:\n  skill/body-characters: { max: 200 }\n" };
    expect(await only(await patchOf(files, MOVING), files)).toMatchObject({ state: "works" });
    for (const text of [undefined, "version: 1\nrules: { skill/body-characters: loud }\n"]) {
      expect(await only(await patchOf(files, { ...MOVING, [shared]: text }), files)).toMatchObject({ reason: expect.stringContaining(shared), state: "unusable" });
    }
  });

  test("a symbolic link that points elsewhere is a change, though the patch also fixes a skill", async () => {
    const link = ".skillset/skills/guide/link.md";
    const root = await writeTree({ ...FIX_WORKSPACE, "fix.patch": `${await patchOf(FIX_WORKSPACE, MOVING)}diff --git a/${link} b/${link}\nindex 1111111..2222222 120000\n--- a/${link}\n+++ b/${link}\n@@ -1 +1 @@\n-references/detail.md\n\\ No newline at end of file\n+SKILL.md\n\\ No newline at end of file\n`, "fine.patch": await patchOf(FIX_WORKSPACE, MOVING) });
    await symlink("references/detail.md", join(root, link));
    const [fix, fine] = (await previewLintFixes(root, ["fix.patch", "fine.patch"])).candidates;
    expect(fix).toMatchObject({ reason: `the patch changes ${link}, which is not a regular file`, state: "unusable" });
    // A link the patch leaves alone doesn't stop it from being tried.
    expect(fine?.state).not.toBe("unusable");
  });

  test("a patch for text the source no longer has does not apply, and the others are still tried", async () => {
    const report = await previewFixes({
      "a.patch": await patchOf({ [GUIDE]: "Other text.\n" }, { [GUIDE]: "New text.\n" }),
      "b.patch": await patchOf(FIX_WORKSPACE, MOVING),
      "c.patch": "",
    });
    expect(report.candidates.map(({ state }) => state)).toEqual(["unusable", "works", "unusable"]);
  });

  test("a missing patch is one candidate, and a path outside the workspace is an error", async () => {
    const root = await writeTree(FIX_WORKSPACE);
    expect((await previewLintFixes(root, ["none.patch"])).candidates).toMatchObject([{ reason: "none.patch does not exist", state: "unusable" }]);
    await expect(previewLintFixes(root, ["../fix.patch"])).rejects.toThrow("outside the workspace");
    await expect(previewLintFixes(root, [])).rejects.toThrow("at least one patch");
  });
});

describe("what a fix is compared with", () => {
  const broken = async (path: string, content: string) => {
    const root = await writeTree({ ...FIX_WORKSPACE, "fix.patch": await patchOf(FIX_WORKSPACE, MOVING) });
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
    return previewLintFixes(root, ["fix.patch"]);
  };

  test("a policy that can't be used is an error, not a clean result", async () => {
    await expect(broken("skillset.lint.yaml", "version: 1\nrules: { skill/body-lines: loud }\n")).rejects.toThrow("skillset.lint.yaml");
  });

  test("a workspace that doesn't render can be fixed, and what its rules could not say before is not called new", async () => {
    const files = { ...FIX_WORKSPACE, [GUIDE]: FIX_WORKSPACE[GUIDE].replace("detail.md", "absent.md") };
    const candidate = await only(await patchOf(files, { [GUIDE]: FIX_WORKSPACE[GUIDE] }), files);
    expect(candidate).toMatchObject({ comparison: { added: [], incomplete: [], removed: [{ ruleId: "skill/bundle-link-missing" }] }, state: "works" });
  });
});
