// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { applyJsonOps } from "../src/emit/json-merge";
import { isManaged, unwrap } from "./support/emit";

describe("json field merge", () => {
  test("preserves foreign fields and formatting byte-exactly outside edits", () => {
    const existing = `{\n  "$schema": "https://example.com",\n  "weird":    [1,2,3],\n  "managed": "old"\n}\n`;
    const result = unwrap(
      applyJsonOps(existing, "settings.json", [
        { keyPath: ["managed"], kind: "set", value: "new" },
      ])
    );
    expect(result).toContain(`"weird":    [1,2,3]`);
    expect(result).toContain(`"$schema": "https://example.com"`);
    expect(result).toContain(`"managed": "new"`);
  });
  test("creates the file from scratch when absent", () => {
    const result = unwrap(
      applyJsonOps(null, "settings.json", [
        {
          keyPath: ["worktree", "symlinkDirectories"],
          kind: "set",
          value: ["node_modules"],
        },
      ])
    );
    expect(JSON.parse(result)).toEqual({
      worktree: { symlinkDirectories: ["node_modules"] },
    });
    expect(result.endsWith("\n")).toBe(true);
  });
  test("refuses unparseable existing files (fail closed)", () => {
    const result = applyJsonOps("not json at all {", "settings.json", [
      { keyPath: ["a"], kind: "set", value: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/not parseable JSON/u);
    }
  });
  test("ensure-entry appends when no managed entry exists, preserving foreign entries", () => {
    const existing = `{\n  "hooks": [\n    { "user": "keep-me" }\n  ]\n}\n`;
    const result = unwrap(
      applyJsonOps(existing, "s.json", [
        {
          entry: { marker: "biner", n: 1 },
          isManaged,
          keyPath: ["hooks"],
          kind: "ensure-entry",
        },
      ])
    );
    const parsed = JSON.parse(result);
    expect(parsed.hooks).toEqual([
      { user: "keep-me" },
      { marker: "biner", n: 1 },
    ]);
  });
  test("ensure-entry is idempotent and replaces a changed managed entry in place", () => {
    const start = `{\n  "hooks": [\n    { "marker": "biner", "n": 1 },\n    { "user": "keep" }\n  ]\n}\n`;
    const same = unwrap(
      applyJsonOps(start, "s.json", [
        {
          entry: { marker: "biner", n: 1 },
          isManaged,
          keyPath: ["hooks"],
          kind: "ensure-entry",
        },
      ])
    );
    expect(same).toBe(start);
    const updated = unwrap(
      applyJsonOps(start, "s.json", [
        {
          entry: { marker: "biner", n: 2 },
          isManaged,
          keyPath: ["hooks"],
          kind: "ensure-entry",
        },
      ])
    );
    const parsed = JSON.parse(updated);
    expect(parsed.hooks[0]).toEqual({ marker: "biner", n: 2 });
    expect(parsed.hooks[1]).toEqual({ user: "keep" });
  });
  test("a no-op preserves an existing file without a final newline", () => {
    const existing = `{"managed":"same"}`;
    const result = unwrap(
      applyJsonOps(existing, "settings.json", [
        { keyPath: ["managed"], kind: "set", value: "same" },
      ])
    );
    expect(result).toBe(existing);
  });
  test("an edit preserves absence of an existing final newline", () => {
    const result = unwrap(
      applyJsonOps(`{"managed":"old"}`, "settings.json", [
        { keyPath: ["managed"], kind: "set", value: "new" },
      ])
    );
    expect(result).toBe(`{"managed":"new"}`);
  });
  test("refuses duplicate keys (read/edit semantics diverge — ambiguous)", () => {
    const dup = `{"hooks":[{"marker":"biner"}], "hooks":[{"user":1}]}`;
    const result = applyJsonOps(dup, "s.json", [
      {
        entry: { marker: "biner" },
        isManaged,
        keyPath: ["hooks"],
        kind: "ensure-entry",
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/duplicate key "hooks"/u);
    }
  });
  test("set against a conflicting structure refuses instead of throwing", () => {
    const result = applyJsonOps(`{"a": "string"}`, "s.json", [
      { keyPath: ["a", "b"], kind: "set", value: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/cannot set a\.b.*refusing/u);
    }
    const topArray = applyJsonOps(`[1, 2]`, "s.json", [
      { keyPath: ["a"], kind: "set", value: 1 },
    ]);
    expect(topArray.ok).toBe(false);
  });
  test("ensure-entry refuses multiple managed entries (ambiguous)", () => {
    const start = `{"hooks":[{"marker":"biner"},{"marker":"biner"}]}`;
    const result = applyJsonOps(start, "s.json", [
      {
        entry: { marker: "biner" },
        isManaged,
        keyPath: ["hooks"],
        kind: "ensure-entry",
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/ambiguous/u);
    }
  });
});
