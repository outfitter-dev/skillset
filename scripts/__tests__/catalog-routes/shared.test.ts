import { describe, expect, test } from "bun:test";

import { parseProbes } from "../../catalog-routes/parse";
import { sharedRequestId, sharedRequests } from "../../catalog-routes/shared";
import { kitchen } from "./fixture";

describe("shared requests", () => {
  const set = (menu: string, entries: readonly (readonly [string, string])[]) =>
    parseProbes({ menu, probes: entries.map(([prompt, expected], index) => ({ name: `p${index}`, prompt, skill: expected, test: "t" })), schema: "catalog-route-probes@1", skipped: 0 });

  test("keeps the prompts every side has, with each side's own expectation", () => {
    const old = set("old", [["One.", "a"], ["Two.", "b"], ["One.", "a"], ["Three.", "c"]]);
    const next = set("new", [["Two.", "b"], ["One.", "z"], ["Four.", "d"]]);
    const { counts, requests } = sharedRequests(old, [next]);
    expect(counts).toEqual({ baselineDistinct: 3, baselineProbes: 4, changed: { new: 1 }, shared: 2 });
    expect(requests.baseline).toBe("old");
    expect(requests.requests).toEqual([
      { authored: { new: { kind: "skill", skill: "z" } }, expect: { kind: "skill", skill: "a" }, id: "shared-70277bfc409b", origin: "shared", prompt: "One." },
      { authored: { new: { kind: "skill", skill: "b" } }, expect: { kind: "skill", skill: "b" }, id: "shared-1eb32d1ee445", origin: "shared", prompt: "Two." },
    ]);
  });

  test("an id follows its prompt, whatever the order or the rest of the shared set", () => {
    const ids = (baseline: readonly (readonly [string, string])[], other: readonly (readonly [string, string])[]) =>
      Object.fromEntries(sharedRequests(set("old", baseline), [set("new", other)]).requests.requests.map(({ id, prompt }) => [prompt, id]));
    const before = ids([["One.", "a"], ["Two.", "a"], ["Three.", "a"]], [["One.", "b"], ["Two.", "b"], ["Three.", "b"]]);
    const after = ids([["Zero.", "a"], ["Three.", "a"], ["Two.", "a"], ["One.", "a"]], [["Zero.", "b"], ["Two.", "b"], ["Three.", "b"]]);
    expect(after).toEqual({ "Three.": sharedRequestId("Three."), "Two.": sharedRequestId("Two."), "Zero.": sharedRequestId("Zero.") });
    expect([before["Three."], before["Two."]]).toEqual([after["Three."], after["Two."]]);
    // An override written for the prompt that left names no request now, instead of another prompt of the skill.
    expect(Object.values(after)).not.toContain(before["One."]);
  });

  test("two prompts that get one id are an error", () => {
    // The SHA-256 of these two starts with the same twelve digits.
    const both = [["Prepare order 20742144.", "a"], ["Prepare order 26032468.", "a"]] as const;
    expect(sharedRequestId(both[0][0])).toBe(sharedRequestId(both[1][0]));
    expect(() => sharedRequests(set("old", both), [set("new", both)])).toThrow(/20742144.*26032468.*both get the id `shared-6f99813cb402`/u);
  });

  test("the fixture's shared requests carry the ids their prompts give", async () => {
    const shared = (await kitchen()).requests.filter(({ origin }) => origin === "shared");
    expect(shared.map(({ id }) => id)).toEqual(shared.map(({ prompt }) => sharedRequestId(prompt)));
  });

  test("one prompt that expects two skills on one side is an error", () => {
    expect(() => sharedRequests(set("old", [["One.", "a"], ["One.", "b"]]), [set("new", [["One.", "a"]])])).toThrow(/expects both `a` and `b`/u);
  });

  test("nothing to share with, or one menu given twice, is an error", () => {
    const old = set("old", [["One.", "a"]]);
    const next = set("new", [["One.", "a"]]);
    expect(() => sharedRequests(old, [])).toThrow(/at least one other probe set/u);
    expect(() => sharedRequests(old, [next, next])).toThrow(/two probe sets come from menu `new`/u);
    expect(() => sharedRequests(old, [old])).toThrow(/two probe sets come from menu `old`/u);
  });
});
