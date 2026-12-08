import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { claudeLinkDirectories } from "../src/adapters/claude-existing";
import {
  claudeAdapter,
  CLAUDE_SETTINGS_PATH,
  SETUP_MARKER_PREFIX,
} from "../src/adapters/claude";
import { planWrites } from "../src/emit/project";
import { init } from "../src/pipeline";
import {
  FULL_TOML,
  planFor,
} from "./support/claude-adapter";
import { sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

const mixed = JSON.stringify({
  hooks: {
    SessionStart: [
      {
        hooks: [
          {
            command: `${SETUP_MARKER_PREFIX} fmt-v3; install`,
            type: "command",
          },
          { command: "my-user-hook", type: "command" },
        ],
        matcher: "startup",
      },
    ],
  },
});
describeWithGit("Claude safety in an isolated Git repo", () => {
  test.each(["replace", "remove", "retire"])(
    "refuses mixed Claude hook group during %s",
    (operation) => {
      const initial = planFor(
        operation === "remove"
          ? 'version = 1\ntargets = ["claude"]\n'
          : FULL_TOML
      );
      const retired = claudeAdapter.retire?.({ inputHash: "test" }) ?? [];
      const projection =
        operation === "retire" ? { ...initial, surfaces: retired } : initial;
      const planned = planWrites(projection, (file) =>
        file === CLAUDE_SETTINGS_PATH ? mixed : null
      );
      expect(planned.ok).toBe(false);
      if (!planned.ok) {
        expect(planned.errors.join("\n")).toContain(
          "mixes managed setup with user hooks"
        );
      }
    },
    SLOW
  );
  test(
    "Claude adoption refuses to omit declared native links before writing configuration",
    () => {
      const box = sandbox(true);
      try {
        const file = path.join(box.repo, CLAUDE_SETTINGS_PATH);
        mkdirSync(path.dirname(file), { recursive: true });
        const contents = JSON.stringify({
          worktree: { symlinkDirectories: ["private-deps"] },
        });
        writeFileSync(file, contents);
        const result = init(box.repo, box.env, {
          adopt: true,
          targets: ["claude"],
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join("\n")).toContain("omits existing links");
        }
        expect(existsSync(path.join(box.repo, "biner.toml"))).toBe(false);
        expect(readFileSync(file, "utf-8")).toBe(contents);
        expect(claudeLinkDirectories(contents)).toEqual({
          ok: true,
          value: ["private-deps"],
        });
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
