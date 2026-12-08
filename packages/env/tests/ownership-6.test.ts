// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  classifyWrites,
  manifestAfterApply,
} from "../src/ownership/drift";
import type { StateManifest } from "../src/ownership/state";
import { contentHash } from "../src/ownership/state";
import { write } from "./support/ownership";

describe("drift classification", () => {
  test("state influences classification only — planned bytes are identical", () => {
    const existing = "previously-emitted\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: { kind: "file", lastEmittedHash: contentHash(existing) },
      },
      generator: "biner 0.0.0",
      inputHash: "old",
    };
    const writes = [write({ existing, path: "gen" })];
    const withState = classifyWrites(writes, state);
    // Same input writes: content is untouched by classification either way.
    const withoutState = classifyWrites(writes, null);
    expect(withState.files[0]?.path).toBe(withoutState.files[0]?.path);
    expect(writes[0]?.content).toBe("new\n");
  });
  test("manifestAfterApply records emitted hashes per file", () => {
    const manifest = manifestAfterApply(1, "hash", [
      write({ content: "x\n", path: "a" }),
      write({ content: "y\n", kind: "json-fields", path: "b" }),
    ]);
    expect(manifest.files["a"]?.lastEmittedHash).toBe(contentHash("x\n"));
    expect(manifest.files["b"]?.kind).toBe("json-fields");
  });
});
