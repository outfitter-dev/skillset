import { describe, expect, test } from "bun:test";

import { compareMenus, type CompareInput } from "../../catalog-routes/compare";
import type { Mapping, SkillMapping } from "../../catalog-routes/contract";
import { resolveDestinations } from "../../catalog-routes/mapping";
import { parseMapping, parseMenu, parseRequests } from "../../catalog-routes/parse";
import { kitchen, menuOf } from "./fixture";

function resolve(input: CompareInput, mapping: Mapping, menu = "kitchen-v2") {
  return resolveDestinations(input.requests, menuOf(input, "kitchen-v1"), menuOf(input, menu), [mapping]);
}

async function withSkill(id: string, entry: SkillMapping | undefined) {
  const input = await kitchen();
  const [mapping] = input.mappings;
  if (mapping === undefined) throw new Error("no mapping");
  const { [id]: _dropped, ...rest } = mapping.skills;
  return { input, mapping: { ...mapping, skills: entry === undefined ? rest : { ...rest, [id]: entry } } };
}

describe("destination mapping", () => {
  test("places merged, renamed, split, removed and kept skills", async () => {
    const input = await kitchen();
    const { destinations, unmappedSkills } = resolve(input, input.mappings[0] ?? parseMapping({}));
    const of = (id: string) => destinations.get(id);
    expect(of("shared-01")).toEqual({ expect: { kind: "skill", reference: "references/prep-list.md", skill: "run-service" }, explicitOnly: false, via: "merged" });
    expect(of("shared-03")).toEqual({ expect: { kind: "skill", skill: "pantry" }, explicitOnly: false, via: "renamed" });
    expect(of("shared-06")).toEqual({ expect: { kind: "skill", skill: "complaints" }, explicitOnly: false, via: "request" });
    expect(of("shared-08")).toEqual({ expect: { kind: "none" }, explicitOnly: false, via: "removed" });
    expect(of("shared-09")).toEqual({ expect: { kind: "skill", skill: "close-down" }, explicitOnly: true, via: "kept" });
    expect(of("near-01")).toEqual({ expect: { kind: "none" }, explicitOnly: false, via: "baseline" });
    expect(destinations.size).toBe(13);
    expect(unmappedSkills).toEqual([]);
  });

  test("an expectation the mapping does not place is an error, not a dropped request", async () => {
    const { input, mapping } = await withSkill("supplier-order", undefined);
    expect(() => resolve(input, mapping)).toThrow(/request `shared-04` expects `supplier-order`, which the mapping to `kitchen-v2` does not place/u);
    expect(() => compareMenus({ ...input, mappings: [mapping] })).toThrow(/request `near-02`/u);
    expect(() => compareMenus({ ...input, mappings: [] })).toThrow(/needs exactly one mapping/u);
  });

  test("a baseline skill no request expects may stay unplaced, and is listed", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    const requests = input.requests.filter(({ id }) => id !== "shared-08");
    const { "tasting-notes": _dropped, ...skills } = mapping?.skills ?? {};
    const report = compareMenus({ ...input, mappings: [{ ...(mapping ?? parseMapping({})), skills }], requests });
    expect(report.menus[1]?.unmappedSkills).toEqual(["tasting-notes"]);
  });

  test("a split needs a destination for each request, and only one of its parts", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    const { "shared-06": _dropped, ...requests } = mapping.requests;
    expect(() => resolve(input, { ...mapping, requests })).toThrow(/was split in menu `kitchen-v2`. Give the request its own destination: bookings or complaints/u);
    expect(() => resolve(input, { ...mapping, requests: { ...requests, "shared-06": { kind: "skill", skill: "pantry" } } })).toThrow(/not one of the parts/u);
    expect(() => resolve(input, { ...mapping, requests: { ...mapping.requests, "shared-03": { kind: "skill", skill: "pantry" } } })).toThrow(/was not split/u);
    expect(() => resolve(input, { ...mapping, requests: { ...mapping.requests, "shared-99": { kind: "skill", skill: "bookings" } } })).toThrow(/no request is called `shared-99`/u);
  });

  test("a mapping that disagrees with the menu is refused", async () => {
    const cases: readonly (readonly [string, SkillMapping, RegExp])[] = [
      ["tasting-notes", { kind: "kept" }, /is kept, but the menu does not have it/u],
      ["allergen-check", { kind: "removed" }, /is removed, but the menu still has it/u],
      ["allergen-check", { kind: "renamed", to: "pantry" }, /is renamed, but the menu still has it/u],
      ["stock-count", { kind: "renamed", to: "larder" }, /names `larder`, which menu `kitchen-v2` does not have/u],
      ["prep-list", { kind: "merged", reference: "references/missing.md", to: "run-service" }, /names `references\/missing.md`, which `run-service`/u],
    ];
    for (const [id, entry, message] of cases) {
      const { input, mapping } = await withSkill(id, entry);
      expect(() => resolve(input, mapping)).toThrow(message);
    }
    const { input, mapping } = await withSkill("larder", { kind: "removed" });
    expect(() => resolve(input, mapping)).toThrow(/`larder` is not a skill of the baseline menu/u);
  });

  test("an expectation written for the other menu must agree with the mapping", async () => {
    const { input, mapping } = await withSkill("supplier-order", { kind: "merged", to: "bookings" });
    expect(() => resolve(input, mapping)).toThrow(/request `shared-04` maps to bookings in menu `kitchen-v2`, but the expectation written for that menu is pantry/u);
  });

  test("a baseline expectation must name a skill the baseline has", async () => {
    const input = await kitchen();
    const requests = input.requests.map((request) => (request.id === "near-02" ? { ...request, expect: { kind: "skill" as const, skill: "larder" } } : request));
    expect(() => compareMenus({ ...input, requests })).toThrow(/request `near-02` names `larder`, which menu `kitchen-v1` does not have/u);
  });
});

describe("input files", () => {
  const menu = { id: "a", kind: "candidate", label: "A", schema: "catalog-route-menu@1", skills: [] };

  test("an unknown schema version or key is an error", () => {
    expect(() => parseMenu({ ...menu, schema: "catalog-route-menu@2" })).toThrow(/unknown version/u);
    expect(() => parseMenu({ ...menu, score: 3 })).toThrow(/unknown `score`/u);
    expect(() => parseMapping({ from: "a", schema: "catalog-route-mapping@1", skills: { b: { kind: "moved" } }, to: ["c"] })).toThrow(/must be `kept`, `renamed`, `merged`, `split` or `removed`/u);
    expect(() => parseMapping({ from: "a", schema: "catalog-route-mapping@1", skills: { b: { kind: "removed", to: "c" } }, to: ["c"] })).toThrow(/takes no `to`/u);
    expect(() => parseMapping({ from: "a", schema: "catalog-route-mapping@1", skills: { b: { kind: "split", to: [{ skill: "c" }] } }, to: ["c"] })).toThrow(/two or more destinations/u);
  });

  test("a pinned menu needs its source, and a candidate is labeled as one", () => {
    expect(() => parseMenu({ ...menu, kind: "pinned" })).toThrow(/is pinned, so it needs the `source`/u);
    expect(parseMenu(menu).kind).toBe("candidate");
    expect(() => parseMenu({ ...menu, kind: "proposed" })).toThrow(/`pinned` or `candidate`/u);
  });

  test("an id may not be an answer word, and a reference stays inside its skill", () => {
    const skill = { bodyCharacters: 1, description: "A skill.", id: "none" };
    expect(() => parseMenu({ ...menu, skills: [skill] })).toThrow(/`none` is an answer word/u);
    const escaping = { ...skill, id: "b", references: [{ characters: 1, path: "../other/SKILL.md" }] };
    expect(() => parseMenu({ ...menu, skills: [escaping] })).toThrow(/must stay inside the skill directory/u);
    expect(() => parseMenu({ ...menu, skills: [{ ...skill, id: "b" }, { ...skill, id: "b" }] })).toThrow(/repeats `b`/u);
  });

  test("requests are unique by id and by prompt", () => {
    const request = { expect: "none", id: "r1", origin: "shared", prompt: "One." };
    const set = { baseline: "a", requests: [request, { ...request, id: "r2" }], schema: "catalog-route-requests@1" };
    expect(() => parseRequests(set)).toThrow(/prompts repeats/u);
    expect(() => parseRequests({ ...set, requests: [{ ...request, origin: "invented" }] })).toThrow(/`shared` or `near-miss`/u);
  });
});
