// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";

import { loadState, saveState, stateDir } from "../src/ownership/state";
import { scratchDir } from "./support/fixture";

describe("XDG state", () => {
  test("uses only absolute XDG_STATE_HOME values", () => {
    expect(stateDir("key", { XDG_STATE_HOME: "/custom/state" })).toBe(
      "/custom/state/biner/key"
    );
    const fallback = nodePath.join(
      homedir(),
      ".local",
      "state",
      "biner",
      "key"
    );
    expect(stateDir("key", { XDG_STATE_HOME: "relative/state" })).toBe(
      fallback
    );
    expect(stateDir("key", { XDG_STATE_HOME: "" })).toBe(fallback);
  });
  test("round-trips a manifest; corrupt or absent state reads as null", () => {
    const xdg = scratchDir("biner-xdg-");
    const env = { XDG_STATE_HOME: xdg };
    try {
      expect(loadState("k-abc", env)).toBe(null);
      saveState("k-abc", env, {
        emitterFormatVersion: 1,
        files: {
          "x.txt": {
            kind: "file",
            lastEmittedHash: "bb",
            lastManagedHash: "cc",
          },
        },
        inputHash: "aa",
      });
      const loaded = loadState("k-abc", env);
      expect(loaded?.inputHash).toBe("aa");
      expect(loaded?.files["x.txt"]?.lastEmittedHash).toBe("bb");
      expect(loaded?.files["x.txt"]?.lastManagedHash).toBe("cc");
      // Corrupt it: reads as "no history", never throws.
      expect(loaded?.generator).toMatch(/^biner /u);
      Bun.write(nodePath.join(stateDir("k-abc", env), "state.json"), "{nope");
      // Well-formed JSON with a null/array files map is equally "no history".
      expect(loadState("k-abc", env)).toBe(null);
      Bun.write(
        nodePath.join(stateDir("k-abc", env), "state.json"),
        `{"inputHash":"x","files":null}`
      );
      expect(loadState("k-abc", env)).toBe(null);
      Bun.write(
        nodePath.join(stateDir("k-abc", env), "state.json"),
        `{"inputHash":"x","files":[]}`
      );
      expect(loadState("k-abc", env)).toBe(null);
      writeFileSync(
        nodePath.join(stateDir("k-abc", env), "state.json"),
        JSON.stringify({
          emitterFormatVersion: 1,
          files: { "x.txt": { kind: "other", lastEmittedHash: "bb" } },
          generator: "biner 0.0.0",
          inputHash: "aa",
        })
      );
      expect(loadState("k-abc", env)).toBe(null);
    } finally {
      rmSync(xdg, { force: true, recursive: true });
    }
  });
});
