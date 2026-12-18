import { describe, expect, test } from "bun:test";

import { collapseSharedDestinations } from "../src/pipeline-apply";

describe("outputs that resolve to one file", () => {
  test("distinct files are all written", () => {
    const result = collapseSharedDestinations([
      { content: "a", destination: "/r/a", path: "a" },
      { content: "b", destination: "/r/b", path: "b" },
    ]);
    expect(result.errors).toEqual([]);
    expect([...result.unique]).toEqual(["a", "b"]);
  });

  test("identical outputs through a symlink are written once", () => {
    const result = collapseSharedDestinations([
      { content: "same", destination: "/r/real.json", path: "real.json" },
      { content: "same", destination: "/r/real.json", path: "link.json" },
    ]);
    expect(result.errors).toEqual([]);
    expect([...result.unique]).toEqual(["real.json"]);
  });

  test("different outputs for one file are refused before any write", () => {
    const result = collapseSharedDestinations([
      { content: "one", destination: "/r/real.json", path: "real.json" },
      { content: "two", destination: "/r/real.json", path: "link.json" },
    ]);
    expect(result.errors).toEqual([
      "real.json and link.json resolve to the same file but render different contents; nothing was written",
    ]);
  });
});
