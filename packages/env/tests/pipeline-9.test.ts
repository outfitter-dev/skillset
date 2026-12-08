// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import { lstatSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { init } from "../src/pipeline";
import { WORKTREEINCLUDE_PATH } from "../src/surfaces/worktreeinclude";
import { sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

describeWithGit("init", () => {
  test(
    "init never replaces an unreadable biner.toml symlink loop",
    () => {
      const box = sandbox();
      const configPath = nodePath.join(box.repo, "biner.toml");
      try {
        symlinkSync("biner.toml", configPath);
        const result = init(box.repo, box.env, {
          adopt: false,
          targets: ["claude"],
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join("\n")).toMatch(
            /biner\.toml.*dangling symlink/u
          );
        }
        expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
        expect(() => readFileSync(configPath, "utf-8")).toThrow();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "adoption state preflight fails before writing biner.toml",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH), ".env\n");
        const blockedStateRoot = nodePath.join(box.repo, "state-root-file");
        writeFileSync(blockedStateRoot, "not a directory\n");
        const result = init(
          box.repo,
          { XDG_STATE_HOME: blockedStateRoot },
          {
            adopt: true,
            targets: ["claude"],
          }
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join("\n")).toMatch(/write preflight/u);
          expect(result.errors.join("\n")).toContain("state.json");
        }
        expect(() =>
          readFileSync(nodePath.join(box.repo, "biner.toml"))
        ).toThrow();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
