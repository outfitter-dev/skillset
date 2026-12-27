/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { verifySkillsetResult } from "../build";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_DESCRIPTION, SKILLS, WHEEL_DESCRIPTION, skill, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const SPOKE = `${SKILLS}/true-wheel/references/spoke-tension.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const CHART = `${SKILLS}/tune-gears/references/cable-pull/chart.md`;
const wheel = (body: string) => skill("true-wheel", WHEEL_DESCRIPTION, body);
const gears = (body: string) => skill("tune-gears", GEARS_DESCRIPTION, body);
const fold = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const extract = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...cable, rootPath: await workshop(files) });
const links = (plan: SourceRefactorPlan) => plan.refusals.filter(({ code }) => code === "link").map(({ message }) => message);
const read = (root: string, path: string) => readFile(join(root, path), "utf8");

describe("source refactor Markdown links", () => {
  const LINKED = {
    [SPOKE]: "# Spoke tension\n\nBack to [the steps](../SKILL.md#first-turn).\n",
    [WHEEL]: wheel("# True a wheel\n\nRead [the chart](references/spoke-tension.md) first.\n\n[chart]: ./references/spoke-tension.md"),
  };

  test("a link from the body to its own companion, and back, is rewritten in the plan and on disk, and an extract rewrites it back", async () => {
    const root = await workshop(LINKED);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const companion = `${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md`;

    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([
      { from: "references/spoke-tension.md", path: FOLD.to, to: "true-wheel/references/spoke-tension.md" },
      // A destination written with `./` keeps it.
      { from: "./references/spoke-tension.md", path: FOLD.to, to: "./true-wheel/references/spoke-tension.md" },
      { from: "../SKILL.md#first-turn", path: companion, to: "../../true-wheel.md#first-turn" },
    ]);
    // A destination the plan rewrote is not also listed as a mention to fix by hand.
    expect(plan.tasks.filter((task) => task.includes("mentions"))).toEqual([]);

    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await read(root, FOLD.to)).toBe("# True a wheel\n\nRead [the chart](true-wheel/references/spoke-tension.md) first.\n\n[chart]: ./true-wheel/references/spoke-tension.md\n");
    expect(await read(root, companion)).toBe("# Spoke tension\n\nBack to [the steps](../../true-wheel.md#first-turn).\n");
    expect(await read(root, `.claude/skills/tune-gears/references/true-wheel/references/spoke-tension.md`)).toContain("(../../true-wheel.md#first-turn)");
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });

    const back = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    expect(back.refusals).toEqual([]);
    expect(back.linkRewrites.map(({ to }) => to)).toEqual(["references/spoke-tension.md", "./references/spoke-tension.md", "../SKILL.md#first-turn"]);
    await applySourceRefactor({ ...EXTRACT, reviewed: back.digest, rootPath: root });
    expect(await read(root, SPOKE)).toBe(LINKED[SPOKE]);
    // The extract gives back each destination as the fold was given it, prefix included.
    expect((await read(root, WHEEL)).endsWith(`\n${LINKED[WHEEL].split("---\n\n")[1]}`)).toBe(true);
    await expect(verifySkillsetResult(root)).resolves.toMatchObject({ ok: true });
  });

  test("the same destination in a code fence or in plain prose is left as written and listed as a mention", async () => {
    const plan = await fold({ [WHEEL]: wheel("Write it like this:\n\n```\n[the chart](references/spoke-tension.md)\n```\n\nThe path is references/spoke-tension.md.") });
    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([]);
    expect(plan.tasks).toContain(
      `${WHEEL} mentions references/spoke-tension.md, which the plan moves to ${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md; update the mention by hand`
    );
  });

  test("a link to a directory of moved files is refused by name, and a link out of the skill is not touched", async () => {
    const directory = await fold({ [WHEEL]: wheel("See [all references](references/) and [the web](https://example.test/references/spoke-tension.md).") });
    expect(links(directory)).toEqual([
      `${WHEEL} links to the directory "references/", and the plan moves its files one by one; link to a file in it or remove the link first`,
    ]);
    expect(directory.linkRewrites).toEqual([]);
  });

  test("an extract refuses a link from the playbook to a file that stays, and a link from the host to a file that leaves", async () => {
    const files = { [CHART]: "# Chart\n", [PLAYBOOK]: "# Cable pull\n\nSee [the chart](cable-pull/chart.md).\n" };
    const ready = await extract(files);
    expect(ready.refusals).toEqual([]);
    expect(ready.linkRewrites).toEqual([{ from: "cable-pull/chart.md", path: `${SKILLS}/cable-pull/SKILL.md`, to: "chart.md" }]);

    const staying = await extract({ ...files, [PLAYBOOK]: "# Cable pull\n\nSee [limits](limit-screws.md).\n", [`${SKILLS}/tune-gears/references/limit-screws.md`]: "# Limits\n" });
    expect(links(staying)).toEqual([
      `${PLAYBOOK} links to "limit-screws.md", which stays in skill:tune-gears; a skill cannot link into another skill, so remove the link or copy the file first`,
    ]);

    const leaving = await extract({ ...files, [GEARS]: gears("# Tune gears\n\nThen [pull the cable](references/cable-pull.md).") });
    expect(links(leaving)).toEqual([
      `${GEARS} links to "references/cable-pull.md", which the plan moves to ${SKILLS}/cable-pull/SKILL.md; a skill cannot link into another skill, so remove the link first`,
    ]);
  });
});

describe("source refactor plain mentions", () => {
  test("a fold lists mentions in companions and of directories, each with the document that holds it", async () => {
    const plan = await fold({ [SPOKE]: "# Spoke tension\n\nRun `cd references` and open references/spoke-tension.md. Keep preferences/ as they are.\n" });
    const landing = `${SKILLS}/tune-gears/references/true-wheel/references`;
    expect(plan.tasks.filter((task) => task.startsWith(SPOKE))).toEqual([
      `${SPOKE} mentions references/spoke-tension.md, which the plan moves to ${landing}/spoke-tension.md; update the mention by hand`,
      `${SPOKE} mentions the directory references/, which the plan moves to ${landing}/; update the mention by hand`,
    ]);
  });

  test("an extract lists what the playbook says of files that stay and what the host says of files that leave", async () => {
    const plan = await extract({
      [CHART]: "# Chart\n",
      [GEARS]: gears("# Tune gears\n\nFor slack, read references/cable-pull.md and the tables in references/cable-pull/."),
      [PLAYBOOK]: "# Cable pull\n\nSet references/limit-screws.md first, then read references/cable-pull/chart.md.\n",
      [`${SKILLS}/tune-gears/references/limit-screws.md`]: "# Limits\n",
    });
    expect(plan.refusals).toEqual([]);
    expect(plan.tasks.filter((task) => task.includes(" mentions "))).toEqual([
      `${PLAYBOOK} mentions references/cable-pull/chart.md, which the plan moves to ${SKILLS}/cable-pull/chart.md; update the mention by hand`,
      `${PLAYBOOK} mentions references/limit-screws.md, which stays in skill:tune-gears; the extracted skill does not carry it, so update the mention or copy the file by hand`,
      `${GEARS} mentions references/cable-pull.md, which the plan moves to ${SKILLS}/cable-pull/SKILL.md; update the mention by hand`,
      `${GEARS} mentions the directory references/cable-pull/, which the plan moves to ${SKILLS}/cable-pull/; update the mention by hand`,
    ]);
  });

  test("a link between two files that move together keeps its destination and is not listed as a plain mention to edit", async () => {
    const plan = await fold({
      [SPOKE]: "# Spoke tension\n\nRun [the check](../scripts/check.sh). The file scripts/gauge.sh is named in prose.\n",
      [`${SKILLS}/true-wheel/scripts/check.sh`]: "#!/bin/sh\necho true\n",
      [`${SKILLS}/true-wheel/scripts/gauge.sh`]: "#!/bin/sh\necho 0.3\n",
    });
    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([]);
    expect(plan.tasks.filter((task) => task.startsWith(`${SPOKE} mentions `))).toEqual([
      `${SPOKE} mentions scripts/gauge.sh, which the plan moves to ${SKILLS}/tune-gears/references/true-wheel/scripts/gauge.sh; update the mention by hand`,
    ]);
  });
});
