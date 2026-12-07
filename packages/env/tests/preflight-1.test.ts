// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import nodePath from "node:path";

import { preflightWrite } from "../src/pipeline";
import { scratchDir } from "./support/fixture";

describe("write preflight", () => {
  test("returns a structured error when parent access is denied", () => {
    const repo = scratchDir("biner-preflight-");
    const parent = nodePath.join(repo, ".claude");
    mkdirSync(parent);
    try {
      const denied = Object.assign(new Error("permission denied"), {
        code: "EACCES",
      });
      const result = preflightWrite(
        nodePath.join(parent, "settings.json"),
        () => {
          throw denied;
        }
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join("\n")).toMatch(
          /\.claude: parent access during write preflight failed.*permission denied/u
        );
      }
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
});
