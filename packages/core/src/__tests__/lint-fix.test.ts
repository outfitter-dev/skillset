import { describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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
