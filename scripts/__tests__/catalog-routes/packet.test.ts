import { describe, expect, test } from "bun:test";

import { compareMenus } from "../../catalog-routes/compare";
import { CatalogRouteError } from "../../catalog-routes/contract";
import { parseChoices } from "../../catalog-routes/parse";
import { answer, CAREFUL_V2, judgeOf, keyOf, kitchen, menuOf, referencePacketFor, skillPacketFor } from "./fixture";

describe("blinded packets", () => {
  test("a packet carries the requests and the offered menu and nothing that gives the answer away", async () => {
    const input = await kitchen();
    const sealed = skillPacketFor(input, "kitchen-v2");
    const { key, packet } = sealed;
    const text = JSON.stringify(packet);
    expect(packet.requests).toHaveLength(13);
    expect(packet.menu.map(({ id }) => id)).toEqual(["allergen-check", "bookings", "complaints", "pantry", "run-service"]);
    // No menu name, label or kind, no request id or origin, and no expectation or mapping.
    for (const hidden of ["kitchen-v2", "consolidation", "pinned", "candidate", "shared-", "near-", "near-miss", "expect", "merged", "relabel-sweep.md"]) {
      expect(text).not.toContain(hidden);
    }
    // Only a person can invoke `close-down`, so the menu never offers it.
    expect(text).not.toContain("close-down");
    expect(Object.keys(packet).sort()).toEqual(["answer", "hash", "menu", "requests", "schema", "stage", "task"]);
    expect(keyOf(sealed)).toMatchObject({ id: "kitchen-v2", kind: "pinned", label: menuOf(input, "kitchen-v2").label });
    expect(key.packet).toBe(packet.hash);
    expect(keyOf(sealed).requests.find(({ id }) => id === "shared-04744b767b1f")?.expect).toBe("run-service + references/relabel-sweep.md");
  });

  test("request names are hidden, stable, and not in the order the requests were written", async () => {
    const input = await kitchen();
    const first = skillPacketFor(input, "kitchen-v2");
    const again = skillPacketFor({ ...input, requests: input.requests.toReversed() }, "kitchen-v2");
    expect(again.packet.hash).toBe(first.packet.hash);
    expect(keyOf(first).requests.map(({ id }) => id)).not.toEqual(input.requests.map(({ id }) => id));
    // Sorting by id would put the groups back together, so the order must not follow the ids either.
    expect(keyOf(first).requests.map(({ id }) => id)).not.toEqual(input.requests.map(({ id }) => id).sort());
    expect(first.packet.requests.map(({ request }) => request)).toEqual(keyOf(first).requests.map(({ request }) => request));
  });

  test("the reference stage shows only the files of the skill the reviewer chose", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    const sealed = referencePacketFor(input, "kitchen-v2", first);
    const { packet } = sealed;
    expect(packet.stage).toBe("reference");
    expect(keyOf(sealed).requests.map(({ id }) => id).sort()).toEqual(["shared-04744b767b1f", "shared-a4c1e4f6e9d8", "shared-e4e9c558c5a3"]);
    expect(packet.requests.every(({ skill }) => skill === "run-service")).toBe(true);
    expect(packet.requests[0]?.references?.map(({ path }) => path)).toEqual(["references/prep-list.md", "references/relabel-sweep.md"]);
    expect(JSON.stringify(packet)).not.toContain("shared-");
  });

  test("choices for a packet the inputs no longer produce are refused", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    expect(judgeOf(compareMenus({ ...input, choices: [first] }), "kitchen-v2", "recorded:reviewer-a").groups.shared.selection.match).toBe(10);

    const reworded = input.menus.map((menu) =>
      menu.id === "kitchen-v2"
        ? { ...menu, skills: menu.skills.map((skill) => (skill.id === "pantry" ? { ...skill, description: "Stock the pantry." } : skill)) }
        : menu
    );
    expect(() => compareMenus({ ...input, choices: [first], menus: reworded })).toThrow(/inputs changed since the packet was written/u);
    expect(() => compareMenus({ ...input, choices: [first], requests: input.requests.slice(1) })).toThrow(CatalogRouteError);
    expect(() => referencePacketFor({ ...input, menus: reworded }, "kitchen-v2", first)).toThrow(/write a new packet/u);
  });

  test("a reference-stage file needs the skill-stage file it follows", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    const second = answer(referencePacketFor(input, "kitchen-v2", first), { "shared-04744b767b1f": "none" });
    expect(() => compareMenus({ ...input, choices: [second] })).toThrow(/no skill-stage file/u);
    // A different first answer gives a different second packet, so the old follow-up is stale.
    const changed = answer(skillPacketFor(input, "kitchen-v2"), { ...CAREFUL_V2, "shared-a4c1e4f6e9d8": "pantry" });
    expect(() => compareMenus({ ...input, choices: [changed, second] })).toThrow(CatalogRouteError);
  });

  test("an answer to a request the packet does not ask is refused", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    const stray = { ...first, choices: [...first.choices, { choice: "pantry", request: "q99" }] };
    expect(() => compareMenus({ ...input, choices: [stray] })).toThrow(/does not ask/u);
  });

  test("two reviewers of one menu are reported side by side", async () => {
    const input = await kitchen();
    const packet = skillPacketFor(input, "kitchen-v2");
    const report = compareMenus({ ...input, choices: [answer(packet, CAREFUL_V2), answer(packet, { ...CAREFUL_V2, "shared-03e62e05aee0": "bookings" }, "reviewer-b")] });
    expect(report.menus[1]?.judges.map(({ judge }) => judge)).toEqual(["lexical", "recorded:reviewer-a", "recorded:reviewer-b"]);
    expect(judgeOf(report, "kitchen-v2", "recorded:reviewer-b").groups.shared.selection).toMatchObject({ match: 9, wrong: 1 });
    expect(() => compareMenus({ ...input, choices: [answer(packet, CAREFUL_V2), answer(packet, CAREFUL_V2)] })).toThrow(/come from/u);
  });

  test("a provider trial report cannot be read as recorded choices", () => {
    const trial = { outcome: "completed", prompt: "Run tonight's service.", skill: "run-service", target: "claude", workspace: ".skillset/cache/evals/run-1" };
    expect(() => parseChoices(trial)).toThrow(/reads as a provider trial.*skillset eval run/u);
    expect(() => parseChoices({ choices: [], packet: "abc", reviewer: "a", schema: "catalog-route-choices@2" })).toThrow(/unknown version/u);
    expect(() => parseChoices({ choices: [], model: "some-model", packet: "abc", reviewer: "a", schema: "catalog-route-choices@1" })).toThrow(/unknown `model`/u);
    expect(() => parseChoices({ choices: [{ choice: "a", request: "q01" }, { choice: "b", request: "q01" }], packet: "abc", reviewer: "a", schema: "catalog-route-choices@1" })).toThrow(/repeats `q01`/u);
  });

  test("the menu in a packet is in id order, whatever order the file lists", async () => {
    const input = await kitchen();
    const reversed = { ...input, menus: input.menus.map((menu) => ({ ...menu, skills: menu.skills.toReversed() })) };
    const packet = skillPacketFor(reversed, "kitchen-v2").packet;
    expect(packet.menu.map(({ id }) => id)).toEqual(["allergen-check", "bookings", "complaints", "pantry", "run-service"]);
    expect(packet.hash).toBe(skillPacketFor(input, "kitchen-v2").packet.hash);
  });

  test("the two stages of one judge come from the same reviewer", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    const second = answer(referencePacketFor(input, "kitchen-v2", first), { "shared-04744b767b1f": "none" }, "reviewer-b");
    expect(() => compareMenus({ ...input, choices: [first, second] })).toThrow(/choices from `reviewer-b` answer packet .* no skill-stage file from the same reviewer/u);
  });

  test("the fixture packets keep the hashes earlier answers were given for", async () => {
    const input = await kitchen();
    const first = answer(skillPacketFor(input, "kitchen-v2"), CAREFUL_V2);
    expect(["kitchen-v1", "kitchen-v2", "kitchen-v2-terse"].map((id) => skillPacketFor(input, id).packet.hash.slice(0, 12))).toEqual(["ed5936e13986", "ae1f9608b9fe", "94a183317676"]);
    expect(referencePacketFor(input, "kitchen-v2", first).packet.hash.slice(0, 12)).toBe("4503496bc685");
  });
});
