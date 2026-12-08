import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { CLAUDE_SETTINGS_PATH } from "../src/adapters/claude";
import { apply } from "../src/pipeline";
import { sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

const linked = `version = 1\ntargets = ["claude"]\n[share]\nlink = ["node_modules"]\n`;
const unlinked = `version = 1\ntargets = ["claude"]\n[setup]\nrun = ["bun install"]\n`;

describeWithGit("Claude link ownership", () => {
  test(
    "an equal hand-written link list is not adopted, so removing the declaration keeps it",
    () => {
      const box = sandbox(true);
      try {
        const settingsPath = nodePath.join(box.repo, CLAUDE_SETTINGS_PATH);
        mkdirSync(nodePath.dirname(settingsPath), { recursive: true });
        writeFileSync(
          settingsPath,
          '{\n  "worktree": { "symlinkDirectories": ["node_modules"] }\n}\n'
        );
        writeFileSync(nodePath.join(box.repo, "biner.toml"), linked);
        expect(apply(box.repo, box.env).ok).toBe(true);

        writeFileSync(nodePath.join(box.repo, "biner.toml"), unlinked);
        const removed = apply(box.repo, box.env);
        expect(removed.ok).toBe(false);
        const after = JSON.parse(readFileSync(settingsPath, "utf-8"));
        expect(after.worktree.symlinkDirectories).toEqual(["node_modules"]);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "a link list apply created stays owned across a no-op apply",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), linked);
        expect(apply(box.repo, box.env).ok).toBe(true);
        expect(apply(box.repo, box.env).ok).toBe(true);

        writeFileSync(nodePath.join(box.repo, "biner.toml"), unlinked);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const after = JSON.parse(
          readFileSync(nodePath.join(box.repo, CLAUDE_SETTINGS_PATH), "utf-8")
        );
        expect(after.worktree?.symlinkDirectories).toBeUndefined();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
