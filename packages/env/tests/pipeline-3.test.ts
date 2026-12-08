// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import {
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { CLAUDE_SETTINGS_PATH } from "../src/adapters/claude";
import { CODEX_ENV_PATH } from "../src/adapters/codex";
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
    "state-path preflight happens before managed surfaces are written",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        const blockedStateRoot = nodePath.join(box.repo, "state-root-file");
        writeFileSync(blockedStateRoot, "not a directory\n");
        const applied = apply(box.repo, { XDG_STATE_HOME: blockedStateRoot });
        expect(applied.ok).toBe(false);
        if (!applied.ok) {
          expect(applied.errors.join("\n")).toMatch(/write preflight/u);
          expect(applied.errors.join("\n")).toContain("state.json");
        }
        expect(() =>
          readFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH))
        ).toThrow();
        expect(() =>
          readFileSync(nodePath.join(box.repo, CLAUDE_SETTINGS_PATH))
        ).toThrow();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "dangling state-path symlinks fail before managed surfaces are written",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        const stateRoot = nodePath.join(box.repo, "state-root");
        mkdirSync(stateRoot);
        symlinkSync(
          "missing-state-directory",
          nodePath.join(stateRoot, "biner")
        );
        const result = apply(box.repo, { XDG_STATE_HOME: stateRoot });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join("\n")).toMatch(
            /resolve parent symlink during write preflight/u
          );
        }
        expect(() =>
          readFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH), "utf-8")
        ).toThrow();
        expect(() =>
          readFileSync(nodePath.join(box.repo, CLAUDE_SETTINGS_PATH), "utf-8")
        ).toThrow();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "cleared Claude declarations retire whole files and marked hooks safely",
    () => {
      const box = sandbox(true);
      try {
        const claudeToml = SELF_TOML.replace(
          `targets = ["claude", "codex"]`,
          `targets = ["claude"]`
        ).replace(`\n[codex]\nname = "sandbox"\n`, "\n");
        writeFileSync(nodePath.join(box.repo, "biner.toml"), claudeToml);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const settingsPath = nodePath.join(box.repo, CLAUDE_SETTINGS_PATH);
        const settings = JSON.parse(readFileSync(settingsPath, "utf-8"));
        settings.foreign = "preserved";
        writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["claude"]\n`
        );
        const retired = apply(box.repo, box.env);
        expect(retired.ok).toBe(false);
        if (!retired.ok) {
          expect(retired.errors.join("\n")).toMatch(/never auto-deleted/iu);
        }
        expect(
          readFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH), "utf-8")
        ).toContain(".env");
        unlinkSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH));
        const cleared = apply(box.repo, box.env);
        expect(cleared.ok).toBe(true);
        const after = JSON.parse(readFileSync(settingsPath, "utf-8"));
        expect(after.foreign).toBe("preserved");
        expect(after.worktree?.symlinkDirectories).toBeUndefined();
        expect(after.hooks?.SessionStart ?? []).toEqual([]);
        expect(apply(box.repo, box.env).ok).toBe(true);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "retired whole files require manual removal before state is reconciled",
    () => {
      const box = sandbox(true);
      try {
        const codexToml = `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["bun install"]\n[codex]\nname = "sandbox"\n`;
        writeFileSync(nodePath.join(box.repo, "biner.toml"), codexToml);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const envPath = nodePath.join(box.repo, CODEX_ENV_PATH);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["claude"]\n`
        );
        const refused = apply(box.repo, box.env);
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(refused.errors.join("\n")).toMatch(
            /no longer projects.*never auto-deleted/iu
          );
        }
        expect(readFileSync(envPath, "utf-8")).toContain("bun install");
        unlinkSync(envPath);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const key = stateKey(gatherRepoIdentity(box.repo));
        expect(loadState(key, box.env)?.files[CODEX_ENV_PATH]).toBeUndefined();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "retirement refuses a whole file changed after Biner emitted it",
    () => {
      const box = sandbox(true);
      try {
        const codexToml = `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["bun install"]\n[codex]\nname = "sandbox"\n`;
        writeFileSync(nodePath.join(box.repo, "biner.toml"), codexToml);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const envPath = nodePath.join(box.repo, CODEX_ENV_PATH);
        writeFileSync(
          envPath,
          readFileSync(envPath, "utf-8").replace(
            /^# generated by climb.*\n/u,
            "# foreign owner took over\n"
          )
        );
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["claude"]\n`
        );
        const checked = check(box.repo, box.env);
        expect(checked.ok).toBe(true);
        if (checked.ok) {
          expect(checked.value.report.refusals.join("\n")).toMatch(
            /changed since the last recorded emission/u
          );
        }
        expect(readFileSync(envPath, "utf-8")).toContain("foreign owner");
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
