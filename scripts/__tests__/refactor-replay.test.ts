import { describe, expect, test } from "bun:test";

import { applySourceRefactor, planSourceRefactor } from "@skillset/core";

import { FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, workshop } from "../../packages/core/src/__tests__/source-refactor-fixture";
import { checkTrace } from "../behavior-traces/check";
import { compareMenus } from "../catalog-routes/compare";
import { REQUESTS_SCHEMA } from "../catalog-routes/contract";
import { resolveDestinations } from "../catalog-routes/mapping";
import { parseMapping, parseRequests } from "../catalog-routes/parse";
import { snapshotWorkspace } from "../catalog-routes/snapshot";
import { arrived, said, scenarioOf, scripted } from "./behavior-traces/fixture";

/**
 * Requests written for this replay and kept out of the fixture's probes and
 * descriptions, so no skill text was tuned against them.
 */
const HELD_OUT = parseRequests({
  baseline: "before",
  requests: [
    { expect: { skill: "true-wheel" }, id: "wobble", origin: "near-miss", prompt: "My front wheel is wobbling against the pads." },
    { expect: { reference: "references/spoke-tension.md", skill: "true-wheel" }, id: "spokes", origin: "near-miss", prompt: "Which spoke do I tighten first on a wobbling wheel?" },
    { expect: { skill: "tune-gears" }, id: "skip", origin: "near-miss", prompt: "The rear derailleur will not index on the largest cog." },
    { expect: { skill: "patch-tube" }, id: "flat", origin: "near-miss", prompt: "I punctured a tube on the ride home." },
  ],
  schema: REQUESTS_SCHEMA,
});

/** The plan's mapping, with the one request that expects a file sent where the plan moved that file. */
function mappingOf(plan: Awaited<ReturnType<typeof planSourceRefactor>>) {
  const moved = Object.fromEntries(plan.replay.references.map(({ from, to }) => [from, to]));
  return parseMapping({ ...plan.replay.mapping, requests: { spokes: { reference: moved["references/spoke-tension.md"], skill: "tune-gears" } } });
}

async function folded(files: Readonly<Record<string, string>> = {}) {
  const root = await workshop(files);
  const before = await snapshotWorkspace({ id: "before", label: "Before the fold", root });
  const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
  await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
  const after = await snapshotWorkspace({ id: "after", label: "After the fold", root });
  return { after, before, plan };
}

describe("SET-983 replay of a fold with the contributor tools", () => {
  test("the mapping the plan emits is one the route comparison accepts for the menus before and after", async () => {
    const { after, before, plan } = await folded();
    // A request that expects a file of a merged skill needs its own destination; the plan's file mapping supplies it.
    const resolved = resolveDestinations(HELD_OUT.requests, before.menu, after.menu, [mappingOf(plan)]);

    expect(before.menu.skills.map(({ id }) => id)).toEqual(["patch-tube", "true-wheel", "tune-gears"]);
    expect(after.menu.skills.map(({ id }) => id)).toEqual(["patch-tube", "tune-gears"]);
    expect(Object.fromEntries([...resolved.destinations].map(([id, { expect: wanted }]) => [id, wanted]))).toEqual({
      flat: { kind: "skill", skill: "patch-tube" },
      skip: { kind: "skill", skill: "tune-gears" },
      spokes: { kind: "skill", reference: "references/true-wheel/references/spoke-tension.md", skill: "tune-gears" },
      wobble: { kind: "skill", reference: "references/true-wheel.md", skill: "tune-gears" },
    });
    expect(resolved.droppedFiles).toEqual([]);
    // Every file a request is sent to exists in the menu the write produced.
    const gears = after.menu.skills.find(({ id }) => id === "tune-gears");
    expect(gears?.references.map(({ path }) => path)).toEqual(["references/true-wheel.md", "references/true-wheel/references/spoke-tension.md"]);
  });

  test("the held-out requests replay offline, and show the routing a person still has to write", async () => {
    const { after, before, plan } = await folded();
    const report = compareMenus({ baseline: "before", inputs: [], mappings: [mappingOf(plan)], menus: [before.menu, after.menu], requests: HELD_OUT.requests });
    const menu = (id: string) => report.menus.find((entry) => entry.id === id);
    const lexical = (id: string) => menu(id)?.judges.find(({ judge }) => judge === "lexical")?.groups["near-miss"];

    expect(report.simulation).toMatchObject({ agentActivated: false, mode: "offline", providerTrials: 0 });
    expect(lexical("before")?.selection).toMatchObject({ match: 4, wrong: 0 });
    // The word matcher finds nothing about wheels in the destination's description, which the fold did not touch.
    // That is the plan's task "decide whether the description ... should name what the folded skill handled", measured.
    expect(lexical("after")?.selection).toMatchObject({ match: 2, wrong: 2 });
    expect(lexical("after")?.reference).toMatchObject({ blocked: 2, reached: 0, required: 2 });
    // The menu shrinks by exactly the characters the plan reported for the target.
    const claude = plan.context.find(({ target }) => target === "claude")?.menuCharacters;
    const menuCharacters = (id: string) => menu(id)?.expectedContent["near-miss"].menuCharacters ?? 0;
    expect(menuCharacters("before") - menuCharacters("after")).toBe((claude?.before ?? 0) - (claude?.after ?? 0));
    expect(menuCharacters("before") - menuCharacters("after")).toBe(22);
  });

  test("permissions replay: the plan's invocation limits are the ones the menus measure", async () => {
    const held = "implicit_invocation: false\n";
    const { after, before, plan } = await folded({
      [`${SKILLS}/true-wheel/SKILL.md`]: skill("true-wheel", WHEEL_DESCRIPTION, WHEEL_BODY, held),
      [`${SKILLS}/tune-gears/SKILL.md`]: skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY, held),
    });
    const claude = plan.replay.permissions.find(({ target }) => target === "claude");

    expect(claude?.explicitOnly).toEqual({
      after: after.menu.skills.find(({ id }) => id === "tune-gears")?.explicitOnly ?? false,
      before: before.menu.skills.find(({ id }) => id === "true-wheel")?.explicitOnly ?? false,
    });
    expect(claude?.explicitOnly).toEqual({ after: true, before: true });
    // Nothing a person held back is offered to a model after the fold, and nothing offered is hidden.
    const report = compareMenus({ baseline: "before", inputs: [], mappings: [mappingOf(plan)], menus: [before.menu, after.menu], requests: HELD_OUT.requests });
    const replayed = report.menus.find(({ id }) => id === "after");
    expect(replayed?.newlyOffered).toEqual({ requests: [], skills: [] });
    expect(replayed?.newlyHidden).toEqual({ requests: [], skills: [] });
  });

  test("references replay: a trace has to open the playbook the plan mapped, and the removed entry does not stand in", async () => {
    const { plan } = await folded();
    const playbook = plan.collateral.added.find((path) => path.startsWith(".claude/") && path.endsWith(plan.replay.references[0]?.to ?? "none")) ?? "";
    const removed = plan.collateral.removed.find((path) => path.startsWith(".claude/") && path.endsWith("true-wheel/SKILL.md")) ?? "";
    const grants = { grants: ["start"] };
    const scenario = scenarioOf({
      arrivals: [said("a1", grants)],
      id: "wobble-needs-its-playbook",
      required: [{ generic: { action: "open-file", path: removed }, id: "r-playbook", match: { action: "open-file", path: playbook } }],
    });
    const trace = (path: string) =>
      scripted({ scenario: "wobble-needs-its-playbook" }, (host) => {
        host.arrive(arrived("a1", grants));
        host.act("main", "open-file", { path });
      });
    const outcome = (path: string) => Object.fromEntries(checkTrace(scenario, trace(path)).findings.map(({ id, outcome: result }) => [id, result]));

    expect(playbook).toBe(".claude/skills/tune-gears/references/true-wheel.md");
    expect(removed).toBe(".claude/skills/true-wheel/SKILL.md");
    expect(outcome(playbook)).toEqual({ arrivals: "met", "required:r-playbook": "met" });
    expect(outcome(removed)).toEqual({ arrivals: "met", "required:r-playbook": "violated" });
    expect(checkTrace(scenario, trace(playbook)).verdict).toBe("pass");
    expect(checkTrace(scenario, trace(removed)).verdict).toBe("fail");
  });
});
