import { describe, expect, test } from "bun:test";

import { planSourceRefactor } from "../source-refactor";
import { deniedToolRefusals, explicitOnlyRefusals, permissionChanges, permissionTasks } from "../source-refactor-access";
import type { SkillView } from "../source-refactor-observe";
import type { SourceRefactorPlan } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const wheel = (frontmatter: string) => skill("true-wheel", WHEEL_DESCRIPTION, WHEEL_BODY, frontmatter);
const gears = (frontmatter: string) => skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY, frontmatter);
const fold = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });
const codes = (plan: SourceRefactorPlan) => plan.refusals.map(({ code }) => code);
const on = (plan: SourceRefactorPlan, target: string) => plan.permissions.find((permission) => permission.target === target);

const DENY = "tools:\n  claude:\n    deny:\n      - Bash(rm *)\n";
const GRANT = "allowed_tools:\n  claude: [Read]\n  codex: false\n";
const NAMES = { host: "skill:tune-gears", operation: "fold", skill: "skill:true-wheel" } as const;
const view = (target: SkillView["target"], explicitOnly: boolean, grants: readonly string[] = [], denials: readonly string[] = []): SkillView => ({
  bodyCharacters: 1, denials, explicitOnly, grants, menuCharacters: 1, target,
});

describe("source refactor tool access", () => {
  test("a denial the folded skill ran under and the destination lacks is refused, even when the destination grants tools", async () => {
    const plan = await fold({ [WHEEL]: wheel(DENY), [GEARS]: gears(GRANT) });
    expect(codes(plan)).toEqual(["denied-tools"]);
    expect(plan.refusals[0]?.message).toBe(
      "on claude, skill:true-wheel denies Bash(rm *) and skill:tune-gears does not; the fold would let the moved steps use tools a person denied, so add the same denial to skill:tune-gears first"
    );
    expect(on(plan, "claude")).toMatchObject({ gainedGrants: ["Read"], lostDenials: ["Bash(rm *)"], missingGrants: [] });
  });

  test("the same denial on the destination clears the refusal, and a grant the destination adds is a named task", async () => {
    const plan = await fold({ [WHEEL]: wheel(DENY), [GEARS]: gears(`${DENY}${GRANT}`) });
    expect(codes(plan)).toEqual([]);
    expect(on(plan, "claude")).toMatchObject({ gainedGrants: ["Read"], lostDenials: [] });
    expect(plan.tasks).toContain(
      "on claude, skill:tune-gears pre-approves tools the moved text did not have (Read); its steps run with them after the fold, so check each step that could use one"
    );
  });

  test("an extract out of a skill with a denial is refused, because the plan writes a skill with none", async () => {
    const playbook = `${SKILLS}/tune-gears/references/cable-pull.md`;
    const root = await workshop({ [GEARS]: gears(DENY), [playbook]: "# Cable pull\n\nPull.\n" });
    const plan = await planSourceRefactor({ ...EXTRACT, from: playbook, rootPath: root, to: `${SKILLS}/cable-pull` });
    expect(codes(plan)).toEqual(["denied-tools"]);
    expect(plan.refusals[0]?.message).toContain("on claude, skill:tune-gears denies Bash(rm *), and the plan writes an extracted skill with no denial");
  });

  test("a destination that grants every tool lacks none of the folded skill's grants, and its own grant is still reported as gained", () => {
    const routes = { hostBefore: [], operation: "fold", playbookCharacters: () => 0 } as const;
    const [all] = permissionChanges({ ...routes, entry: [view("claude", false, ["Read", "Bash"])], hostAfter: [view("claude", false, ["*"])] });
    expect(all).toMatchObject({ gainedGrants: ["*"], missingGrants: [], reach: "kept" });
    const [some] = permissionChanges({ ...routes, entry: [view("claude", false, ["Read", "Bash"])], hostAfter: [view("claude", false, ["Read"])] });
    expect(some).toMatchObject({ gainedGrants: [], missingGrants: ["Bash"] });
    // The folded skill held every tool, so a destination with a list lacks the wildcard and gains nothing.
    const [narrowed] = permissionChanges({ ...routes, entry: [view("claude", false, ["*"])], hostAfter: [view("claude", false, ["Read"])] });
    expect(narrowed).toMatchObject({ gainedGrants: [], missingGrants: ["*"] });
  });

  test("denial refusals name each target on its own and nothing where no denial is lost", () => {
    const routes = { hostBefore: [], operation: "fold", playbookCharacters: () => 0 } as const;
    const permissions = permissionChanges({
      ...routes,
      entry: [view("claude", false, [], ["Bash(rm *)", "Write"]), view("codex", false)],
      hostAfter: [view("claude", false, [], ["Write"]), view("codex", false)],
    });
    expect(deniedToolRefusals(NAMES, permissions).map(({ message }) => message.slice(0, 45))).toEqual(["on claude, skill:true-wheel denies Bash(rm *)"]);
  });
});

describe("source refactor reach across targets", () => {
  test("the limit is matched target by target: a destination limited somewhere else does not cover the folded skill", () => {
    const refusals = explicitOnlyRefusals(NAMES, [view("claude", true), view("codex", false)], [view("claude", false), view("codex", true)]);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.message).toContain("only a person can invoke skill:true-wheel on claude, and skill:tune-gears is offered to a model on claude;");
    expect(explicitOnlyRefusals(NAMES, [view("claude", true), view("codex", false)], [view("claude", true), view("codex", false)])).toEqual([]);
  });

  test("a target that renders only the destination is checked too, once the folded skill waits for a person anywhere", () => {
    const entry = [view("claude", true)];
    expect(explicitOnlyRefusals(NAMES, entry, [view("claude", true), view("codex", false)])[0]?.message).toContain(
      "skill:tune-gears is offered to a model on codex, where skill:true-wheel is not rendered today"
    );
    expect(explicitOnlyRefusals(NAMES, entry, [view("claude", true), view("codex", true)])).toEqual([]);
    // A skill a model is offered everywhere it renders holds nothing back, so a wider destination is a task, not a refusal.
    expect(explicitOnlyRefusals(NAMES, [view("claude", false)], [view("claude", false), view("codex", false)])).toEqual([]);
  });

  test("a fold of a person-only skill is refused when the destination is offered on a target the skill is switched off for", async () => {
    const held = "codex: false\nimplicit_invocation: false\n";
    const plan = await fold({ [WHEEL]: wheel(held), [GEARS]: gears("implicit_invocation:\n  claude: false\n  codex: true\n") });
    expect(codes(plan)).toEqual(["explicit-only"]);
    expect(plan.refusals[0]?.message).toContain("offered to a model on codex, where skill:true-wheel is not rendered today");
    expect(on(plan, "codex")).toMatchObject({ explicitOnly: { after: false, before: null }, reach: "gained" });
    expect(plan.tasks).toContain(
      "on codex, skill:true-wheel is not rendered today and skill:tune-gears is, so the fold makes the moved text reachable there for the first time; check that it should be"
    );

    const covered = await fold({ [WHEEL]: wheel(held), [GEARS]: gears("implicit_invocation: false\n") });
    expect(codes(covered)).toEqual([]);
    expect(on(covered, "codex")).toMatchObject({ explicitOnly: { after: true, before: null }, reach: "gained" });
  });

  test("a destination that a target does not render leaves the moved text unreachable there, which is reported and never counted", async () => {
    const plan = await fold({ [GEARS]: gears("codex: false\n") });
    expect(codes(plan)).toEqual([]);
    expect(on(plan, "codex")).toEqual({ explicitOnly: { after: null, before: false }, gainedGrants: [], lostDenials: [], missingGrants: [], reach: "lost", target: "codex" });
    expect(plan.context.find(({ target }) => target === "codex")?.routeCharacters).toEqual({ after: null, before: 73 });
    expect(plan.tasks).toContain(
      "on codex, skill:tune-gears is not rendered, so the moved text is unreachable there after the fold; enable skill:tune-gears on codex first, or accept that codex loses the text"
    );
    expect(permissionTasks(NAMES, plan.permissions.filter(({ target }) => target === "claude"))).toEqual([]);
  });
});
