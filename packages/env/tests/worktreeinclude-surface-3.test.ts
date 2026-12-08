// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  parseWorktreeincludePatterns,
  proveWorktreeincludeAdoption,
} from "../src/surfaces/worktreeinclude";

describe("worktreeinclude adoption helpers", () => {
  test("parse keeps order, negation, anchoring, and globs; drops comments", () => {
    expect(
      parseWorktreeincludePatterns(
        "# note\n\n/.env\n!.env.example\nconfig/**/*.local\n"
      )
    ).toEqual(["/.env", "!.env.example", "config/**/*.local"]);
  });
  test("round-trip proof refuses reordered or altered patterns", () => {
    const original = "/.env\n!.env.example\n";
    expect(
      proveWorktreeincludeAdoption(original, "# x\n/.env\n!.env.example\n").ok
    ).toBe(true);
    const reordered = proveWorktreeincludeAdoption(
      original,
      "!.env.example\n/.env\n"
    );
    expect(reordered.ok).toBe(false);
    if (!reordered.ok) {
      expect(reordered.errors.join(",")).toMatch(/NOT lossless/u);
    }
  });
});
