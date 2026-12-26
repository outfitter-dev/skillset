import { describe, expect, test } from "bun:test";

import { compareMenus, type CompareInput } from "../../catalog-routes/compare";
import type { SkillMapping } from "../../catalog-routes/contract";
import { renderReport } from "../../catalog-routes/render";
import { answer, CAREFUL_V2, judgeOf, kitchen, rowOf, skillPacketFor, withSkills } from "./fixture";

const RECORDED = "recorded:reviewer-a";

async function mapped(entry: SkillMapping): Promise<CompareInput> {
  const input = await kitchen();
  return { ...input, mappings: input.mappings.map((mapping) => ({ ...mapping, skills: { ...mapping.skills, "close-down": entry } })) };
}

/** `close-down` is explicit-only in the baseline and kept, but the second menu now offers it. */
async function keptAndOffered(): Promise<CompareInput> {
  return withSkills(await kitchen(), "kitchen-v2", (skill) => (skill.id === "close-down" ? { ...skill, explicitOnly: false } : skill));
}

/** `close-down` became part of `run-service`, which a model may choose. */
async function mergedIntoOffered(): Promise<CompareInput> {
  const input = await mapped({ kind: "merged", to: "run-service" });
  return { ...input, menus: input.menus.map((menu) => (menu.id === "kitchen-v1" ? menu : { ...menu, skills: menu.skills.filter(({ id }) => id !== "close-down") })) };
}

function review(input: CompareInput, choice: string) {
  const report = compareMenus({ ...input, choices: [answer(skillPacketFor(input, "kitchen-v2"), { ...CAREFUL_V2, "shared-09": choice })] });
  return { measures: judgeOf(report, "kitchen-v2", RECORDED).groups.shared, menu: report.menus[1], report, row: rowOf(report, "kitchen-v2", RECORDED, "shared-09") };
}

describe("skills that were explicit-only in the baseline", () => {
  test.each([
    ["kept", keptAndOffered, "close-down"],
    ["merged", mergedIntoOffered, "run-service"],
  ] as const)("%s and now offered: listed for the menu and never a plain match", async (_kind, build, to) => {
    const input = await build();
    const chosen = review(input, to);
    expect(chosen.menu?.newlyOffered).toEqual({ requests: ["shared-09"], skills: [{ skill: "close-down", to: [to] }] });
    expect(chosen.row.selection).toBe("newly-offered");
    expect(chosen.measures.selection).toMatchObject({ match: 9, "newly-offered": 1, wrong: 0 });
    expect(chosen.measures.explicitOnly).toEqual({ chosen: 0, expected: 0, newlyOffered: 1 });
    // Choosing none is what the baseline asked for, so it is no plain match and no plain error either.
    const declined = review(input, "none");
    expect(declined.row.selection).toBe("newly-offered");
    expect(declined.measures.selection).toMatchObject({ match: 9, "newly-offered": 1, wrong: 0 });
    // Another skill is wrong by both menus.
    expect(review(input, "pantry").row.selection).toBe("wrong");
    const text = renderReport(chosen.report);
    expect(text).toContain(`Explicit-only in the baseline and offered here: 1 skills (close-down as ${to}), 1 requests (shared-09).`);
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
    const merged = await mergedIntoOffered();
    const removed = { ...merged, mappings: merged.mappings.map((mapping) => ({ ...mapping, skills: { ...mapping.skills, "close-down": { kind: "removed" as const } } })) };
    const { menu, row } = review(removed, "none");
    expect(menu?.newlyOffered).toEqual({ requests: [], skills: [] });
    expect(row.selection).toBe("match");
  });
});
