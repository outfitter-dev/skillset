/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { countCharacters } from "../lint-facts";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import { verifySkillsetResult } from "../build";
import {
  EXTRACT,
  FOLD,
  GEARS_BODY,
  GEARS_DESCRIPTION,
  SKILLS,
  WHEEL_BODY,
  WHEEL_DESCRIPTION,
  WORKSHOP,
  tree,
  workshop,
} from "./source-refactor-fixture";

const PLAYBOOK = `${WHEEL_BODY}\n`;

describe("source refactor plan", () => {
  test("a fold plan shows the mapping, the generated output, what is lost and what a person still has to do", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });

    expect(plan.state).toBe("ready");
    expect(plan.mapping).toEqual([
      { from: `${SKILLS}/true-wheel/SKILL.md`, role: "entry", to: FOLD.to },
      {
        from: `${SKILLS}/true-wheel/references/spoke-tension.md`,
        role: "companion",
        to: `${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md`,
      },
    ]);
    expect(plan.rationale.join("\n")).toContain("which skill:tune-gears owns");
    expect(plan.collateral).toEqual({
      added: [
        ".agents/skills/tune-gears/references/true-wheel.md",
        ".agents/skills/tune-gears/references/true-wheel/references/spoke-tension.md",
        ".claude/skills/tune-gears/references/true-wheel.md",
        ".claude/skills/tune-gears/references/true-wheel/references/spoke-tension.md",
      ],
      changed: [".agents/skills/skillset.lock", ".claude/skills/skillset.lock"],
      removed: [
        ".agents/skills/true-wheel/SKILL.md",
        ".agents/skills/true-wheel/references/spoke-tension.md",
        ".claude/skills/true-wheel/SKILL.md",
        ".claude/skills/true-wheel/references/spoke-tension.md",
      ],
    });
    expect(plan.directEntryLosses).toEqual(
      (["claude", "codex"] as const).flatMap((target) => [
        { loss: "direct-invocation", skill: "skill:true-wheel", target },
        { loss: "auto-selection", skill: "skill:true-wheel", target },
      ])
    );
    expect(plan.evaluations).toEqual([]);
    expect(plan.refusals).toEqual([]);
  });

  test("context is counted in characters the way lint facts count them", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const menu = { after: countCharacters(GEARS_DESCRIPTION), before: countCharacters(WHEEL_DESCRIPTION) + countCharacters(GEARS_DESCRIPTION) };
    // Lint counts a body from the end of the frontmatter, so it includes the blank line a playbook does not keep.
    const body = (text: string) => countCharacters(`\n${text}\n`);
    const route = { after: body(GEARS_BODY) + countCharacters(PLAYBOOK), before: body(WHEEL_BODY) };

    expect(menu).toEqual({ after: 26, before: 48 });
    expect(route).toEqual({ after: 133, before: 73 });
    expect(plan.context).toEqual([
      { menuCharacters: menu, routeCharacters: route, target: "claude" },
      { menuCharacters: menu, routeCharacters: route, target: "codex" },
    ]);
  });

  test("other placements are shown with their costs, and only the selected one is planned", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });

    expect(plan.alternatives.filter(({ selected }) => selected).map(({ placement }) => placement)).toEqual([FOLD.to]);
    expect(plan.alternatives.map(({ placement }) => placement)).toEqual([
      FOLD.to,
      `${SKILLS}/patch-tube/references/true-wheel.md`,
      `${SKILLS}/true-wheel (leave as a skill)`,
      `${SKILLS}/true-wheel (leave as a skill only a person can invoke)`,
    ]);
    for (const { costs } of plan.alternatives) expect(costs.length).toBeGreaterThan(0);
  });

  test("the plan compiles in a disposable workspace and compares three states", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const [before, intermediate, final] = plan.isolation?.states ?? [];

    expect(plan.isolation?.states.map(({ state }) => state)).toEqual(["before", "intermediate", "final"]);
    expect(before?.skills).toEqual(["skill:patch-tube", "skill:true-wheel", "skill:tune-gears"]);
    expect(intermediate?.skills).toEqual(["skill:patch-tube", "skill:tune-gears"]);
    expect(before?.digest).not.toBe(intermediate?.digest);
    expect(final?.digest).toBe(intermediate?.digest);
    expect(plan.isolation?.rebuildIdentical).toBe(true);
    // The claim is deliberately narrow: equal bytes say nothing about behavior.
    expect(plan.isolation?.proves).toBe("reproduction only");
  });

  test("a preview writes nothing, and the same workspace gives the same digest", async () => {
    const root = await workshop();
    const before = await tree(root);
    const first = await planSourceRefactor({ ...FOLD, rootPath: root });
    const second = await planSourceRefactor({ ...FOLD, rootPath: root });

    expect(await tree(root)).toEqual(before);
    expect(second.digest).toBe(first.digest);
    expect(first.digest).toBe(`sha256:${first.planHash}`);
  });

  test("a plain mention of the folded skill is a task, and its bytes are left alone", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const tube = `${SKILLS}/patch-tube/SKILL.md`;

    expect(plan.tasks).toContain(`unmarked source mention may need manual update in ${tube}; plain prose is never rewritten`);
    expect(plan.tasks.some((task) => task.startsWith(`${SKILLS}/true-wheel/SKILL.md mentions references/spoke-tension.md, which the plan moves to `))).toBe(true);
    expect(plan.tasks.some((task) => task.includes('The description the fold removes was: "True a wobbling wheel."'))).toBe(true);
    expect(plan.operations.some((operation) => "path" in operation && operation.path === tube)).toBe(false);

    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await readFile(join(root, tube), "utf8")).toBe(WORKSHOP[tube] ?? "");
  });
});

describe("source refactor write", () => {
  test("a reviewed fold writes the source and the generated output the plan showed", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const report = await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const after = await tree(root);

    expect(report.applied).toBe(true);
    expect(await readFile(join(root, FOLD.to), "utf8")).toBe(PLAYBOOK);
    expect(Object.keys(after).filter((path) => path.includes("true-wheel")).toSorted()).toEqual(
      [...plan.collateral.added, ...plan.mapping.map(({ to }) => to)].toSorted()
    );
    expect(Object.keys(after).some((path) => path.startsWith(`${SKILLS}/true-wheel/`))).toBe(false);
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
  });

  test("a second write of the same plan changes nothing", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const written = await tree(root);
    const again = await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });

    expect(again).toMatchObject({ applied: true, operations: [], state: "applied", writtenPaths: [] });
    expect(await tree(root)).toEqual(written);
    expect((await planSourceRefactor({ ...FOLD, rootPath: root })).state).toBe("applied");
  });

  test("fold then extract returns the name, description and body, and nothing else of the frontmatter", async () => {
    const original = `---\nname: true-wheel\ndescription: ${WHEEL_DESCRIPTION}\nallowed_tools:\n  claude: [Read]\n  codex: false\n---\n\n${WHEEL_BODY}\n`;
    const root = await workshop({ [`${SKILLS}/true-wheel/SKILL.md`]: original });
    const start = await tree(root);
    const fold = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(fold.tasks).toContain("frontmatter of skill:true-wheel has no place in a reference file and is dropped: allowed_tools");
    expect(fold.permissions.find(({ target }) => target === "claude")?.missingGrants).toEqual(["Read"]);
    expect(fold.tasks.some((task) => task.startsWith("on claude, skill:tune-gears lacks tool grants the folded skill had (Read)"))).toBe(true);
    await applySourceRefactor({ ...FOLD, reviewed: fold.digest, rootPath: root });

    const extract = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    expect(extract.directEntryLosses).toEqual([]);
    expect(extract.replay.mapping.skills["tune-gears"]).toEqual({ kind: "split", to: [{ skill: "tune-gears" }, { skill: "true-wheel" }] });
    await applySourceRefactor({ ...EXTRACT, reviewed: extract.digest, rootPath: root });
    const end = await tree(root);

    // Not restored: every frontmatter field but the name and the description given.
    expect(await readFile(join(root, `${SKILLS}/true-wheel/SKILL.md`), "utf8")).toBe(
      `---\nname: true-wheel\ndescription: ${WHEEL_DESCRIPTION}\n---\n\n${WHEEL_BODY}\n`
    );
    const sourcePaths = (files: Readonly<Record<string, string>>) => Object.keys(files).filter((path) => path.startsWith(".skillset/")).toSorted();
    expect(sourcePaths(end)).toEqual(sourcePaths(start));
    const changed = Object.keys(start).filter((path) => start[path] !== end[path]).toSorted();
    expect(changed.filter((path) => !path.endsWith("skillset.lock"))).toEqual([
      ".claude/skills/true-wheel/SKILL.md",
      `${SKILLS}/true-wheel/SKILL.md`,
    ]);
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
  });
});
