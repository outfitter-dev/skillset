import { describe, expect, test } from "bun:test";

import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan, SourceRefactorRequest } from "../source-refactor";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, tree, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const wheel = (frontmatter: string, body = WHEEL_BODY) => skill("true-wheel", WHEEL_DESCRIPTION, body, frontmatter);
const gears = (frontmatter: string) => skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY, frontmatter);
const codes = (plan: SourceRefactorPlan) => plan.refusals.map(({ code }) => code);
const TORQUE = { ".skillset/shared/references/torque.txt": "5 Nm\n" };
const RESOURCE = "resources:\n  - from: shared:references/torque.txt\n    to: torque.txt\n";

/** A refused plan still describes itself, and no reviewed digest can write it. */
async function refused(files: Readonly<Record<string, string>>, request: Omit<SourceRefactorRequest, "rootPath"> = FOLD): Promise<SourceRefactorPlan> {
  const root = await workshop(files);
  const before = await tree(root);
  const plan = await planSourceRefactor({ ...request, rootPath: root });
  expect(plan.state).toBe("refused");
  expect(plan.mapping.length).toBeGreaterThan(0);
  await expect(applySourceRefactor({ ...request, reviewed: plan.digest, rootPath: root })).rejects.toThrow("plan is refused and nothing was written");
  expect(await tree(root)).toEqual(before);
  return plan;
}

const ready = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });

describe("source refactor holds a reference cannot carry", () => {
  test("hooks on the folded skill are refused; hooks on the destination are not", async () => {
    const hook = {
      ".skillset/hooks/bench-light.json": JSON.stringify({ events: ["SessionStart"], run: { command: "echo ok" } }),
      "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude]\n",
    };
    const attached = "hooks:\n  SessionStart:\n    - hook: bench-light\n";
    const plan = await refused({ ...hook, [WHEEL]: wheel(attached) });
    expect(plan.refusals[0]).toEqual({ code: "hooks", message: "skill:true-wheel carries hooks; a reference cannot, so move or remove them first" });
    // The move machinery's own hook binding guard refuses the same change in the disposable compile.
    expect(codes(plan)).toEqual(["hooks", "isolated-compile"]);
    expect(plan.refusals[1]?.message).toContain("hook binding correspondence changed");
    expect(codes(await ready({ ...hook, [GEARS]: gears(attached) }))).toEqual([]);
  });

  test("evaluation cases the folded skill owns are refused and counted", async () => {
    const evals = JSON.stringify({ evals: [{ expected_output: "A true wheel.", id: 1, prompt: "My wheel wobbles." }], skill_name: "true-wheel" });
    const plan = await refused({ [`${SKILLS}/true-wheel/evals/evals.json`]: evals });
    expect(codes(plan)).toEqual(["evaluations"]);
    expect(plan.refusals[0]?.message).toContain("skill:true-wheel owns 1 evaluation case(s) in evals/evals.json");
    expect(plan.evaluations).toContainEqual(expect.objectContaining({ count: 1, kind: "eval-case", skill: "skill:true-wheel" }));
  });

  test("activation probes that expect the folded skill are listed with a task; probes for other skills are not", async () => {
    const probes = "activation:\n  - name: wobble\n    prompt: My wheel wobbles.\n    expect:\n      skill: true-wheel\n  - name: flat\n    prompt: I have a flat.\n    expect:\n      skill: patch-tube\nchecks:\n  projection: true\n";
    const plan = await ready({ ".skillset/tests/triggers.yaml": probes });
    expect(plan.evaluations.filter(({ kind }) => kind === "activation-probe")).toEqual([
      expect.objectContaining({ count: 1, skill: "skill:true-wheel" }),
    ]);
    expect(plan.tasks).toContain("repoint or retire 1 activation probe(s) that expect skill:true-wheel");
    expect(plan.tasks.some((task) => task.includes("patch-tube") && task.includes("probe"))).toBe(false);
  });

  test("an agent that lists the folded skill is refused; one that lists another skill is not", async () => {
    const agent = (name: string) => `---\nname: mechanic\ndescription: Fix bikes.\nskills: [${name}]\n---\n\nFix.\n`;
    const plan = await refused({ ".skillset/subagents/mechanic.md": agent("true-wheel") });
    expect(plan.refusals[0]).toEqual({
      code: "agent-reference",
      message: ".skillset/subagents/mechanic.md lists skill:true-wheel as a skill; a reference cannot be listed, so remove or repoint the entry first",
    });
    // The disposable compile finds the same break on its own, without the planner's help.
    expect(codes(plan)).toEqual(["agent-reference", "isolated-compile"]);
    expect(plan.isolation).toBeUndefined();
    // The changed source did not render, so nothing is reported about it: no count, no grant and no task that rests on one.
    expect([plan.observed, plan.context, plan.permissions]).toEqual([false, [], []]);
    expect(plan.tasks.filter((task) => task.startsWith("on "))).toEqual([]);
    expect(codes(await ready({ ".skillset/subagents/mechanic.md": agent("patch-tube") }))).toEqual([]);
  });

  test("workspace config that names the folded skill's selector is refused; a selector of another skill is not", async () => {
    const config = (selector: string) =>
      `skillset:\n  name: workshop\ncompile:\n  targets: [claude, codex]\ndistributions:\n  docs:\n    from:\n      selector: ${selector}\n      target: claude\n    to:\n      kind: local\n      path: dist/out.md\n`;
    const plan = await refused({ "skillset.yaml": config("skill:true-wheel") });
    expect(plan.refusals).toEqual([{ code: "config-reference", message: "skillset.yaml names skill:true-wheel; remove the entry first, because a reference has no selector" }]);
    expect(codes(await ready({ "skillset.yaml": config("skill:patch-tube") }))).toEqual([]);
  });

  test("a pending change entry for the folded skill is refused; one for another skill is not", async () => {
    const entry = (scope: string) => ({ ".skillset/changes/aaaaaaaaaaaa.md": `Bench change.\n\nScope: ${scope}\n` });
    const plan = await refused(entry("skill:true-wheel"));
    expect(codes(plan)).toEqual(["pending-change"]);
    expect(plan.refusals[0]?.message).toContain(".skillset/changes/aaaaaaaaaaaa.md");
    expect(codes(await ready(entry("skill:patch-tube")))).toEqual([]);
  });

  test("a live reference token in the folded body is refused; the same text in a code fence is not", async () => {
    const plan = await refused({ ...TORQUE, [WHEEL]: wheel(RESOURCE, "Tighten to @{{shared:references/torque.txt}}."), [GEARS]: gears(RESOURCE) });
    expect(codes(plan)).toEqual(["live-reference"]);
    expect(plan.refusals[0]?.message).toContain("has 1 live reference token(s)");
    expect(codes(await ready({ [WHEEL]: wheel("", "Write it like this:\n\n```\n@{{shared:references/torque.txt}}\n```") }))).toEqual([]);
  });
});

describe("source refactor shared files", () => {
  test("a resource the folded skill declares and the destination lacks is refused", async () => {
    const plan = await refused({ ...TORQUE, [WHEEL]: wheel(RESOURCE) });
    expect(plan.refusals).toEqual([{
      code: "resources",
      message: "skill:true-wheel declares resources that skill:tune-gears does not declare from the same file to the same place: shared:references/torque.txt (.skillset/shared/references/torque.txt) to torque.txt; declare each on the destination first",
    }]);
  });

  test("a destination that declares the same name from another file, or the same file to another place, does not cover the resource", async () => {
    const other = { ...TORQUE, ".skillset/shared/references/torque-carbon.txt": "4 Nm\n" };
    const elsewhere = await refused({ ...TORQUE, [WHEEL]: wheel(RESOURCE), [GEARS]: gears(RESOURCE.replace("to: torque.txt", "to: specs/torque.txt")) });
    expect(codes(elsewhere)).toEqual(["resources"]);
    expect(elsewhere.refusals[0]?.message).toContain("shared:references/torque.txt (.skillset/shared/references/torque.txt) to torque.txt");
    const swapped = await refused({ ...other, [WHEEL]: wheel(RESOURCE), [GEARS]: gears(RESOURCE.replace("torque.txt\n    to", "torque-carbon.txt\n    to")) });
    expect(codes(swapped)).toEqual(["resources"]);
  });

  test("two skills that name the same shared file fold without a refusal, and the destination keeps its copy", async () => {
    const plan = await ready({ ...TORQUE, [WHEEL]: wheel(RESOURCE), [GEARS]: gears(RESOURCE) });
    expect(codes(plan)).toEqual([]);
    expect(plan.collateral.removed).toContain(".claude/skills/true-wheel/torque.txt");
    expect([...plan.collateral.added, ...plan.collateral.changed, ...plan.collateral.removed]).not.toContain(".claude/skills/tune-gears/torque.txt");
    expect(plan.tasks).toContain("frontmatter of skill:true-wheel has no place in a reference file and is dropped: resources");
  });
});

describe("source refactor permissions", () => {
  const HELD = "implicit_invocation: false\n";

  test("a fold of a skill only a person can invoke into one a model is offered is refused", async () => {
    const plan = await refused({ [WHEEL]: wheel(HELD) });
    expect(codes(plan)).toEqual(["explicit-only"]);
    expect(plan.refusals[0]?.message).toContain("only a person can invoke skill:true-wheel on claude, codex");
    expect(plan.directEntryLosses.map(({ loss }) => loss)).toEqual(["direct-invocation", "direct-invocation"]);
  });

  test("the same fold into a destination with the same limit is allowed, and the limit is reported as kept", async () => {
    const plan = await ready({ [WHEEL]: wheel(HELD), [GEARS]: gears(HELD) });
    expect(codes(plan)).toEqual([]);
    expect(plan.permissions.map(({ explicitOnly }) => explicitOnly)).toEqual([{ after: true, before: true }, { after: true, before: true }]);
    expect(plan.context.map(({ menuCharacters }) => menuCharacters)).toEqual([{ after: 0, before: 0 }, { after: 0, before: 0 }]);
  });

  test("an extract out of a skill only a person can invoke is refused", async () => {
    const plan = await refused({ [GEARS]: gears(HELD), [`${SKILLS}/tune-gears/references/cable-pull.md`]: "# Cable pull\n\nPull.\n" }, {
      ...EXTRACT,
      from: `${SKILLS}/tune-gears/references/cable-pull.md`,
      to: `${SKILLS}/cable-pull`,
    });
    expect(codes(plan)).toEqual(["explicit-only"]);
    expect(plan.refusals[0]?.message).toContain("an extracted skill is offered to a model");
  });

  test("tool grants the destination lacks are a task and are never added; grants it has are not listed", async () => {
    const grant = (tools: string) => `allowed_tools:\n  claude: [${tools}]\n  codex: false\n`;
    const lacking = await ready({ [WHEEL]: wheel(grant("Read, Bash")), [GEARS]: gears(grant("Read")) });
    expect(lacking.permissions.find(({ target }) => target === "claude")?.missingGrants).toEqual(["Bash"]);
    expect(lacking.tasks.some((task) => task.includes("lacks tool grants the folded skill had (Bash)"))).toBe(true);
    expect(lacking.operations.some((operation) => "path" in operation && operation.path === GEARS)).toBe(false);

    const covered = await ready({ [WHEEL]: wheel(grant("Read")), [GEARS]: gears(grant("Read, Bash")) });
    expect(covered.permissions.flatMap(({ missingGrants }) => missingGrants)).toEqual([]);
  });
});
