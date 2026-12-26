import { describe, expect, test } from "bun:test";

import type { LintReferenceEdge } from "@skillset/schema";

import { directReaders, transitiveReaders } from "../facts";

const PARTIAL = "shared/partials/note.md";

const edge = (
  owner: string,
  depth: number,
  to: LintReferenceEdge["to"] = { path: PARTIAL }
): LintReferenceEdge => ({
  chain: Array.from({ length: depth }, (_, index) => `file-${index}.md`),
  kind: "inline",
  owner,
  specifier: "note",
  to,
});

describe("reference readers", () => {
  test("list each owner once and separate direct from transitive", () => {
    const references = { edges: [edge("b", 1), edge("a", 2), edge("b", 1), edge("b", 2)] };
    expect(directReaders(references, PARTIAL)).toEqual({ state: "observed", value: ["b"] });
    expect(transitiveReaders(references, PARTIAL)).toEqual({ state: "observed", value: ["a", "b"] });
  });

  test("report no readers as an observation", () => {
    const references = { edges: [edge("a", 1, { unresolved: "not found" })] };
    expect(transitiveReaders(references, PARTIAL)).toEqual({ state: "observed", value: [] });
  });

  test("stay unavailable when the edges are incomplete", () => {
    const references = { edges: [edge("a", 1)], unavailable: "render failed" };
    expect(directReaders(references, PARTIAL)).toEqual({
      reason: "render failed",
      state: "unavailable",
    });
  });
});

test("planted FOR-77 fault 4", () => {
  expect(1).toBe(2);
});
