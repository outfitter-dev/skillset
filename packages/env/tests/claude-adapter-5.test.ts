// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  SETUP_MARKER_PREFIX,
  isBinerSessionStartEntry,
} from "../src/adapters/claude";

describe("claude adapter — managed-entry recognizer", () => {
  test("recognizes only marker-prefixed entries", () => {
    expect(
      isBinerSessionStartEntry({
        hooks: [
          { command: `${SETUP_MARKER_PREFIX} fmt-v1; x`, type: "command" },
        ],
        matcher: "startup",
      })
    ).toBe(true);
    expect(
      isBinerSessionStartEntry({
        hooks: [{ command: "./scripts/bootstrap.sh claude", type: "command" }],
      })
    ).toBe(false);
    expect(isBinerSessionStartEntry("string")).toBe(false);
    // Prefix must be token-delimited: lookalikes are foreign.
    expect(isBinerSessionStartEntry(null)).toBe(false);
    expect(
      isBinerSessionStartEntry({
        hooks: [
          { command: `${SETUP_MARKER_PREFIX}-lookalike; x`, type: "command" },
        ],
      })
    ).toBe(false);
  });
});
