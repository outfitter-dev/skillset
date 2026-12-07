// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { parseBinerConfig } from "../src/config/schema";

describe("cursor config validation", () => {
  test("cursor-only [share] copy refuses with an actionable consumer message", () => {
    const result = parseBinerConfig(
      `version = 1\ntargets = ["cursor"]\n[share]\ncopy = ["/.env"]\n`
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(
        /cannot represent copy.*claude, codex, or bb/u
      );
    }
  });
  test("cursor-only [share] link refuses with an actionable consumer message", () => {
    const result = parseBinerConfig(
      `version = 1\ntargets = ["cursor"]\n[share]\nlink = ["node_modules"]\n`
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(
        /share-by-link surface.*claude/u
      );
    }
  });
});
