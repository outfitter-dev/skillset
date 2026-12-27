/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { verifySkillsetResult } from "../build";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_DESCRIPTION, skill, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const SPOKE = `${SKILLS}/true-wheel/references/spoke-tension.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const TORQUE = { ".skillset/shared/references/torque.md": "# Torque\n\n5 Nm.\n" };
const RESOURCE = "resources:\n  - from: shared:references/torque.md\n    to: references/torque.md\n";
const wheel = (body: string, frontmatter = RESOURCE) => skill("true-wheel", WHEEL_DESCRIPTION, body, frontmatter);
const gears = (frontmatter: string, body = GEARS_BODY) => skill("tune-gears", GEARS_DESCRIPTION, body, frontmatter);
const of = (plan: SourceRefactorPlan, code: string) => plan.refusals.filter((refusal) => refusal.code === code).map(({ message }) => message);

describe("source refactor links to a shared resource", () => {
  const LINKED = {
    ...TORQUE,
    [SPOKE]: "# Spoke tension\n\nTighten to [the torque](torque.md).\n",
    [WHEEL]: wheel("# True a wheel\n\nSet [the torque](references/torque.md#rim) and read [the chart](references/spoke-tension.md)."),
  };

  test("a link to a resource both skills declare is rewritten to the destination's own copy, and the fold builds", async () => {
    const root = await workshop({ ...LINKED, [GEARS]: gears(RESOURCE) });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const companion = `${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md`;
    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([
      { from: "references/torque.md#rim", path: FOLD.to, to: "torque.md#rim" },
      { from: "references/spoke-tension.md", path: FOLD.to, to: "true-wheel/references/spoke-tension.md" },
      { from: "torque.md", path: companion, to: "../../torque.md" },
    ]);
    // The resource itself is not moved: the destination keeps the copy it already renders.
    expect(plan.mapping.map(({ from }) => from)).toEqual([WHEEL, SPOKE]);

    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
    expect(await readFile(join(root, ".claude/skills/tune-gears/references/true-wheel.md"), "utf8")).toContain("[the torque](torque.md#rim)");
    expect(await readFile(join(root, ".claude/skills/tune-gears/references/torque.md"), "utf8")).toContain("5 Nm.");
  });

  test("a link to a resource the destination does not declare at the same place is refused as a link, with the reason", async () => {
    const elsewhere = await planSourceRefactor({
      ...FOLD,
      rootPath: await workshop({ ...LINKED, [GEARS]: gears(RESOURCE.replace("to: references/torque.md", "to: specs/torque.md")) }),
    });
    expect(of(elsewhere, "link")).toEqual([
      `${WHEEL} links to "references/torque.md#rim", a resource skill:true-wheel declares at references/torque.md; skill:tune-gears does not declare the same file at the same place, so the link would name nothing after the fold. Declare the resource on the destination, or remove the link first`,
      `${SPOKE} links to "torque.md", a resource skill:true-wheel declares at references/torque.md; skill:tune-gears does not declare the same file at the same place, so the link would name nothing after the fold. Declare the resource on the destination, or remove the link first`,
    ]);
    expect(elsewhere.linkRewrites.map(({ from }) => from)).toEqual(["references/spoke-tension.md"]);
    expect(of(elsewhere, "resources")).toHaveLength(1);
  });

  test("a resource no moved document links to still folds without a rewrite", async () => {
    const plan = await planSourceRefactor({
      ...FOLD,
      rootPath: await workshop({ ...TORQUE, [GEARS]: gears(RESOURCE), [WHEEL]: wheel("# True a wheel\n\nThe path references/torque.md is prose.") }),
    });
    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([]);
  });
});

describe("source refactor mentions of what the host keeps", () => {
  test("an extract lists a mention of a file the host gets from its resources, and of the host's own entry", async () => {
    const plan = await planSourceRefactor({
      ...cable,
      rootPath: await workshop({
        ...TORQUE,
        [GEARS]: gears(RESOURCE),
        [PLAYBOOK]: "# Cable pull\n\nCheck references/torque.md, then go back to ../SKILL.md. A skill has a SKILL.md of its own.\n",
      }),
    });
    expect(plan.refusals).toEqual([]);
    expect(plan.tasks.filter((task) => task.includes(" mentions "))).toEqual([
      `${PLAYBOOK} mentions references/torque.md, which skill:tune-gears gets from its resources; the extracted skill declares none, so declare the resource on it or update the mention by hand`,
      `${PLAYBOOK} mentions ../SKILL.md, which is the entry of skill:tune-gears and stays; the extracted skill cannot reach it, so update the mention by hand`,
    ]);
  });

  test("a playbook that names neither gets no such task", async () => {
    const plan = await planSourceRefactor({
      ...cable,
      rootPath: await workshop({ ...TORQUE, [GEARS]: gears(RESOURCE), [PLAYBOOK]: "# Cable pull\n\nEvery skill has a SKILL.md. Torque matters.\n" }),
    });
    expect(plan.tasks.filter((task) => task.includes(" mentions "))).toEqual([]);
  });
});
