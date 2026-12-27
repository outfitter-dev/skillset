import { describe, expect, test } from "bun:test";

import { compareMenus, type CompareInput } from "../../catalog-routes/compare";
import type { Mapping } from "../../catalog-routes/contract";
import { resolveDestinations } from "../../catalog-routes/mapping";
import { renderReport } from "../../catalog-routes/render";
import { kitchen, menuOf } from "./fixture";

function resolve(input: CompareInput, mapping: Mapping) {
  return resolveDestinations(input.requests, menuOf(input, "kitchen-v1"), menuOf(input, "kitchen-v2"), [mapping]);
}

/** The baseline has `references/old.md` where the other menus have `references/new.md`, for one kept skill, one renamed skill, and any others named. */
async function moved(...more: readonly string[]) {
  const input = await kitchen();
  const [mapping] = input.mappings;
  if (mapping === undefined) throw new Error("no mapping");
  const file = (path: string) => [{ characters: 10, cue: "", namedIds: [], path }];
  const reads = ["allergen-check", "stock-count", ...more];
  const menus = input.menus.map((menu) => ({
    ...menu,
    skills: menu.skills.map((skill) => {
      if (menu.id === "kitchen-v1") return reads.includes(skill.id) ? { ...skill, references: file("references/old.md") } : skill;
      return ["allergen-check", "pantry"].includes(skill.id) ? { ...skill, references: file("references/new.md") } : skill;
    }),
  }));
  const requests = input.requests.map((request) =>
    request.expect.kind === "skill" && reads.includes(request.expect.skill) ? { ...request, expect: { ...request.expect, reference: "references/old.md" } } : request);
  const affected = [["near-03", "allergen-check"], ["shared-03e62e05aee0", "pantry"], ["shared-069f6e24ff16", "allergen-check"]] as const;
  return { affected, input: { ...input, menus, requests }, mapping };
}

describe("files that moved or were dropped", () => {
  test("a kept or renamed skill whose file moved takes the request's own destination", async () => {
    const { affected, input, mapping } = await moved();
    // Without one, the old path is an error.
    expect(() => resolve(input, mapping)).toThrow(/request `shared-069f6e24ff16` names `references\/old.md`, which `allergen-check` in menu `kitchen-v2` does not have/u);
    const to = (reference?: string): Mapping => ({
      ...mapping,
      requests: { ...mapping.requests, ...Object.fromEntries(affected.map(([id, skill]) => [id, { kind: "skill" as const, ...(reference === undefined ? {} : { reference }), skill }])) },
    });
    const placed = resolve(input, to("references/new.md"));
    expect(placed.destinations.get("shared-069f6e24ff16")).toMatchObject({ expect: { reference: "references/new.md", skill: "allergen-check" }, via: "request" });
    expect(placed.destinations.get("shared-03e62e05aee0")).toMatchObject({ expect: { reference: "references/new.md", skill: "pantry" }, via: "request" });
    expect(placed.droppedFiles).toEqual([]);
    expect(() => resolve(input, to("references/none-such.md"))).toThrow(/request `shared-069f6e24ff16` names `references\/none-such.md`/u);
    const elsewhere = (id: string): Mapping => ({ ...mapping, requests: { ...mapping.requests, [id]: { kind: "skill", skill: "bookings" } } });
    expect(() => resolve(input, elsewhere("shared-069f6e24ff16"))).toThrow(/goes to bookings, but `allergen-check` was kept/u);
    expect(() => resolve(input, elsewhere("shared-03e62e05aee0"))).toThrow(/goes to bookings, but `stock-count` was renamed to `pantry`/u);
  });

  test("a destination that drops the request's file is listed for the menu", async () => {
    const { input, mapping } = await moved("prep-list", "front-desk");
    const requests: Mapping["requests"] = {
      ...mapping.requests,
      "near-03": { kind: "skill", reference: "references/new.md", skill: "allergen-check" },
      "shared-e4e9c558c5a3": { kind: "skill", skill: "run-service" },
      "shared-03e62e05aee0": { kind: "skill", skill: "pantry" },
      "shared-069f6e24ff16": { kind: "skill", skill: "allergen-check" },
      "shared-6cd52c872293": { kind: "none" },
      // This request expects no file, so it has none to drop.
      "shared-a4c1e4f6e9d8": { kind: "skill", skill: "run-service" },
    };
    const skills: Mapping["skills"] = { ...mapping.skills, "front-desk": { kind: "split", to: [{ kind: "skill", skill: "complaints" }, { kind: "none" }] } };
    const written = input.requests.map((request) => (request.id === "shared-6cd52c872293" ? { ...request, authored: {} } : request));
    const report = compareMenus({ ...input, mappings: [{ ...mapping, requests, skills }], menus: input.menus.filter(({ id }) => id !== "kitchen-v2-terse"), requests: written });
    const reference = "references/old.md";
    expect(report.menus[1]?.droppedFiles).toEqual([
      { reference, request: "shared-e4e9c558c5a3", skill: "prep-list" },
      { reference, request: "shared-03e62e05aee0", skill: "stock-count" },
      { reference, request: "shared-069f6e24ff16", skill: "allergen-check" },
      { reference, request: "shared-7c318af4e8c2", skill: "front-desk" },
      { reference, request: "shared-6cd52c872293", skill: "front-desk" },
    ]);
    expect(report.menus[0]?.droppedFiles).toEqual([]);
    expect(renderReport(report)).toContain("Files dropped by a request's own destination: shared-e4e9c558c5a3 no longer needs prep-list/references/old.md; shared-03e62e05aee0 no longer needs");
    expect(renderReport(compareMenus(await kitchen()))).not.toContain("Files dropped");
  });
});
