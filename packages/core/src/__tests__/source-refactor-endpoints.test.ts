/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { applySourceRefactor, planSourceRefactor, SourceRefactorPlanError } from "../source-refactor";
import { EXTRACT, FOLD, SKILLS, WHEEL_BODY, skill, tree, workshop } from "./source-refactor-fixture";

type Request = { readonly description?: string; readonly from: string; readonly operation: "extract" | "fold"; readonly to: string };

/** Each request is refused with a refactor error, and the workspace is byte for byte what it was. */
async function refusedEach(root: string, cases: readonly (readonly [Request, string])[]): Promise<void> {
  const before = await tree(root);
  for (const [request, message] of cases) {
    const failure = await planSourceRefactor({ ...request, rootPath: root }).catch((error: unknown) => error);
    expect([request.from, request.to, failure instanceof SourceRefactorPlanError]).toEqual([request.from, request.to, true]);
    expect(String(failure)).toContain(message);
  }
  expect(await tree(root)).toEqual(before);
}

const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cablePull = { [PLAYBOOK]: "# Cable pull\n\nPull the slack out first.\n" };

describe("source refactor endpoints", () => {
  test("a fold refuses sources and destinations that are not a live skill and a playbook path inside another", async () => {
    const root = await workshop({ [`${SKILLS}/_drafts/bleed-brakes/SKILL.md`]: skill("bleed-brakes", "Bleed a brake.", "Bleed.") });
    await refusedEach(root, [
      [{ ...FOLD, from: `${SKILLS}/true-wheel/SKILL.md` }, "fold needs the directory of a live skill"],
      [{ ...FOLD, from: `${SKILLS}/_drafts/bleed-brakes`, to: `${SKILLS}/tune-gears/references/bleed-brakes.md` }, "must be promoted or discarded before it can be folded"],
      [{ ...FOLD, to: `${SKILLS}/tune-gears/true-wheel.md` }, "fold needs a destination of the form <skill>/references/<name>.md"],
      [{ ...FOLD, to: `${SKILLS}/tune-gears/references/deep/true-wheel.md` }, "fold needs a destination of the form"],
      [{ ...FOLD, to: `${SKILLS}/tune-gears/references/true-wheel.txt` }, "fold needs a destination of the form"],
      [{ ...FOLD, to: `${SKILLS}/true-wheel/references/true-wheel.md` }, "a skill cannot be folded into itself"],
      [{ ...FOLD, to: `${SKILLS}/tune-gears/references/True Wheel.md` }, "playbook name"],
      [{ ...FOLD, description: "True a wheel." }, "fold takes no description"],
    ]);
  });

  test("paths that leave the workspace or the source tree are refused", async () => {
    const root = await workshop();
    await mkdir(join(root, "notes"), { recursive: true });
    await refusedEach(root, [
      [{ ...FOLD, from: "../true-wheel" }, "must stay inside the workspace"],
      [{ ...FOLD, to: "../true-wheel.md" }, "must stay inside the workspace"],
      [{ ...FOLD, to: `${SKILLS}/tune-gears/references/../../../../true-wheel.md` }, "to must stay inside .skillset"],
      [{ ...FOLD, to: "notes/true-wheel.md" }, "to must stay inside .skillset"],
      [{ ...FOLD, from: ".claude/skills/true-wheel" }, "from must stay inside .skillset"],
    ]);
  });

  test("a name already taken in the destination is refused, for the playbook and for its companion directory", async () => {
    const taken = await workshop({ [FOLD.to]: "# Already here\n" });
    await refusedEach(taken, [[FOLD, `destination already exists: ${FOLD.to}`]]);
    const companions = await workshop({ [`${SKILLS}/tune-gears/references/true-wheel/notes.md`]: "Notes.\n" });
    await refusedEach(companions, [[FOLD, `destination already exists: ${SKILLS}/tune-gears/references/true-wheel`]]);
    // An empty directory is taken as well: a later extract of the playbook would take whatever is put there.
    const empty = await workshop();
    await mkdir(join(empty, `${SKILLS}/tune-gears/references/true-wheel`), { recursive: true });
    await refusedEach(empty, [[FOLD, `destination already exists: ${SKILLS}/tune-gears/references/true-wheel; an extract of ${FOLD.to} would take its files`]]);
  });

  test("a draft that shares the name is refused for a fold of the shipped skill and for an extract to that name", async () => {
    const root = await workshop({
      [PLAYBOOK]: cablePull[PLAYBOOK] ?? "",
      [`${SKILLS}/_drafts/cable-pull/SKILL.md`]: skill("cable-pull", "Take up slack.", "Pull."),
      [`${SKILLS}/_drafts/true-wheel/SKILL.md`]: skill("true-wheel", "True a wheel, next version.", "True."),
    });
    await refusedEach(root, [
      [FOLD, `paired draft ${SKILLS}/_drafts/true-wheel must be promoted or discarded before folding its shipped skill`],
      [{ description: "Take up cable slack.", from: PLAYBOOK, operation: "extract", to: `${SKILLS}/cable-pull` }, `paired draft ${SKILLS}/_drafts/cable-pull must be promoted or discarded before extracting a skill with its name`],
    ]);
  });

  test("a link inside the folded skill is refused, whatever it names", async () => {
    const root = await workshop();
    await writeFile(join(root, "outside.md"), "Outside.\n");
    await symlink(join(root, "outside.md"), join(root, `${SKILLS}/true-wheel/references/outside.md`));
    await refusedEach(root, [[FOLD, `${SKILLS}/true-wheel/references/outside.md is a symbolic link`]]);
  });

  test("a destination reached through a linked directory is refused", async () => {
    const root = await workshop();
    await mkdir(join(root, "elsewhere"), { recursive: true });
    await symlink(join(root, "elsewhere"), join(root, `${SKILLS}/tune-gears/references`));
    await refusedEach(root, [[FOLD, `to traverses symbolic link ${SKILLS}/tune-gears/references`]]);
  });
});

describe("source refactor across plugins", () => {
  const BENCH = ".skillset/plugins/bench";
  const ROAD = ".skillset/plugins/road";
  const files = {
    [`${BENCH}/skills/true-wheel/SKILL.md`]: skill("true-wheel", "True a wobbling wheel.", WHEEL_BODY),
    [`${BENCH}/skillset.yaml`]: "skillset:\n  name: bench\n  description: Bench work.\n",
    [`${ROAD}/skills/tune-gears/SKILL.md`]: skill("tune-gears", "Index the rear derailleur.", "# Tune gears\n\nTurn."),
    [`${ROAD}/skillset.yaml`]: "skillset:\n  name: road\n  description: Road repairs.\n",
    "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude]\n",
  };
  const request = { from: `${BENCH}/skills/true-wheel`, operation: "fold", to: `${ROAD}/skills/tune-gears/references/true-wheel.md` } as const;

  test("a fold from one plugin into another names both owners and removes the last skill's output from the first", async () => {
    const root = await workshop(files, {});
    const plan = await planSourceRefactor({ ...request, rootPath: root });

    expect(plan.refusals).toEqual([]);
    expect(plan.rationale[0]).toContain("which plugin.road.skill:tune-gears owns");
    expect(plan.directEntryLosses.map(({ skill: lost }) => lost)).toEqual(["plugin.bench.skill:true-wheel", "plugin.bench.skill:true-wheel"]);
    expect(plan.collateral.removed).toContain("plugins/bench/skills/true-wheel/SKILL.md");
    expect(plan.collateral.added).toContain("plugins/road/skills/tune-gears/references/true-wheel.md");
    // A sibling in another plugin is not offered as another placement.
    expect(plan.alternatives.filter(({ placement }) => placement.includes("/references/")).map(({ placement }) => placement)).toEqual([request.to]);
    await applySourceRefactor({ ...request, reviewed: plan.digest, rootPath: root });
    expect(await readFile(join(root, "plugins/road/skills/tune-gears/references/true-wheel.md"), "utf8")).toContain("# True a wheel");
  });

  test("a workspace selection of the folded plugin skill is refused; a selection of its neighbour is not", async () => {
    const select = (ids: string) => `${files["skillset.yaml"]}plugins:\n  internal_use:\n    skills:\n      bench: [${ids}]\n`;
    const kept = { [`${BENCH}/skills/lace-rim/SKILL.md`]: skill("lace-rim", "Lace a rim.", "Lace.") };
    const refused = await planSourceRefactor({ ...request, rootPath: await workshop({ ...files, ...kept, "skillset.yaml": select("true-wheel, lace-rim") }, {}) });
    expect(refused.refusals.map(({ code }) => code)).toContain("config-reference");
    const ready = await planSourceRefactor({ ...request, rootPath: await workshop({ ...files, ...kept, "skillset.yaml": select("lace-rim") }, {}) });
    expect(ready.refusals).toEqual([]);
  });
});

describe("source refactor extract", () => {
  test("an extract plan adds a skill with the description given, and loses no entry", async () => {
    const root = await workshop({ ...cablePull, [`${SKILLS}/tune-gears/references/cable-pull/chart.md`]: "# Chart\n" });
    const request = { description: "Take up cable slack.", from: PLAYBOOK, operation: "extract", to: `${SKILLS}/cable-pull` } as const;
    const plan = await planSourceRefactor({ ...request, rootPath: root });

    expect(plan.state).toBe("ready");
    expect(plan.mapping).toEqual([
      { from: PLAYBOOK, role: "entry", to: `${SKILLS}/cable-pull/SKILL.md` },
      { from: `${SKILLS}/tune-gears/references/cable-pull/chart.md`, role: "companion", to: `${SKILLS}/cable-pull/chart.md` },
    ]);
    expect(plan.directEntryLosses).toEqual([]);
    expect(plan.context[0]?.menuCharacters).toEqual({ after: 26 + 20, before: 26 });
    expect(plan.collateral.added).toEqual(expect.arrayContaining([".claude/skills/cable-pull/SKILL.md", ".claude/skills/cable-pull/chart.md"]));
    expect(plan.collateral.removed).toContain(".claude/skills/tune-gears/references/cable-pull.md");
    expect(plan.isolation?.states.map(({ skills }) => skills.length)).toEqual([3, 4, 4]);
    expect(plan.tasks[0]).toContain("remove or rewrite any text in .skillset/skills/tune-gears/SKILL.md that sends a reader to references/cable-pull.md");

    await applySourceRefactor({ ...request, reviewed: plan.digest, rootPath: root });
    expect(await readFile(join(root, `${SKILLS}/cable-pull/SKILL.md`), "utf8")).toBe(
      "---\nname: cable-pull\ndescription: Take up cable slack.\n---\n\n# Cable pull\n\nPull the slack out first.\n"
    );
    const again = await applySourceRefactor({ ...request, reviewed: plan.digest, rootPath: root });
    expect(again.state).toBe("applied");
  });

  test("an extract refuses a missing or ambiguous description, a taken name and a file that is not a playbook", async () => {
    const withFrontmatter = `${SKILLS}/tune-gears/references/limit-screws.md`;
    const root = await workshop({ ...cablePull, [withFrontmatter]: "---\nname: limits\ndescription: Old menu text.\n---\n\nSet the screws.\n" });
    const base = { description: "Take up cable slack.", from: PLAYBOOK, operation: "extract", to: `${SKILLS}/cable-pull` } as const;
    await refusedEach(root, [
      [{ from: base.from, operation: "extract", to: base.to }, "extract needs a one-line description"],
      [{ ...base, description: "  " }, "extract needs a one-line description"],
      [{ ...base, description: "Take up slack.\nThen index." }, "extract needs a one-line description"],
      [{ ...base, to: `${SKILLS}/patch-tube` }, `destination already exists: ${SKILLS}/patch-tube`],
      [{ ...base, to: `${SKILLS}/tune-gears/cable-pull` }, "extract needs a destination directly inside a skill collection"],
      [{ ...base, to: `${SKILLS}/Cable Pull` }, "extracted skill directory"],
      [{ ...base, from: `${SKILLS}/tune-gears/SKILL.md` }, "extract needs a playbook of the form"],
      [{ ...base, from: `${SKILLS}/true-wheel/references` }, "extract needs a playbook of the form"],
      [{ ...base, from: withFrontmatter, to: `${SKILLS}/limit-screws` }, "has frontmatter of its own, so it is ambiguous which fields the skill should take"],
    ]);
  });

  test("a name whose release history belongs to an earlier skill cannot be extracted to, and the fold says so first", async () => {
    const history = { ".skillset/changes/history.jsonl": `${JSON.stringify({ id: "old-wheel", reason: "Released.", scope: "skill:true-wheel" })}\n` };
    const root = await workshop(history);
    const fold = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(fold.tasks).toContain(
      "the name is given up: skill:true-wheel has release history in .skillset/changes/history.jsonl:1, and an extract to a name with release history is refused, so a later extract needs a new name"
    );
    await applySourceRefactor({ ...FOLD, reviewed: fold.digest, rootPath: root });
    await refusedEach(root, [[EXTRACT, "destination selector skill:true-wheel retains release history"]]);
    const renamed = await planSourceRefactor({ ...EXTRACT, rootPath: root, to: `${SKILLS}/true-wheel-two` });
    expect(renamed.state).toBe("ready");
    expect(dirname(renamed.mapping[0]?.to ?? "")).toBe(`${SKILLS}/true-wheel-two`);
  });

  test("a node_modules directory inside the files to move is named, because the disposable workspace does not copy it", async () => {
    const folded = await workshop({ [`${SKILLS}/true-wheel/scripts/node_modules/gauge/index.js`]: "module.exports = 0.3;\n" });
    await refusedEach(folded, [
      [FOLD, `${SKILLS}/true-wheel/scripts/node_modules is a node_modules directory inside the files to move; the disposable workspace the plan compiles in does not copy installed dependencies, so the change cannot be compiled. Remove the directory, or move it out of the skill, first`],
    ]);
    const extracted = await workshop({ ...cablePull, [`${SKILLS}/tune-gears/references/cable-pull/node_modules/gauge/index.js`]: "module.exports = 0.3;\n" });
    await refusedEach(extracted, [
      [{ ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` }, `${SKILLS}/tune-gears/references/cable-pull/node_modules is a node_modules directory inside the files to move`],
    ]);
  });
});
