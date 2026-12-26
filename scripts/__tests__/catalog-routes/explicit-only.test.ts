import { describe, expect, test } from "bun:test";

import { compareMenus, type CompareInput } from "../../catalog-routes/compare";
import type { Expectation, MenuSkill, SkillMapping } from "../../catalog-routes/contract";
import { renderReport } from "../../catalog-routes/render";
import { answer, CAREFUL_V2, judgeOf, kitchen, rowOf, skillPacketFor, withSkills } from "./fixture";

const RECORDED = "recorded:reviewer-a";

async function mapped(entry: SkillMapping, requests: Readonly<Record<string, Expectation>> = {}): Promise<CompareInput> {
  const input = await kitchen();
  return {
    ...input,
    mappings: input.mappings.map((mapping) => ({ ...mapping, requests: { ...mapping.requests, ...requests }, skills: { ...mapping.skills, "close-down": entry } })),
  };
}

/** `close-down` is explicit-only in the baseline and kept, but the second menu now offers it. */
async function keptAndOffered(): Promise<CompareInput> {
  return withSkills(await kitchen(), "kitchen-v2", (skill) => (skill.id === "close-down" ? { ...skill, explicitOnly: false } : skill));
}

/** `close-down` became part of `run-service`, which a model may choose. */
async function mergedIntoOffered(): Promise<CompareInput> {
  return withoutCloseDown(await mapped({ kind: "merged", to: "run-service" }));
}

function withoutCloseDown(input: CompareInput): CompareInput {
  return { ...input, menus: input.menus.map((menu) => (menu.id === "kitchen-v1" ? menu : { ...menu, skills: menu.skills.filter(({ id }) => id !== "close-down") })) };
}

/** `close-down` has a new id, and a model may choose it under that id. */
async function renamedAndOffered(): Promise<CompareInput> {
  const input = await mapped({ kind: "renamed", to: "lock-up" });
  const renamed = (id: string) => (skill: MenuSkill) => (skill.id === "close-down" ? { ...skill, explicitOnly: false, id } : skill);
  return withSkills(withSkills(input, "kitchen-v2", renamed("lock-up")), "kitchen-v2-terse", renamed("lock-up"));
}

/** `close-down` became parts of two skills a model may choose. */
async function splitIntoOffered(): Promise<CompareInput> {
  const part = (skill: string) => ({ kind: "skill" as const, skill });
  return withoutCloseDown(await mapped({ kind: "split", to: [part("bookings"), part("run-service")] }, { "shared-09": part("run-service") }));
}

/** The second menu keeps these skills, but only a person can invoke them there. */
async function hidden(...ids: readonly string[]): Promise<CompareInput> {
  return withSkills(await kitchen(), "kitchen-v2", (skill) => (ids.includes(skill.id) ? { ...skill, explicitOnly: true } : skill));
}

function review(input: CompareInput, choice: string) {
  const report = compareMenus({ ...input, choices: [answer(skillPacketFor(input, "kitchen-v2"), { ...CAREFUL_V2, "shared-09": choice })] });
  return { measures: judgeOf(report, "kitchen-v2", RECORDED).groups.shared, menu: report.menus[1], report, row: rowOf(report, "kitchen-v2", RECORDED, "shared-09") };
}

describe("skills that were explicit-only in the baseline", () => {
  test.each([
    ["kept", keptAndOffered, "close-down", ["close-down"]],
    ["merged", mergedIntoOffered, "run-service", ["run-service"]],
    ["renamed", renamedAndOffered, "lock-up", ["lock-up"]],
    ["split", splitIntoOffered, "run-service", ["bookings", "run-service"]],
  ] as const)("%s and now offered: listed for the menu and never a plain match", async (_kind, build, to, became) => {
    const input = await build();
    const chosen = review(input, to);
    expect(chosen.menu?.newlyOffered).toEqual({ requests: ["shared-09"], skills: [{ skill: "close-down", to: [...became] }] });
    expect(chosen.menu?.newlyHidden).toEqual({ requests: [], skills: [] });
    expect(chosen.row.selection).toBe("newly-offered");
    expect(chosen.measures.selection).toMatchObject({ match: 9, "newly-offered": 1, wrong: 0 });
    expect(chosen.measures.explicitOnly).toEqual({ chosen: 0, expected: 0, newlyHidden: 0, newlyOffered: 1 });
    // Choosing none is what the baseline asked for, so it is no plain match and no plain error either.
    const declined = review(input, "none");
    expect(declined.row.selection).toBe("newly-offered");
    expect(declined.measures.selection).toMatchObject({ match: 9, "newly-offered": 1, wrong: 0 });
    // Another skill is wrong by both menus.
    expect(review(input, "pantry").row.selection).toBe("wrong");
    const text = renderReport(chosen.report);
    expect(text).toContain(`Explicit-only in the baseline and offered here: 1 skills (close-down as ${became.join(", ")}), 1 requests (shared-09).`);
    expect(text).toContain(`wanted ${to} (explicit-only in the baseline, offered here), chose ${to}: newly-offered`);
  });

  test("a skill no request expects is still listed", async () => {
    const input = await keptAndOffered();
    const report = compareMenus({ ...input, requests: input.requests.filter(({ id }) => id !== "shared-09") });
    expect(report.menus[1]?.newlyOffered).toEqual({ requests: [], skills: [{ skill: "close-down", to: ["close-down"] }] });
    // Leaving the skill out of the mapping does not hide it.
    const unplaced = input.mappings.map((mapping) => ({ ...mapping, skills: Object.fromEntries(Object.entries(mapping.skills).filter(([id]) => id !== "close-down")) }));
    const silent = compareMenus({ ...input, mappings: unplaced, requests: input.requests.filter(({ id }) => id !== "shared-09") });
    expect(silent.menus[1]?.newlyOffered.skills).toEqual([{ skill: "close-down", to: ["close-down"] }]);
  });

  test("a skill that stays explicit-only, or is removed, is not listed", async () => {
    const report = compareMenus(await kitchen());
    expect(report.menus.map(({ newlyOffered }) => newlyOffered)).toEqual(Array(3).fill({ requests: [], skills: [] }));
    expect(report.menus.map(({ newlyHidden }) => newlyHidden)).toEqual(Array(3).fill({ requests: [], skills: [] }));
    const merged = await mergedIntoOffered();
    const removed = { ...merged, mappings: merged.mappings.map((mapping) => ({ ...mapping, skills: { ...mapping.skills, "close-down": { kind: "removed" as const } } })) };
    const { menu, row } = review(removed, "none");
    expect(menu?.newlyOffered).toEqual({ requests: [], skills: [] });
    expect(row.selection).toBe("match");
  });
});

describe("skills the baseline offers that become explicit-only", () => {
  function answered(input: CompareInput, choices: Readonly<Record<string, string>>) {
    const report = compareMenus({ ...input, choices: [answer(skillPacketFor(input, "kitchen-v2"), { ...CAREFUL_V2, ...choices })] });
    return { measures: judgeOf(report, "kitchen-v2", RECORDED).groups, menu: report.menus[1], report, row: (id: string) => rowOf(report, "kitchen-v2", RECORDED, id) };
  }

  test("kept and now hidden: listed for the menu, and none is not a plain match", async () => {
    const { measures, menu, report, row } = answered(await hidden("allergen-check"), { "near-03": "none", "shared-05": "none" });
    expect(menu?.newlyHidden).toEqual({ requests: ["shared-05", "near-03"], skills: [{ skill: "allergen-check", to: ["allergen-check"] }] });
    expect(menu?.newlyOffered).toEqual({ requests: [], skills: [] });
    expect(row("shared-05").selection).toBe("newly-hidden");
    expect(measures.shared.selection).toMatchObject({ match: 9, "newly-hidden": 1, wrong: 0 });
    // `close-down` was explicit-only all along, so its request is expected but not newly hidden.
    expect(measures.shared.explicitOnly).toEqual({ chosen: 0, expected: 2, newlyHidden: 1, newlyOffered: 0 });
    expect(row("shared-09").selection).toBe("match");
    const text = renderReport(report);
    expect(text).toContain("Offered in the baseline and explicit-only here: 1 skills (allergen-check as allergen-check), 2 requests (shared-05, near-03).");
    expect(text).toContain("0 newly offered, 1 newly hidden");
    expect(text).toContain("shared-05: wanted none (allergen-check is explicit-only here, offered in the baseline), chose none: newly-hidden");
  });

  test("another skill is wrong, and naming the hidden skill is naming one the menu never offered", async () => {
    const { row } = answered(await hidden("allergen-check"), { "near-03": "allergen-check", "shared-05": "pantry" });
    expect(row("shared-05").selection).toBe("wrong");
    expect(row("near-03").selection).toBe("explicit-only");
  });

  test("renamed, merged and split skills are followed to what they became", async () => {
    const { menu, row } = answered(await hidden("pantry", "bookings"), { "near-02": "none", "shared-03": "none", "shared-04": "none", "shared-07": "none" });
    expect(menu?.newlyHidden).toEqual({
      requests: ["shared-03", "shared-04", "shared-07", "near-02"],
      // `front-desk` was split, and only the part that is hidden is named.
      skills: [{ skill: "front-desk", to: ["bookings"] }, { skill: "stock-count", to: ["pantry"] }, { skill: "supplier-order", to: ["pantry"] }],
    });
    expect(["shared-03", "shared-04", "shared-07", "near-02"].map((id) => row(id).selection)).toEqual(Array(4).fill("newly-hidden"));
    expect(row("shared-06").selection).toBe("match");
  });

  test("a hidden skill no request expects is still listed", async () => {
    const input = await hidden("allergen-check");
    const requests = input.requests.filter(({ id }) => id !== "shared-05" && id !== "near-03");
    expect(compareMenus({ ...input, requests }).menus[1]?.newlyHidden).toEqual({ requests: [], skills: [{ skill: "allergen-check", to: ["allergen-check"] }] });
  });
});
