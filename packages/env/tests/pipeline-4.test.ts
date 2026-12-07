// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { CLAUDE_SETTINGS_PATH } from "../src/adapters/claude";
import {
  gatherRepoIdentity,
  stateKey,
} from "../src/ownership/identity";
import { loadState } from "../src/ownership/state";
import { apply, check } from "../src/pipeline";
import { WORKTREEINCLUDE_PATH } from "../src/surfaces/worktreeinclude";
import { SELF_TOML, sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

describeWithGit("check / apply", () => {
  test(
    "target retirement holds unproven links for manual review",
    () => {
      const box = sandbox(true);
      try {
        const claudeToml = `version = 1\ntargets = ["claude"]\n[setup]\nrun = ["bun install"]\n[share]\ncopy = ["/.env"]\nlink = ["node_modules"]\n`;
        writeFileSync(nodePath.join(box.repo, "biner.toml"), claudeToml);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const settingsPath = nodePath.join(box.repo, CLAUDE_SETTINGS_PATH);
        const settings = JSON.parse(readFileSync(settingsPath, "utf-8"));
        settings.foreign = true;
        writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["codex"]\n`
        );
        expect(apply(box.repo, box.env).ok).toBe(false);
        unlinkSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH));
        const held = apply(box.repo, box.env);
        expect(held.ok).toBe(false);
        if (!held.ok) {
          expect(held.errors.join("\n")).toContain("retired Claude links");
        }
        delete settings.worktree.symlinkDirectories;
        writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const after = JSON.parse(readFileSync(settingsPath, "utf-8"));
        expect(after.foreign).toBe(true);
        expect(after.worktree?.symlinkDirectories).toBeUndefined();
        expect(after.hooks?.SessionStart ?? []).toEqual([]);
        const key = stateKey(gatherRepoIdentity(box.repo));
        expect(
          loadState(key, box.env)?.files[CLAUDE_SETTINGS_PATH]
        ).toBeUndefined();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "fresh retirement cannot use a hook marker to delete a foreign link field",
    () => {
      const box = sandbox();
      try {
        mkdirSync(nodePath.join(box.repo, ".claude"), { recursive: true });
        writeFileSync(
          nodePath.join(box.repo, CLAUDE_SETTINGS_PATH),
          '{\n  "worktree": { "symlinkDirectories": ["foreign-user-dir"] },\n  "hooks": {\n    "SessionStart": [{\n      "matcher": "startup",\n      "hooks": [{ "type": "command", "command": ": biner-setup fmt-v1; true" }]\n    }]\n  }\n}\n'
        );
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["codex"]\n`
        );
        expect(apply(box.repo, box.env).ok).toBe(true);
        const after = JSON.parse(
          readFileSync(nodePath.join(box.repo, CLAUDE_SETTINGS_PATH), "utf-8")
        );
        expect(after.worktree.symlinkDirectories).toEqual(["foreign-user-dir"]);
        expect(after.hooks.SessionStart).toEqual([]);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "share.link entry that is a file refuses",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          SELF_TOML.replace("node_modules", "afile")
        );
        writeFileSync(nodePath.join(box.repo, "afile"), "not a dir");
        const result = check(box.repo, box.env);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join(",")).toMatch(/not a directory/u);
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "XDG state removal does not change what apply would write",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        const withState = check(box.repo, box.env);
        const withoutState = check(box.repo, {});
        expect(withState.ok && withoutState.ok).toBe(true);
        if (withState.ok && withoutState.ok) {
          expect(
            JSON.stringify(
              withState.value.writes.map((w) => [w.path, w.content])
            )
          ).toBe(
            JSON.stringify(
              withoutState.value.writes.map((w) => [w.path, w.content])
            )
          );
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
