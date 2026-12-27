/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const wheel = (frontmatter: string, body = WHEEL_BODY) => skill("true-wheel", WHEEL_DESCRIPTION, body, frontmatter);
const gears = (frontmatter: string) => skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY, frontmatter);
const fold = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });
const codes = (plan: SourceRefactorPlan) => plan.refusals.map(({ code }) => code);

describe("source refactor denials a target does not render", () => {
  const OFF = "claude: false\n";
  const DENY = "tools:\n  claude:\n    deny:\n      - Bash(rm *)\n";

  test("a folded skill that is off on Claude and declares a denial there is refused when the destination is on", async () => {
    const plan = await fold({ [WHEEL]: wheel(`${OFF}${DENY}`) });
    expect(plan.permissions.find(({ target }) => target === "claude")).toMatchObject({ lostDenials: [], reach: "gained" });
    expect(plan.refusals).toEqual([{
      code: "denied-tools",
      message: "skill:true-wheel is not rendered on claude, and its source denies Bash(rm *) there; skill:tune-gears is rendered on claude without that denial, so the fold would let the moved steps use tools a person denied. Add the same denial to skill:tune-gears, or remove it from skill:true-wheel first",
    }]);
  });

  test("a portable key that lowers to a Claude denial is read the same way", async () => {
    const plan = await fold({ [WHEEL]: wheel(`${OFF}tools:\n  shell: false\n`) });
    expect(codes(plan)).toEqual(["denied-tools"]);
    expect(plan.refusals[0]?.message).toContain("its source denies Bash there");
  });

  test("the same denial on the destination, no denial, or a destination that is off there too clears the refusal", async () => {
    expect(codes(await fold({ [WHEEL]: wheel(`${OFF}${DENY}`), [GEARS]: gears(DENY) }))).toEqual([]);
    expect(codes(await fold({ [WHEEL]: wheel(OFF) }))).toEqual([]);
    expect(codes(await fold({ [WHEEL]: wheel(`${OFF}${DENY}`), [GEARS]: gears(OFF) }))).toEqual([]);
  });

  test("an extract out of a host that is off on Claude and declares a denial there is refused", async () => {
    const plan = await planSourceRefactor({ ...cable, rootPath: await workshop({ [GEARS]: gears(`${OFF}${DENY}`), [PLAYBOOK]: "# Cable pull\n" }) });
    expect(codes(plan)).toEqual(["denied-tools"]);
    expect(plan.refusals[0]?.message).toContain("skill:tune-gears is not rendered on claude, and its source denies Bash(rm *) there; skill:cable-pull is rendered on claude without that denial");
  });
});

describe("source refactor text that only looks like a link", () => {
  const body = [
    "# True a wheel",
    "Read [the chart](references/spoke-tension.md) first.",
    String.raw`Write \[the chart](references/spoke-tension.md) to show the syntax.`,
    "<!-- [the old chart](references/spoke-tension.md) -->",
    "<div>\n[in a block](references/spoke-tension.md)\n</div>",
    "![a picture](references/spoke-tension.md)",
  ].join("\n\n");

  test("only what the Markdown parser reads as a link or an image is rewritten, and the rest is left as written", async () => {
    const root = await workshop({ [WHEEL]: wheel("", body) });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.refusals).toEqual([]);
    expect(plan.linkRewrites).toEqual([
      { from: "references/spoke-tension.md", path: FOLD.to, to: "true-wheel/references/spoke-tension.md" },
      { from: "references/spoke-tension.md", path: FOLD.to, to: "true-wheel/references/spoke-tension.md" },
    ]);
    // What was not rewritten is prose that names a moved file, so it is a task.
    expect(plan.tasks).toContain(
      `${WHEEL} mentions references/spoke-tension.md, which the plan moves to ${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md; update the mention by hand`
    );
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const moved = "true-wheel/references/spoke-tension.md";
    expect(await readFile(join(root, FOLD.to), "utf8")).toBe(`${[
      "# True a wheel",
      `Read [the chart](${moved}) first.`,
      String.raw`Write \[the chart](references/spoke-tension.md) to show the syntax.`,
      "<!-- [the old chart](references/spoke-tension.md) -->",
      "<div>\n[in a block](references/spoke-tension.md)\n</div>",
      `![a picture](${moved})`,
    ].join("\n\n")}\n`);
  });
});
