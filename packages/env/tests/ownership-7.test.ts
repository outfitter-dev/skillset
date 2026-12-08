// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { renderDiff } from "../src/ownership/drift";

describe("diff rendering", () => {
  test("focused diff shows only differing middle lines", () => {
    const diff = renderDiff("a\nb\nc\nd\n", "a\nB\nc\nd\n");
    expect(diff).toBe("- b\n+ B");
  });
  test("bounded output for large diffs", () => {
    const actual = Array.from({ length: 50 }, (_, i) => `line-${i}`).join("\n");
    const diff = renderDiff(actual, "different\n", 10);
    expect(diff.split("\n").length).toBe(11);
    expect(diff).toMatch(/more differing lines/u);
  });
});
