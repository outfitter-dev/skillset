/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { verifySkillsetResult } from "../build";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import { moveSource, planSourceMove } from "../source-move";
import { EXTRACT, FOLD, SKILLS, tree, workshop } from "./source-refactor-fixture";

const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;

/** A skill with three companion directories, one of them nested, so its directory empties through several children. */
const KIT = {
  [`${SKILLS}/true-wheel/assets/rim/profile.txt`]: "box section\n",
  [`${SKILLS}/true-wheel/scripts/measure.sh`]: "#!/bin/sh\necho 0.3\n",
};

/** Every directory under `root` that holds nothing. */
async function emptyDirectories(root: string): Promise<readonly string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const held = new Set(entries.map((entry) => entry.parentPath));
  return entries.filter((entry) => entry.isDirectory() && !held.has(join(entry.parentPath, entry.name))).map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1)).toSorted();
}

describe("source refactor of a skill with several companion directories", () => {
  test("a fold leaves no empty directory in source or output, runs again as a no-op, and extracts back", async () => {
    const root = await workshop(KIT);
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.refusals).toEqual([]);
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });

    expect(await emptyDirectories(root)).toEqual([]);
    expect((await readdir(join(root, SKILLS))).toSorted()).toEqual(["patch-tube", "tune-gears"]);
    expect((await readdir(join(root, ".claude/skills"))).toSorted()).toEqual(["patch-tube", "skillset.lock", "tune-gears"]);
    expect((await readdir(join(root, ".agents/skills"))).toSorted()).toEqual(["patch-tube", "skillset.lock", "tune-gears"]);

    const folded = await tree(root);
    const again = await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(again).toMatchObject({ applied: true, state: "applied", writtenPaths: [] });
    expect(await tree(root)).toEqual(folded);

    const back = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    expect(back.refusals).toEqual([]);
    await applySourceRefactor({ ...EXTRACT, reviewed: back.digest, rootPath: root });
    expect(await emptyDirectories(root)).toEqual([]);
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
    const restored = await tree(root);
    const source = (files: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(SKILLS)));
    expect(source(restored)).toEqual(source(before));
  });

  test("a move of the same skill into a plugin still takes its source directory whole and leaves a current build", async () => {
    const root = await workshop({ ...KIT, ".skillset/plugins/bench/skillset.yaml": "skillset:\n  name: bench\n" });
    const request = { from: `${SKILLS}/true-wheel`, rootPath: root, to: ".skillset/plugins/bench/skills/true-wheel" };
    const plan = await planSourceMove(request);
    await moveSource({ ...request, expectedPlanHash: plan.planHash });
    expect((await readdir(join(root, SKILLS))).toSorted()).toEqual(["patch-tube", "tune-gears"]);
    expect((await emptyDirectories(root)).filter((path) => path.startsWith(".skillset"))).toEqual([]);
    expect((await readdir(join(root, ".skillset/plugins/bench/skills/true-wheel"), { recursive: true })).toSorted()).toEqual([
      "SKILL.md", "assets", "assets/rim", "assets/rim/profile.txt", "references", "references/spoke-tension.md", "scripts", "scripts/measure.sh",
    ]);
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
  });
});

describe("source refactor of a skill with an empty directory", () => {
  test("a fold leaves the directory it did not empty, and the same fold run again has nothing to do", async () => {
    const root = await workshop();
    await mkdir(join(root, SKILLS, "true-wheel/notes/later"), { recursive: true });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect((await readdir(join(root, SKILLS, "true-wheel"), { recursive: true })).toSorted()).toEqual(["notes", "notes/later"]);

    const folded = await tree(root);
    const again = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(again).toMatchObject({ rationale: [`${FOLD.from} is absent or holds no file, and ${FOLD.to} exists, so there is nothing to do.`], state: "applied" });
    await expect(applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root })).resolves.toMatchObject({ applied: true, writtenPaths: [] });
    expect(await tree(root)).toEqual(folded);
  });

  test("a source that still holds a file beside a destination that exists is not taken for a written plan", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    await mkdir(join(root, SKILLS, "true-wheel/notes"), { recursive: true });
    await writeFile(join(root, SKILLS, "true-wheel/notes/later.txt"), "later\n");
    await expect(planSourceRefactor({ ...FOLD, rootPath: root })).rejects.toThrow(`destination already exists: ${FOLD.to}`);
  });
});

describe("source refactor refused plans", () => {
  test("a compile that fails gives the same digest every time, and writing it names the refusal", async () => {
    const root = await workshop({ [PLAYBOOK]: "# Cable pull\n", [`${SKILLS}/tune-gears/references/cable-pull/evals/evals.json`]: "{ not json" });
    const first = await planSourceRefactor({ ...cable, rootPath: root });
    const second = await planSourceRefactor({ ...cable, rootPath: root });
    expect(first.refusals.map(({ code }) => code)).toEqual(["isolated-compile"]);
    // The path is shown from the workspace root. The name of the disposable copy is random and is in no part of a plan.
    expect(first.refusals[0]?.message).toStartWith(
      `the change did not compile in a disposable workspace: skillset: ${SKILLS}/cable-pull/evals/evals.json must contain valid JSON`
    );
    expect(JSON.stringify(first)).not.toContain("skillset-source-rename-");
    expect(second.digest).toBe(first.digest);
    await expect(applySourceRefactor({ ...cable, reviewed: first.digest, rootPath: root })).rejects.toThrow(
      "plan is refused and nothing was written:\nisolated-compile: the change did not compile in a disposable workspace"
    );
  });
});
