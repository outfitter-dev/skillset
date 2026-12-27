import { describe, expect, test } from "bun:test";

import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, tree, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const SPOKE = `${SKILLS}/true-wheel/references/spoke-tension.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const PARTIAL = ".skillset/shared/partials/stand.md";
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const fold = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });
const extract = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...cable, rootPath: await workshop(files) });
const of = (plan: SourceRefactorPlan, code: string) => plan.refusals.filter((refusal) => refusal.code === code).map(({ message }) => message);
const uncompared = (plan: SourceRefactorPlan) => plan.tasks.filter((task) => task.includes("not compared"));

describe("source refactor commands a partial brings into an entry", () => {
  const INCLUDES = "# Cable pull\n\n{{> stand}}\n\nThen pull.\n";

  test("an extract is refused when a partial of the playbook holds a command, an argument or a Claude variable", async () => {
    const plan = await extract({ [PARTIAL]: "Run !`git status` with $ARGUMENTS in ${CLAUDE_SKILL_DIR}.\n", [PLAYBOOK]: INCLUDES });
    expect(plan.state).toBe("refused");
    expect(of(plan, "skill-syntax")).toEqual([
      `.agents/skills/tune-gears/references/cable-pull.md (agent-skills, codex), .claude/skills/tune-gears/references/cable-pull.md (claude), rendered from ${PLAYBOOK}, have !\`git status\` on line 3, $ARGUMENTS on line 3, \${CLAUDE_SKILL_DIR} on line 3, which the authored text does not show: a partial or a variable brings it in. In a reference file these are plain text, and Claude would fill them in or run them once the file is a SKILL.md. Reword the included text so it needs no placeholder and no command first`,
    ]);
    await expect(applySourceRefactor({ ...cable, reviewed: plan.digest, rootPath: await workshop({ [PARTIAL]: "Run !`git status`.\n", [PLAYBOOK]: INCLUDES }) })).rejects.toThrow("plan is");
  });

  test("a fenced command and a later positional argument in a partial are found in the rendered text as well", async () => {
    const fenced = await extract({ [PARTIAL]: "```!\ngit status\n```\n", [PLAYBOOK]: INCLUDES });
    expect(of(fenced, "skill-syntax")[0]).toContain("have ```! on line 3, which the authored text does not show");
    const priced = await extract({ [PARTIAL]: "Pass $2 on.\n", [PLAYBOOK]: INCLUDES });
    expect(priced.refusals).toEqual([]);
    expect(priced.tasks.filter((task) => task.includes("$2"))).toEqual([
      `.agents/skills/tune-gears/references/cable-pull.md (agent-skills, codex), rendered from ${PLAYBOOK}, has $2 on line 3, which the authored text does not show; check that the step reads the same once the file is a SKILL.md`,
      `.claude/skills/tune-gears/references/cable-pull.md (claude), rendered from ${PLAYBOOK}, has $2 on line 3, which the authored text does not show; check that the step reads the same once the file is a SKILL.md`,
    ]);
  });

  test("what the authored text shows is reported once, from the source, and a harmless partial is extracted and written", async () => {
    const shown = await extract({ [PARTIAL]: "Keep the bike in the stand.\n", [PLAYBOOK]: "# Cable pull\n\nUse $ARGUMENTS.\n\n{{> stand}}\n" });
    expect(of(shown, "skill-syntax")).toHaveLength(1);
    expect(of(shown, "skill-syntax")[0]).toStartWith(`${PLAYBOOK} has $ARGUMENTS on line 3;`);

    const root = await workshop({ [PARTIAL]: "Keep the bike in the stand.\n", [PLAYBOOK]: INCLUDES });
    const plan = await planSourceRefactor({ ...cable, rootPath: root });
    expect(plan.refusals).toEqual([]);
    expect(uncompared(plan)).toEqual([]);
    expect(plan.renderedComparisons).toEqual([
      { after: ".agents/skills/cable-pull/SKILL.md", before: ".agents/skills/tune-gears/references/cable-pull.md", from: PLAYBOOK, targets: "agent-skills, codex" },
      { after: ".claude/skills/cable-pull/SKILL.md", before: ".claude/skills/tune-gears/references/cable-pull.md", from: PLAYBOOK, targets: "claude" },
    ]);
    await applySourceRefactor({ ...cable, reviewed: plan.digest, rootPath: root });
  });
});

describe("source refactor rendered text before and after", () => {
  const LOCATED = "Keep the bike in the stand by {{parent.dir}}.\n";
  const included = (text: string) => ({ [PARTIAL]: text, [SPOKE]: "# Spoke tension\n\n{{> stand}}\n\nQuarter turns.\n" });

  test("a fold is refused when a partial of a companion renders where the file is, with the file, the target and the line", async () => {
    const plan = await fold(included(LOCATED));
    expect(plan.refusals.map(({ code }) => code)).toEqual(["rendered-text", "rendered-text"]);
    expect(of(plan, "rendered-text")[1]).toBe(
      `${SPOKE} would not render for claude as it does today: comparing .claude/skills/true-wheel/references/spoke-tension.md with .claude/skills/tune-gears/references/true-wheel/references/spoke-tension.md, line 3 of the body reads "Keep the bike in the stand by .skillset/skills/true-wheel/references." before and "Keep the bike in the stand by .skillset/skills/tune-gears/references/true-whe..." after. The plan shows no change that accounts for it, so a write would change text an agent reads without saying so. Write the text out where it is authored, in the file or in a partial it includes, first`
    );
    expect(of(plan, "rendered-text")[0]).toContain("for agent-skills, codex as it does today: comparing .agents/skills/true-wheel/references/spoke-tension.md");
  });

  test("an extract is refused when a partial of the playbook renders the path of the file", async () => {
    const plan = await extract({ [PARTIAL]: "Source: {{skillset.source_path}}.\n", [PLAYBOOK]: "# Cable pull\n\n{{> stand}}\n" });
    expect(plan.refusals.map(({ code }) => code)).toEqual(["rendered-text", "rendered-text"]);
    expect(of(plan, "rendered-text")[1]).toContain(
      `comparing .claude/skills/tune-gears/references/cable-pull.md with .claude/skills/cable-pull/SKILL.md, line 3 of the body reads "Source: ${PLAYBOOK}." before and "Source: ${SKILLS}/cable-pull/SKILL.md." after`
    );
  });

  test("an ordinary fold with links, a script, a harmless partial and blank lines around the body compares every file and folds back", async () => {
    const root = await workshop({
      ...included("Keep the bike in the stand.\n"),
      [WHEEL]: skill("true-wheel", WHEEL_DESCRIPTION, "# True a wheel\n\nRead [tension](references/spoke-tension.md), run [check](./scripts/check.sh).\n\n[ref]: references/spoke-tension.md\n\n"),
      [`${SKILLS}/true-wheel/scripts/check.sh`]: "#!/bin/sh\necho true\n",
    });
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.refusals).toEqual([]);
    expect(uncompared(plan)).toEqual([]);
    expect(plan.renderedComparisons.map(({ from, targets }) => `${targets}: ${from}`)).toEqual(
      [WHEEL, SPOKE, `${SKILLS}/true-wheel/scripts/check.sh`].flatMap((from) => [`agent-skills, codex: ${from}`, `claude: ${from}`])
    );
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const back = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    expect(back.refusals).toEqual([]);
    expect(back.renderedComparisons).toHaveLength(6);
    await applySourceRefactor({ ...EXTRACT, reviewed: back.digest, rootPath: root });
    const source = (files: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(".skillset/")));
    expect(source(await tree(root))).toEqual(source(before));
  });

  test.each(["references/table.md", "<references/table.md>"])("an extract is refused when a partial's link to %s would open another file from where the playbook lands", async (destination) => {
    const plan = await extract({
      [PARTIAL]: `Read the [table](${destination}).\n`,
      [PLAYBOOK]: "# Cable pull\n\n{{> stand}}\n",
      [`${SKILLS}/tune-gears/references/references/table.md`]: "Gear table.\n",
      [`${SKILLS}/tune-gears/references/cable-pull/references/table.md`]: "Cable table.\n",
    });
    expect(plan.refusals.map(({ code }) => code)).toEqual(["rendered-text", "rendered-text"]);
    expect(of(plan, "rendered-text")[1]).toContain('the path "references/table.md" reads the same but names another file from where the document lands');
  });

  test("a playbook is counted as it is rendered, with the text its partials bring in", async () => {
    const steps = "Pull the cable through and hold it.\n".repeat(20);
    const plan = await extract({ [PARTIAL]: steps, [PLAYBOOK]: "# Cable pull\n\n{{> stand}}\n" });
    expect(plan.refusals).toEqual([]);
    for (const { routeCharacters: { after, before } } of plan.context) {
      expect(after).toBeGreaterThan(steps.trimEnd().length);
      expect(before).toBeGreaterThan(after ?? Number.POSITIVE_INFINITY);
    }
  });

  test("an unchanged link between files that move together, a link to their directory and text that only looks like a link are the same", async () => {
    const plan = await fold({
      [PARTIAL]: String.raw`Read [the wheel](../notes/dish.md), [all notes](../notes/), [out](https://example.test/a.md) and \[x](../SKILL.md).` + "\n",
      [SPOKE]: "# Spoke tension\n\n{{> stand}}\n",
      [`${SKILLS}/true-wheel/notes/dish.md`]: "Dish.\n",
    });
    expect(plan.refusals).toEqual([]);
  });

  test("a target that renders one side only is a task, and nothing is reported as compared for it", async () => {
    const plan = await fold({ [GEARS]: skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY, "codex: false\n") });
    expect(plan.refusals).toEqual([]);
    expect(plan.renderedComparisons.map(({ targets }) => targets)).toEqual(["agent-skills", "claude", "agent-skills", "claude"]);
    expect(uncompared(plan)).toEqual([
      `${WHEEL} is rendered for codex only before the change, as .agents/skills/true-wheel/SKILL.md, so its rendered text there was not compared with anything`,
      `${SPOKE} is rendered for codex only before the change, as .agents/skills/true-wheel/references/spoke-tension.md, so its rendered text there was not compared with anything`,
    ]);
  });

  test("a change that does not render compares nothing and says so", async () => {
    const plan = await fold({ [WHEEL]: skill("true-wheel", WHEEL_DESCRIPTION, `${WHEEL_BODY}\n\nGrade: {{this.grade}}.`, "grade: fine\n") });
    expect(plan.refusals.map(({ code }) => code)).toEqual(["isolated-compile"]);
    expect(plan.renderedComparisons).toEqual([]);
    expect(uncompared(plan)).toEqual(["the rendered text of the 2 moved file(s) was not compared before and after, because the changed source did not render"]);
  });
});
