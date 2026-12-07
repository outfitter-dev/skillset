// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { applyJsonOps } from "../src/emit/json-merge";
import { isManaged, unwrap } from "./support/emit";

describe("json field merge", () => {
  test("remove deletes only the managed field and keeps foreign JSON", () => {
    const result = unwrap(
      applyJsonOps(
        `{"worktree":{"symlinkDirectories":["node_modules"],"foreign":true}}\n`,
        "settings.json",
        [
          {
            keyPath: ["worktree", "symlinkDirectories"],
            kind: "remove",
          },
        ]
      )
    );
    expect(JSON.parse(result)).toEqual({ worktree: { foreign: true } });
  });
  test.each([
    [
      '{"worktree":{"symlinkDirectories":["node_modules"],}}\n',
      '{"worktree":{}}\n',
    ],
    [
      '{"worktree":{ /* keep, before */ "symlinkDirectories":["node_modules"], /* keep, after */ }}\n',
      '{"worktree":{ /* keep, before */  /* keep, after */ }}\n',
    ],
    [
      '{"worktree":{"symlinkDirectories":["node_modules"], /* keep, first */ "foreign":true,}}\n',
      '{"worktree":{ /* keep, first */ "foreign":true,}}\n',
    ],
    [
      '{"worktree":{"first":true, /* keep, middle */ "symlinkDirectories":["node_modules"], "last":[1,2,3]}}\n',
      '{"worktree":{"first":true, /* keep, middle */  "last":[1,2,3]}}\n',
    ],
    [
      '{"worktree":{"foreign":[1,2,3], /* keep, last */ "symlinkDirectories":["node_modules"],}}\n',
      '{"worktree":{"foreign":[1,2,3] /* keep, last */ }}\n',
    ],
    [
      '{"worktree":{"foreign":true, // keep, line\n"symlinkDirectories":["node_modules"]}}\n',
      '{"worktree":{"foreign":true // keep, line\n}}\n',
    ],
  ])(
    "remove preserves foreign bytes and JSONC separators: %s",
    (existing, expected) => {
      const result = unwrap(
        applyJsonOps(existing, "settings.json", [
          { keyPath: ["worktree", "symlinkDirectories"], kind: "remove" },
        ])
      );
      expect(result).toBe(expected);
    }
  );
  test("remove-entry deletes only the recognized managed entry", () => {
    const result = unwrap(
      applyJsonOps(
        `{"hooks":[{"user":true},{"marker":"biner"}]}\n`,
        "settings.json",
        [
          {
            isManaged,
            keyPath: ["hooks"],
            kind: "remove-entry",
          },
        ]
      )
    );
    expect(JSON.parse(result)).toEqual({ hooks: [{ user: true }] });
  });
  test("remove-entry preserves foreign JSONC bytes and comments", () => {
    const existing =
      '{\n  "hooks": [\n    // keep this operator note\n    { "user": [1,2,3] },\n    { "marker": "biner" }\n  ]\n}\n';
    const result = unwrap(
      applyJsonOps(existing, "settings.json", [
        {
          isManaged,
          keyPath: ["hooks"],
          kind: "remove-entry",
        },
      ])
    );
    expect(result).toContain("// keep this operator note");
    expect(result).toContain('{ "user": [1,2,3] }');
    expect(result).not.toContain('"marker"');
  });
  test("remove-entry handles a sole child with a trailing comma", () => {
    const result = unwrap(
      applyJsonOps(
        '{\n  "hooks": [\n    { "marker": "biner" },\n  ]\n}\n',
        "settings.json",
        [
          {
            isManaged,
            keyPath: ["hooks"],
            kind: "remove-entry",
          },
        ]
      )
    );
    expect(JSON.parse(result)).toEqual({ hooks: [] });
  });
  test("remove-entry preserves comments adjacent to the final managed child", () => {
    const result = unwrap(
      applyJsonOps(
        '{\n  "hooks": [\n    { "user": [1,2,3] },\n    // keep this foreign note\n    { "marker": "biner" }\n  ]\n}\n',
        "settings.json",
        [
          {
            isManaged,
            keyPath: ["hooks"],
            kind: "remove-entry",
          },
        ]
      )
    );
    expect(result).toContain('{ "user": [1,2,3] }');
    expect(result).toContain("// keep this foreign note");
    expect(result).not.toContain('"marker"');
  });
  test("remove-entry preserves commas inside adjacent JSONC comments byte-exactly", () => {
    const cases = [
      '{\n  "hooks": [\n    { "marker": "biner" }, // managed, note\n    { "user": true }\n  ]\n}\n',
      '{\n  "hooks": [\n    { "user": true }, // keep, this comma\n    { "marker": "biner" }\n  ]\n}\n',
      '{\n  "hooks": [\n    { "marker": "biner" }, // sole, note\n  ]\n}\n',
      '{\n  "hooks": [\n    { "user": true } /* keep, block */,\n    { "marker": "biner" }\n  ]\n}\n',
    ];
    for (const existing of cases) {
      const result = unwrap(
        applyJsonOps(existing, "settings.json", [
          {
            isManaged,
            keyPath: ["hooks"],
            kind: "remove-entry",
          },
        ])
      );
      for (const comment of existing.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//gu) ??
        []) {
        expect(result).toContain(comment);
      }
      expect(result).not.toContain('"marker"');
    }
  });
});
