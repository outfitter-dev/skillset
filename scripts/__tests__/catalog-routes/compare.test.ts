import { describe, expect, test } from "bun:test";

import { compareMenus } from "../../catalog-routes/compare";
import { renderReport } from "../../catalog-routes/render";
import { answer, CAREFUL_V2, judgeOf, kitchen, referencePacketFor, reviewed, rowOf, skillPacketFor, withSkills } from "./fixture";

const RECORDED = "recorded:reviewer-a";
const REFERENCES = { "shared-e4e9c558c5a3": "references/prep-list.md", "shared-04744b767b1f": "references/relabel-sweep.md", "shared-a4c1e4f6e9d8": "none" };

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
    const report = await reviewed({ ...CAREFUL_V2, "shared-04744b767b1f": "pantry" }, { "shared-e4e9c558c5a3": "references/prep-list.md" });
    const row = rowOf(report, "kitchen-v2", RECORDED, "shared-04744b767b1f");
    expect(row.selection).toBe("wrong");
    expect(row.reference).toBe("blocked");
    expect(judgeOf(report, "kitchen-v2", RECORDED).groups.shared.reference).toMatchObject({ blocked: 1, reached: 1, required: 2 });
  });

  test("the rename case: the right skill without its playbook is a failure of its own", async () => {
    const report = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-04744b767b1f": "none" });
    const row = rowOf(report, "kitchen-v2", RECORDED, "shared-04744b767b1f");
    expect(row.expected).toEqual({ expect: { kind: "skill", reference: "references/relabel-sweep.md", skill: "run-service" }, explicitOnly: false, via: "merged", wasExplicitOnly: false });
    expect(row.selection).toBe("match");
    expect(row.reference).toBe("skipped");
    expect(row.content).toEqual({ entryBodyCharacters: 2100, referenceCharacters: 0 });
    const { reference, selection } = judgeOf(report, "kitchen-v2", RECORDED).groups.shared;
    expect(selection.match).toBe(10);
    expect(reference).toMatchObject({ reached: 1, required: 2, skipped: 1 });
  });

  test("the wrong playbook and a file the skill lacks are told apart from the right one", async () => {
    const wrong = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-04744b767b1f": "references/prep-list.md" });
    expect(rowOf(wrong, "kitchen-v2", RECORDED, "shared-04744b767b1f").reference).toBe("wrong");
    const absent = await reviewed(CAREFUL_V2, { ...REFERENCES, "shared-04744b767b1f": "references/invented.md" });
    const row = rowOf(absent, "kitchen-v2", RECORDED, "shared-04744b767b1f");
    expect(row.reference).toBe("not-in-skill");
    expect(row.content.referenceCharacters).toBeNull();
    const right = await reviewed(CAREFUL_V2, REFERENCES);
    expect(rowOf(right, "kitchen-v2", RECORDED, "shared-04744b767b1f").reference).toBe("reached");
  });

  test("a handoff to a skill the menu lacks is counted where the text is loaded", async () => {
    const report = await reviewed(CAREFUL_V2, REFERENCES);
    const menu = report.menus[1];
    expect(menu?.handoffs).toEqual([
      { names: ["tasting-notes"], skill: "allergen-check" },
      { names: ["stock-count"], reference: "references/prep-list.md", skill: "run-service" },
    ]);
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-069f6e24ff16").unavailableHandoffs).toEqual(["tasting-notes"]);
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-e4e9c558c5a3").unavailableHandoffs).toEqual(["stock-count"]);
    // The body of `run-service` names only skills the menu has, so opening no file loads no stale name.
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-a4c1e4f6e9d8").unavailableHandoffs).toEqual([]);
    expect(judgeOf(report, "kitchen-v2", RECORDED).groups.shared.handoffs).toEqual({ requests: 2, skills: ["stock-count", "tasting-notes"], unknownRequests: 0 });
    expect(report.menus[0]?.handoffs).toEqual([]);
  });

  test("an explicit-only skill is never the answer, even when it is the one expected", async () => {
    const careful = await reviewed(CAREFUL_V2);
    const expected = rowOf(careful, "kitchen-v2", RECORDED, "shared-c6be9232d28b");
    expect(expected.expected).toMatchObject({ expect: { kind: "skill", skill: "close-down" }, explicitOnly: true });
    expect(expected.selection).toBe("match");
    expect(careful.menus[1]?.size).toMatchObject({ explicitOnly: ["close-down"], offered: 5, skills: 6 });

    const offered = await reviewed({ ...CAREFUL_V2, "shared-c6be9232d28b": "close-down" });
    expect(rowOf(offered, "kitchen-v2", RECORDED, "shared-c6be9232d28b").selection).toBe("explicit-only");
    const { explicitOnly, selection } = judgeOf(offered, "kitchen-v2", RECORDED).groups.shared;
    expect(explicitOnly).toEqual({ chosen: 1, expected: 1, newlyHidden: 0, newlyOffered: 0 });
    expect(selection.match).toBe(9);
  });

  test("unknown and missing choices are counted as themselves, and their content is unknown", async () => {
    const { "shared-9619c818fd0f": _left, ...answered } = CAREFUL_V2;
    const report = await reviewed({ ...answered, "shared-03e62e05aee0": "unknown", "shared-069f6e24ff16": "larder" }, { "shared-04744b767b1f": "unknown" });
    const { content, reference, selection } = judgeOf(report, "kitchen-v2", RECORDED).groups.shared;
    expect(selection).toMatchObject({ match: 7, missing: 1, "not-in-menu": 1, unknown: 1, wrong: 0 });
    // shared-e4e9c558c5a3 was not answered at the reference stage; shared-04744b767b1f was answered `unknown`.
    expect(reference).toMatchObject({ missing: 1, reached: 0, required: 2, unknown: 1 });
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-9619c818fd0f").choice).toBeUndefined();
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-03e62e05aee0").content).toEqual({ entryBodyCharacters: null, referenceCharacters: null });
    // Six requests have an unknown body or file: three unsettled choices and three unanswered files.
    expect(content.unknownRequests).toBe(6);
    expect(content.entryBodyCharacters).toBe(800 + 700);
    // A stale name in text nobody can see is not a zero.
    expect(judgeOf(report, "kitchen-v2", RECORDED).groups.shared.handoffs).toEqual({ requests: 0, skills: [], unknownRequests: 6 });
    expect(renderReport(report)).toContain("naming a skill this menu lacks 0, requests whose loaded text is unknown 6");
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
      // Three requests open `run-service` and two open `pantry`, and each body is one file.
      oncePerGroup: { entryBodyCharacters: 2100 + 1400 + 950 + 800 + 700, referenceCharacters: 1300 + 1250 },
      referenceCharacters: 1300 + 1250,
      unknownRequests: 0,
    });
    expect(menu?.expectedContent.shared).toEqual({
      entryBodyCharacters: 11_550,
      menuCharacters: 482,
      oncePerGroup: { entryBodyCharacters: 5950, referenceCharacters: 2550 },
      referenceCharacters: 2550,
    });
    expect(renderReport(report)).toContain(
      "5. Content loaded: menu 482 characters once, entry bodies 11550 and references 2550 with a file counted once per request, or 5950 and 2550 with a file counted once per group"
    );
  });

  test("a tie between files is recorded, broken by path order, and counted", async () => {
    const input = withSkills(await kitchen(), "kitchen-v2", (skill) =>
      skill.id === "run-service" ? { ...skill, references: skill.references.map((reference) => ({ ...reference, cue: "Open for the prep list." })) } : skill);
    // Both files now share the request's words equally; only the path that sorts first is chosen.
    const requests = input.requests.map((request) => (request.id === "shared-e4e9c558c5a3" ? { ...request, prompt: "Run a service: open something." } : request));
    const report = compareMenus({ ...input, requests });
    const row = rowOf(report, "kitchen-v2", "lexical", "shared-e4e9c558c5a3");
    expect(row.referenceTies).toEqual(["references/prep-list.md", "references/relabel-sweep.md"]);
    expect(row.referenceChoice).toEqual({ kind: "reference", path: "references/prep-list.md" });
    expect(row.reference).toBe("reached");
    const { reference } = judgeOf(report, "kitchen-v2", "lexical").groups.shared;
    expect(reference).toMatchObject({ reachedByTieBreak: 1, ties: 1 });
    expect(renderReport(report)).toContain("(1 ties, 1 reached only by the tie-break)");
  });

  test("a tie between files is not counted for a request that needs none", async () => {
    const input = withSkills(await kitchen(), "kitchen-v2", (skill) =>
      skill.id === "run-service" ? { ...skill, references: skill.references.map((reference) => ({ ...reference, cue: "Open something." })) } : skill);
    // This request expects `run-service` alone, and its words fit both files equally.
    const requests = input.requests.map((request) => (request.id === "shared-a4c1e4f6e9d8" ? { ...request, prompt: "Run a service: open something." } : request));
    const report = compareMenus({ ...input, requests });
    const row = rowOf(report, "kitchen-v2", "lexical", "shared-a4c1e4f6e9d8");
    expect(row.referenceTies).toEqual(["references/prep-list.md", "references/relabel-sweep.md"]);
    expect(row.reference).toBe("not-required");
    const { reference } = judgeOf(report, "kitchen-v2", "lexical").groups.shared;
    expect(reference).toMatchObject({ reachedByTieBreak: 0, required: 2, ties: 0 });
    expect(renderReport(report)).toContain("(0 ties, 0 reached only by the tie-break)");
  });

  test("two skills with a file of the same name are two files in the group's size", async () => {
    const guide = (characters: number) => [{ characters, cue: "", namedIds: [], path: "references/guide.md" }];
    const sizes: Readonly<Record<string, number>> = { "allergen-check": 30, "stock-count": 7 };
    const input = withSkills(await kitchen(), "kitchen-v1", (skill) => (sizes[skill.id] === undefined ? skill : { ...skill, references: guide(sizes[skill.id] ?? 0) }));
    const requests = input.requests.map((request) =>
      request.expect.kind === "skill" && sizes[request.expect.skill] !== undefined ? { ...request, expect: { ...request.expect, reference: "references/guide.md" } } : request);
    const [baseline] = compareMenus({ ...input, menus: input.menus.filter(({ id }) => id === "kitchen-v1"), requests }).menus;
    expect(baseline?.expectedContent.shared).toMatchObject({ oncePerGroup: { referenceCharacters: 37 }, referenceCharacters: 37 });
  });

  test("a qualified handoff counts when its bare id is a skill some menu knows", async () => {
    const names = ["/tasting-notes", "$stock-count", "bistro:prep-list", "/tmp", "$home", "/pantry", "node:path"];
    const input = withSkills(await kitchen(), "kitchen-v2", (skill) => (skill.id === "bookings" ? { ...skill, namedIds: names } : skill));
    const report = compareMenus(input);
    expect(report.menus[1]?.handoffs.find(({ skill }) => skill === "bookings")?.names).toEqual(["prep-list", "stock-count", "tasting-notes"]);
    expect(rowOf(report, "kitchen-v2", "lexical", "shared-6cd52c872293").unavailableHandoffs).toEqual(["prep-list", "stock-count", "tasting-notes"]);
  });

  test("a reviewer's notes from both stages reach the report rows", async () => {
    const input = await kitchen();
    const noted = (file: ReturnType<typeof answer>, note: string) => ({ ...file, choices: file.choices.map((choice) => ({ ...choice, note })) });
    const first = noted(answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2), "Chose from the menu.");
    const second = noted(answer(referencePacketFor(input, "kitchen-v2", first), REFERENCES), "Chose from the cues.");
    const report = compareMenus({ ...input, choices: [first, second] });
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-e4e9c558c5a3")).toMatchObject({ note: "Chose from the menu.", referenceNote: "Chose from the cues." });
    expect(rowOf(report, "kitchen-v2", RECORDED, "shared-069f6e24ff16").referenceNote).toBeUndefined();
  });
});
