import { describe, expect, test } from "bun:test";

import { parseMapping, parseMenu, parseRequests } from "../../catalog-routes/parse";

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
    const source = { contentHash: "abc", target: "claude" };
    expect(() => parseMenu({ ...menu, kind: "pinned" })).toThrow(/is `pinned`, so it needs the `source`/u);
    expect(() => parseMenu({ ...menu, kind: "pinned", source })).toThrow(/is pinned, so its `source` needs the `commit`/u);
    expect(() => parseMenu({ ...menu, kind: "working-tree" })).toThrow(/is `working-tree`, so it needs the `source`/u);
    expect(() => parseMenu({ ...menu, kind: "working-tree", source: { ...source, commit: "abc" } })).toThrow(/cannot name a `commit`/u);
    expect(parseMenu({ ...menu, kind: "working-tree", source }).source).toEqual(source);
    expect(parseMenu(menu).kind).toBe("candidate");
    expect(() => parseMenu({ ...menu, source })).toThrow(/cannot have a `source`/u);
    expect(() => parseMenu({ ...menu, kind: "proposed" })).toThrow(/`pinned`, `working-tree` or `candidate`/u);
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

  test("a cue that is not text is refused, and a missing one is empty", () => {
    const withCue = (cue: unknown) => ({ ...menu, skills: [{ bodyCharacters: 1, description: "A skill.", id: "b", references: [{ characters: 1, path: "a.md", ...(cue === undefined ? {} : { cue }) }] }] });
    expect(() => parseMenu(withCue(3))).toThrow(/references\[0\].cue must be a string/u);
    expect(() => parseMenu(withCue(null))).toThrow(/cue must be a string/u);
    expect(parseMenu(withCue(undefined)).skills[0]?.references[0]?.cue).toBe("");
  });
});
