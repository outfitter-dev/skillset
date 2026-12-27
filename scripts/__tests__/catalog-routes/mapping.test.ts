import { describe, expect, test } from "bun:test";

import { compareMenus, type CompareInput } from "../../catalog-routes/compare";
import type { Mapping, SkillMapping } from "../../catalog-routes/contract";
import { destinationOf, resolveDestinations } from "../../catalog-routes/mapping";
import { parseMapping } from "../../catalog-routes/parse";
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
    expect(of("shared-e4e9c558c5a3")).toEqual({ expect: { kind: "skill", reference: "references/prep-list.md", skill: "run-service" }, explicitOnly: false, via: "merged", wasExplicitOnly: false });
    expect(of("shared-03e62e05aee0")).toEqual({ expect: { kind: "skill", skill: "pantry" }, explicitOnly: false, via: "renamed", wasExplicitOnly: false });
    expect(of("shared-7c318af4e8c2")).toEqual({ expect: { kind: "skill", skill: "complaints" }, explicitOnly: false, via: "request", wasExplicitOnly: false });
    expect(of("shared-05191e201195")).toEqual({ expect: { kind: "none" }, explicitOnly: false, via: "removed", wasExplicitOnly: false });
    expect(of("shared-c6be9232d28b")).toEqual({ expect: { kind: "skill", skill: "close-down" }, explicitOnly: true, via: "kept", wasExplicitOnly: true });
    expect(of("near-01")).toEqual({ expect: { kind: "none" }, explicitOnly: false, via: "baseline", wasExplicitOnly: false });
    expect(destinations.size).toBe(13);
    expect(unmappedSkills).toEqual([]);
  });

  test("an expectation the mapping does not place is an error, not a dropped request", async () => {
    const { input, mapping } = await withSkill("supplier-order", undefined);
    expect(() => resolve(input, mapping)).toThrow(/request `shared-9619c818fd0f` expects `supplier-order`, which the mapping to `kitchen-v2` does not place/u);
    expect(() => compareMenus({ ...input, mappings: [mapping] })).toThrow(/request `near-02`/u);
    expect(() => compareMenus({ ...input, mappings: [] })).toThrow(/needs exactly one mapping/u);
  });

  test("a baseline skill no request expects may stay unplaced, and is listed", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    const requests = input.requests.filter(({ id }) => id !== "shared-05191e201195");
    const { "tasting-notes": _dropped, ...skills } = mapping?.skills ?? {};
    const report = compareMenus({ ...input, mappings: [{ ...(mapping ?? parseMapping({})), skills }], requests });
    expect(report.menus[1]?.unmappedSkills).toEqual(["tasting-notes"]);
  });

  test("a split needs a destination for each request, and only one of its parts", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    const { "shared-7c318af4e8c2": _dropped, ...requests } = mapping.requests;
    expect(() => resolve(input, { ...mapping, requests })).toThrow(/was split in menu `kitchen-v2`. Give the request its own destination: bookings or complaints/u);
    expect(() => resolve(input, { ...mapping, requests: { ...requests, "shared-7c318af4e8c2": { kind: "skill", skill: "pantry" } } })).toThrow(/not one of the parts/u);
    expect(() => resolve(input, { ...mapping, requests: { ...mapping.requests, "shared-05191e201195": { kind: "skill", skill: "pantry" } } })).toThrow(/`tasting-notes` was removed/u);
    expect(() => resolve(input, { ...mapping, requests: { ...mapping.requests, "shared-99": { kind: "skill", skill: "bookings" } } })).toThrow(/no request is called `shared-99`/u);
  });

  test("a mapping that disagrees with the menu is refused", async () => {
    const cases: readonly (readonly [string, SkillMapping, RegExp])[] = [
      ["tasting-notes", { kind: "kept" }, /is kept, but the menu does not have it/u],
      ["allergen-check", { kind: "removed" }, /is removed, but the menu still has it/u],
      ["allergen-check", { kind: "renamed", to: "pantry" }, /is renamed, but the menu still has it/u],
      ["allergen-check", { kind: "merged", to: "pantry" }, /is merged, but the menu still has it/u],
      ["stock-count", { kind: "renamed", to: "larder" }, /names `larder`, which menu `kitchen-v2` does not have/u],
      ["front-desk", { kind: "split", to: [{ kind: "skill", skill: "larder" }, { kind: "skill", skill: "bookings" }, { kind: "skill", skill: "complaints" }] }, /`front-desk` names `larder`, which menu `kitchen-v2` does not have/u],
      ["front-desk", { kind: "split", to: [{ kind: "skill", reference: "references/missing.md", skill: "bookings" }] }, /`front-desk` names `references\/missing.md`, which `bookings`/u],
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
    expect(() => resolve(input, mapping)).toThrow(/request `shared-9619c818fd0f` maps to bookings in menu `kitchen-v2`, but the expectation written for that menu is pantry/u);
  });

  test("a baseline expectation must name a skill the baseline has", async () => {
    const input = await kitchen();
    const requests = input.requests.map((request) => (request.id === "near-02" ? { ...request, expect: { kind: "skill" as const, skill: "larder" } } : request));
    expect(() => compareMenus({ ...input, requests })).toThrow(/request `near-02` names `larder`, which menu `kitchen-v1` does not have/u);
  });

  test("a file the baseline expects stays with a skill that was kept or renamed", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    const guide = { characters: 10, cue: "", namedIds: [], path: "references/guide.md" };
    const reads = ["allergen-check", "pantry", "stock-count"];
    const menus = input.menus.map((menu) => ({ ...menu, skills: menu.skills.map((skill) => (reads.includes(skill.id) ? { ...skill, references: [guide] } : skill)) }));
    const requests = input.requests.map((request) =>
      request.expect.kind === "skill" && reads.includes(request.expect.skill) ? { ...request, expect: { ...request.expect, reference: guide.path } } : request);
    const { destinations } = resolve({ ...input, menus, requests }, mapping);
    expect(destinations.get("shared-069f6e24ff16")).toMatchObject({ expect: { reference: guide.path, skill: "allergen-check" }, via: "kept" });
    expect(destinations.get("shared-03e62e05aee0")).toMatchObject({ expect: { reference: guide.path, skill: "pantry" }, via: "renamed" });
  });

  test("a merge neither drops nor replaces a file the request expects", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    const guide = { characters: 10, cue: "", namedIds: [], path: "references/guide.md" };
    const menus = input.menus.map((menu) =>
      menu.id === "kitchen-v1" ? { ...menu, skills: menu.skills.map((skill) => (skill.id === "prep-list" || skill.id === "supplier-order" ? { ...skill, references: [guide] } : skill)) } : menu);
    const withFile = (id: string) => ({
      ...input,
      menus,
      requests: input.requests.map((request) => (request.id === id && request.expect.kind === "skill" ? { ...request, expect: { ...request.expect, reference: guide.path } } : request)),
    });
    // `supplier-order` was merged without a file, which would drop it; `prep-list` with one, which would replace it.
    expect(() => resolve(withFile("shared-9619c818fd0f"), mapping)).toThrow(/request `shared-9619c818fd0f` expects `references\/guide.md` of `supplier-order`.*Give the request its own destination/u);
    expect(() => resolve(withFile("shared-e4e9c558c5a3"), mapping)).toThrow(/request `shared-e4e9c558c5a3` expects `references\/guide.md` of `prep-list`/u);
    const own = (skill: string, reference: string): Mapping => ({ ...mapping, requests: { ...mapping.requests, "shared-e4e9c558c5a3": { kind: "skill", reference, skill } } });
    expect(resolve(withFile("shared-e4e9c558c5a3"), own("run-service", "references/relabel-sweep.md")).destinations.get("shared-e4e9c558c5a3")).toMatchObject({
      expect: { reference: "references/relabel-sweep.md", skill: "run-service" }, via: "request",
    });
    expect(() => resolve(withFile("shared-e4e9c558c5a3"), own("run-service", "references/none-such.md"))).toThrow(/names `references\/none-such.md`/u);
    expect(() => resolve(withFile("shared-e4e9c558c5a3"), { ...mapping, requests: { ...mapping.requests, "shared-e4e9c558c5a3": { kind: "skill", skill: "pantry" } } })).toThrow(/goes to pantry, but `prep-list` was merged into `run-service`/u);
  });

  test("a split may keep the source id only as one of its parts", async () => {
    const parts = (...ids: readonly string[]): SkillMapping => ({ kind: "split", to: ids.map((skill) => ({ kind: "skill" as const, skill })) });
    const unnamed = await withSkill("close-down", parts("bookings", "run-service"));
    const others = { ...unnamed.input, requests: unnamed.input.requests.filter(({ id }) => id !== "shared-c6be9232d28b") };
    // No request expects the skill, so nothing else would show that the menu still has it.
    expect(() => resolve(others, unnamed.mapping)).toThrow(/`close-down` is split, but the menu still has it and no part names it/u);
    const named = await withSkill("close-down", parts("close-down", "run-service"));
    expect(resolve(others, named.mapping).destinations.size).toBe(12);
  });

  test("a request that expects none cannot be given a destination", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    expect(() => resolve(input, { ...mapping, requests: { ...mapping.requests, "near-01": { kind: "skill", skill: "pantry" } } })).toThrow(/request `near-01` expects none, so the mapping to `kitchen-v2` cannot give it a destination/u);
  });

  test("an id that every object inherits is looked up like any other", async () => {
    const input = await kitchen();
    const [mapping] = input.mappings;
    if (mapping === undefined) throw new Error("no mapping");
    const renamed = (id: string) => (id === "tasting-notes" ? "constructor" : id);
    const menus = input.menus.map((menu) => ({ ...menu, skills: menu.skills.map((skill) => ({ ...skill, id: renamed(skill.id) })) }));
    const requests = input.requests.map((request) => ({
      ...request,
      expect: request.expect.kind === "skill" ? { ...request.expect, skill: renamed(request.expect.skill) } : request.expect,
    }));
    const { "tasting-notes": _dropped, ...skills } = mapping.skills;
    // The mapping does not place `constructor`, so the request is an error and not a dropped row.
    expect(() => compareMenus({ ...input, mappings: [{ ...mapping, skills }], menus, requests })).toThrow(/request `shared-05191e201195` expects `constructor`, which the mapping to `kitchen-v2` does not place/u);
    const others = requests.filter(({ id }) => id !== "shared-05191e201195");
    expect(resolve({ ...input, menus, requests: others }, { ...mapping, skills }).unmappedSkills).toEqual(["constructor"]);
    // A request may use such an id too.
    const called = input.requests.map((request) => (request.id === "shared-03e62e05aee0" ? { ...request, id: "constructor" } : request));
    const report = compareMenus({ ...input, requests: called });
    expect(report.menus.map(({ judges }) => judges[0]?.rows.length)).toEqual([13, 13, 13]);
  });

  test("a request without a destination throws", () => {
    expect(() => destinationOf({ destinations: new Map(), droppedFiles: [], newlyHidden: [], newlyOffered: [], unmappedSkills: [] }, "shared-e4e9c558c5a3")).toThrow(/request `shared-e4e9c558c5a3` has no destination/u);
  });

  test("an expectation written for a menu nobody names, or against the baseline, is refused", async () => {
    const input = await kitchen();
    const wrote = (menu: string, skill: string) => ({
      ...input,
      requests: input.requests.map((request) => (request.id === "shared-03e62e05aee0" ? { ...request, authored: { ...request.authored, [menu]: { kind: "skill" as const, skill } } } : request)),
    });
    expect(() => compareMenus(wrote("kitchen-v3", "pantry"))).toThrow(/request `shared-03e62e05aee0` has an expectation for menu `kitchen-v3`, which no given menu or mapping names/u);
    expect(() => compareMenus(wrote("kitchen-v1", "pantry"))).toThrow(/maps to stock-count in menu `kitchen-v1`, but the expectation written for that menu is pantry/u);
    expect(compareMenus(wrote("kitchen-v1", "stock-count")).menus).toHaveLength(3);
    // The mapping names the menu this run leaves out.
    expect(compareMenus({ ...input, menus: input.menus.filter(({ id }) => id !== "kitchen-v2") }).menus).toHaveLength(2);
  });
});
