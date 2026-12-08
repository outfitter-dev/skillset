// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  CLAUDE_SETTINGS_PATH,
  SETUP_MARKER_PREFIX,
} from "../src/adapters/claude";
import { planWrites } from "../src/emit/project";
import {
  FULL_TOML,
  planFor,
  unwrap,
} from "./support/claude-adapter";

describe("claude adapter — settings.json", () => {
  test("creates settings from scratch: symlinkDirectories + startup-scoped SessionStart", () => {
    const projection = planFor(FULL_TOML);
    const writes = unwrap(planWrites(projection, () => null));
    const settings = writes.find((w) => w.path === CLAUDE_SETTINGS_PATH);
    const parsed = JSON.parse(settings?.content ?? "{}");
    expect(parsed.worktree.symlinkDirectories).toEqual(["node_modules"]);
    expect(parsed.hooks.SessionStart).toHaveLength(1);
    const [entry] = parsed.hooks.SessionStart;
    expect(entry.matcher).toBe("startup");
    expect(entry.hooks[0].type).toBe("command");
    expect(entry.hooks[0].command).toBe(
      `${SETUP_MARKER_PREFIX} fmt-v3; {\n:\nbun install\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{\n:\nbun run build\n}`
    );
  });
  test("preserves foreign settings keys and foreign SessionStart entries (skillset shape)", () => {
    const existing = `{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "./scripts/bootstrap.sh claude", "timeout": 300 }
        ]
      }
    ],
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "./scripts/bootstrap.sh teardown" }] }
    ],
    "PostToolUse": [
      { "matcher": "Write|Edit", "hooks": [{ "type": "command", "command": "lint" }] }
    ]
  },
  "permissions": { "allow": ["Bash(bun *)"] }
}
`;
    const projection = planFor(FULL_TOML);
    const writes = unwrap(
      planWrites(projection, (p) =>
        p === CLAUDE_SETTINGS_PATH ? existing : null
      )
    );
    const settings = writes.find((w) => w.path === CLAUDE_SETTINGS_PATH);
    // Foreign content intact.
    const parsed = JSON.parse(settings?.content ?? "{}");
    expect(parsed.permissions).toEqual({ allow: ["Bash(bun *)"] });
    expect(parsed.hooks.SessionEnd).toHaveLength(1);
    expect(parsed.hooks.PostToolUse[0].matcher).toBe("Write|Edit");
    // biner's entry appended alongside, not replacing.
    expect(parsed.hooks.SessionStart[0].hooks[0].command).toBe(
      "./scripts/bootstrap.sh claude"
    );
    expect(parsed.hooks.SessionStart).toHaveLength(2);
    // Byte-exact foreign formatting outside edits.
    expect(parsed.hooks.SessionStart[1].matcher).toBe("startup");
    expect(settings?.content).toContain(`"timeout": 300`);
  });
  test("apply is idempotent: second run plans no changes", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    const files = new Map(first.map((w) => [w.path, w.content]));
    const second = unwrap(planWrites(projection, (p) => files.get(p) ?? null));
    expect(second.every((w) => !w.changed)).toBe(true);
  });
  test("config change updates the managed entry in place, foreign entries untouched", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    const files = new Map(first.map((w) => [w.path, w.content]));
    const changed = FULL_TOML.replace(`"bun run build"`, `"bun run compile"`);
    const projection2 = planFor(changed);
    const second = unwrap(planWrites(projection2, (p) => files.get(p) ?? null));
    const settings = second.find((w) => w.path === CLAUDE_SETTINGS_PATH);
    const parsed = JSON.parse(settings?.content ?? "{}");
    expect(parsed.hooks.SessionStart).toHaveLength(1);
    expect(parsed.hooks.SessionStart[0].hooks[0].command).toContain(
      "bun run compile"
    );
  });
  test("teardown is NOT compiled for claude (no SessionEnd wiring)", () => {
    const projection = planFor(FULL_TOML);
    const writes = unwrap(planWrites(projection, () => null));
    const settings = writes.find((w) => w.path === CLAUDE_SETTINGS_PATH);
    expect(settings?.content).not.toContain("SessionEnd");
    expect(settings?.content).not.toContain("rm -rf dist");
  });
  test("no baseRef emission anywhere", () => {
    const projection = planFor(FULL_TOML);
    for (const surface of projection.surfaces) {
      let text = surface.path;
      if (surface.kind === "file") {
        text = surface.content;
      } else if (surface.kind === "json-fields") {
        text = JSON.stringify(surface.ops);
      }
      expect(text).not.toMatch(/baseRef|base_ref/u);
    }
  });
  test("empty config sections produce no files on a fresh repository", () => {
    const projection = planFor(`version = 1\ntargets = ["claude"]\n`);
    expect(unwrap(planWrites(projection, () => null))).toEqual([]);
  });
});
