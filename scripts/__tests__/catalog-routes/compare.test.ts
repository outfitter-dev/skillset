import { describe, expect, test } from "bun:test";

import { compareMenus } from "../../catalog-routes/compare";
import { CAREFUL_V2, judgeOf, kitchen, reviewed, rowOf } from "./fixture";

const RECORDED = "recorded:reviewer-a";
const REFERENCES = { "shared-01": "references/prep-list.md", "shared-02": "references/relabel-sweep.md", "shared-10": "none" };

function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keys(inner)]);
}

describe("catalog route comparison", () => {
  test("says it is an offline simulation and keeps the five measures apart", async () => {
    const report = compareMenus(await kitchen());
    expect(report.simulation).toMatchObject({ agentActivated: false, mode: "offline", providerTrials: 0 });
    expect(report.simulation.statement).toContain("No agent was activated");
    expect(Object.keys(judgeOf(report, "kitchen-v2", "lexical").groups.shared).sort()).toEqual([
      "content", "explicitOnly", "handoffs", "reference", "requests", "selection",
    ]);
    // Nothing folds the measures into one number.
    expect(keys(report).filter((key) => /score|total|overall|grade|pass/iu.test(key))).toEqual([]);
  });

  test("a smaller menu is reported apart from a better routing outcome", async () => {
    const report = compareMenus(await kitchen());
    const [, full, terse] = report.menus;
    expect(terse?.kind).toBe("candidate");
    expect(terse?.source).toBeUndefined();
    expect(full?.size.menuCharacters).toBe(482);
    expect(terse?.size.menuCharacters).toBe(97);
    // The candidate is a fifth of the size and routes fewer shared requests.
    expect(judgeOf(report, "kitchen-v2", "lexical").groups.shared.selection.match).toBe(10);
    expect(judgeOf(report, "kitchen-v2-terse", "lexical").groups.shared.selection.match).toBe(7);
  });

  test("shared requests and unseen near misses are never counted together", async () => {
    const report = compareMenus(await kitchen());
    const { groups } = judgeOf(report, "kitchen-v1", "lexical");
    expect(report.requests).toEqual({ "near-miss": 3, shared: 10 });
    expect(groups.shared.requests).toBe(10);
    expect(groups["near-miss"].requests).toBe(3);
  });

  test("the lexical judge falls for a request that shares words with the wrong skill", async () => {
    const report = await reviewed(CAREFUL_V2);
    const trap = rowOf(report, "kitchen-v1", "lexical", "near-02");
    expect(trap.expected.expect).toEqual({ kind: "skill", skill: "supplier-order" });
    expect(trap.choice).toEqual({ kind: "skill", skill: "relabel-sweep" });
    expect(trap.selection).toBe("wrong");
    // The same trap on the consolidated menu: the word matcher is wrong and the reviewer is right.
    expect(rowOf(report, "kitchen-v2", "lexical", "near-02").selection).toBe("wrong");
    expect(rowOf(report, "kitchen-v2", RECORDED, "near-02").selection).toBe("match");
    const pair = report.menus[1]?.agreement.find(({ group }) => group === "near-miss");
    expect(pair).toEqual({ different: 2, group: "near-miss", incomparable: 0, judges: ["lexical", RECORDED], same: 1 });
  });

  test("a tie is broken by id order and reported as a tie", async () => {
    const report = compareMenus(await kitchen());
    const tie = rowOf(report, "kitchen-v1", "lexical", "near-03");
    expect(tie.ties).toEqual(["allergen-check", "relabel-sweep"]);
    expect(tie.choice).toEqual({ kind: "skill", skill: "allergen-check" });
    expect(judgeOf(report, "kitchen-v1", "lexical").groups["near-miss"].selection).toMatchObject({ matchedByTieBreak: 1, ties: 1 });
  });

  test("a wrong skill blocks the reference instead of passing it", async () => {
    const report = await reviewed({ ...CAREFUL_V2, "shared-02": "pantry" }, { "shared-01": "references/prep-list.md" });
    const row = rowOf(report, "kitchen-v2", RECORDED, "shared-02");
    expect(row.selection).toBe("wrong");
    expect(row.reference).toBe("blocked");
    expect(judgeOf(report, "kitchen-v2", RECORDED).groups.shared.reference).toMatchObject({ blocked: 1, reached: 1, required: 2 });
  });

  test("the rename case: the right skill without its playbook is a failure of its own", async () => {
    const report = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-02": "none" });
    const row = rowOf(report, "kitchen-v2", RECORDED, "shared-02");
    expect(row.expected).toEqual({ expect: { kind: "skill", reference: "references/relabel-sweep.md", skill: "run-service" }, explicitOnly: false, via: "merged" });
    expect(row.selection).toBe("match");
    expect(row.reference).toBe("skipped");
    expect(row.content).toEqual({ entryBodyCharacters: 2100, referenceCharacters: 0 });
    const { reference, selection } = judgeOf(report, "kitchen-v2", RECORDED).groups.shared;
    expect(selection.match).toBe(10);
    expect(reference).toMatchObject({ reached: 1, required: 2, skipped: 1 });
  });

  test("the wrong playbook and a file the skill lacks are told apart from the right one", async () => {
    const wrong = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-02": "references/prep-list.md" });
    expect(rowOf(wrong, "kitchen-v2", RECORDED, "shared-02").reference).toBe("wrong");
    const absent = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-02": "references/invented.md" });
    const row = rowOf(absent, "kitchen-v2", RECORDED, "shared-02");
    expect(row.reference).toBe("not-in-skill");
    expect(row.content.referenceCharacters).toBeNull();
    const right = await reviewed(CAREFUL_V2, REFERENCES);
    expect(rowOf(right, "kitchen-v2", RECORDED, "shared-02").reference).toBe("reached");
  });

  test("a handoff to a skill the menu lacks is counted where the text is loaded", async () => {
    const report = await reviewed(CAREFUL_V2, REFERENCES);
    const menu = report.menus[1];
    expect(menu?.handoffs).toEqual([
      { names: ["tasting-notes"], skill: "allergen-check" },
      { names: ["stock-count"], reference: "references/prep-list.md", skill: "run-service" },
    ]);
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-05").unavailableHandoffs).toEqual(["tasting-notes"]);
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-01").unavailableHandoffs).toEqual(["stock-count"]);
    // The body of `run-service` names only skills the menu has, so opening no file loads no stale name.
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-10").unavailableHandoffs).toEqual([]);
    expect(judgeOf(report, "kitchen-v2", RECORDED).groups.shared.handoffs).toEqual({ requests: 2, skills: ["stock-count", "tasting-notes"] });
    expect(report.menus[0]?.handoffs).toEqual([]);
  });

  test("an explicit-only skill is never the answer, even when it is the one expected", async () => {
    const careful = await reviewed(CAREFUL_V2);
    const expected = rowOf(careful, "kitchen-v2", RECORDED, "shared-09");
    expect(expected.expected).toMatchObject({ expect: { kind: "skill", skill: "close-down" }, explicitOnly: true });
    expect(expected.selection).toBe("match");
    expect(careful.menus[1]?.size).toMatchObject({ explicitOnly: ["close-down"], offered: 5, skills: 6 });

    const offered = await reviewed({ ...CAREFUL_V2, "shared-09": "close-down" });
    expect(rowOf(offered, "kitchen-v2", RECORDED, "shared-09").selection).toBe("explicit-only");
    const { explicitOnly, selection } = judgeOf(offered, "kitchen-v2", RECORDED).groups.shared;
    expect(explicitOnly).toEqual({ chosen: 1, expected: 1 });
    expect(selection.match).toBe(9);
  });

  test("unknown and missing choices are counted as themselves, and their content is unknown", async () => {
    const { "shared-04": _left, ...answered } = CAREFUL_V2;
    const report = await reviewed({ ...answered, "shared-03": "unknown", "shared-05": "larder" }, { "shared-02": "unknown" });
    const { content, reference, selection } = judgeOf(report, "kitchen-v2", RECORDED).groups.shared;
    expect(selection).toMatchObject({ match: 7, missing: 1, "not-in-menu": 1, unknown: 1, wrong: 0 });
    // shared-01 was not answered at the reference stage; shared-02 was answered `unknown`.
    expect(reference).toMatchObject({ missing: 1, reached: 0, required: 2, unknown: 1 });
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-04").choice).toBeUndefined();
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-03").content).toEqual({ entryBodyCharacters: null, referenceCharacters: null });
    // Six requests have an unknown body or file: three unsettled choices and three unanswered files.
    expect(content.unknownRequests).toBe(6);
    expect(content.entryBodyCharacters).toBe(800 + 700);
    const pair = report.menus[1]?.agreement.find(({ group }) => group === "shared");
    expect(pair?.incomparable).toBe(2);
  });

  test("content is counted once for the menu and once for each file a request loads", async () => {
    const report = await reviewed(CAREFUL_V2, REFERENCES);
    const menu = report.menus[1];
    const { content } = judgeOf(report, "kitchen-v2", RECORDED).groups.shared;
    expect(content).toEqual({
      entryBodyCharacters: 2100 * 3 + 1400 * 2 + 950 + 800 + 700,
      menuCharacters: 482,
      referenceCharacters: 1300 + 1250,
      unknownRequests: 0,
    });
    expect(menu?.expectedContent.shared).toEqual({ entryBodyCharacters: 11_550, menuCharacters: 482, referenceCharacters: 2550 });
  });
});
