import { describe, expect, test } from "bun:test";

import { parseProbes } from "../../catalog-routes/parse";
import { sharedRequests } from "../../catalog-routes/shared";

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
      { authored: { new: { kind: "skill", skill: "z" } }, expect: { kind: "skill", skill: "a" }, id: "shared-01", origin: "shared", prompt: "One." },
      { authored: { new: { kind: "skill", skill: "b" } }, expect: { kind: "skill", skill: "b" }, id: "shared-02", origin: "shared", prompt: "Two." },
    ]);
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
