// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { BB_SETUP_PATH } from "../src/adapters/bb";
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
    "bb target applies its native setup script and checks clean",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["bun install"]\n`
        );
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(true);
        if (applied.ok) {
          expect(applied.value.written).toEqual([BB_SETUP_PATH]);
        }
        expect(
          readFileSync(nodePath.join(box.repo, BB_SETUP_PATH), "utf-8")
        ).toContain("\n\nbun install\n");
        const checked = check(box.repo, box.env);
        expect(checked.ok && !checked.value.report.dirty).toBe(true);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "cursor target applies its native worktrees wiring and checks clean",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["bun install"]\n`
        );
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(true);
        if (applied.ok) {
          expect(applied.value.written).toEqual([".cursor/worktrees.json"]);
        }
        const written = readFileSync(
          nodePath.join(box.repo, ".cursor", "worktrees.json"),
          "utf-8"
        );
        expect(JSON.parse(written)).toMatchObject({
          "setup-worktree-unix": [expect.stringContaining("bun install")],
        });
        const checked = check(box.repo, box.env);
        expect(checked.ok && !checked.value.report.dirty).toBe(true);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "bb target refuses an unmanaged setup script without partial writes",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["bun install"]\n`
        );
        const foreign = "#!/usr/bin/env bash\n\nbun install\n";
        writeFileSync(nodePath.join(box.repo, BB_SETUP_PATH), foreign);
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(false);
        if (!applied.ok) {
          expect(applied.errors.join("\n")).toMatch(
            /\.bb-env-setup\.sh.*never replaces unmanaged/su
          );
        }
        expect(
          readFileSync(nodePath.join(box.repo, BB_SETUP_PATH), "utf-8")
        ).toBe(foreign);
        const key = stateKey(gatherRepoIdentity(box.repo));
        expect(loadState(key, box.env)).toBe(null);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "bb target updates a provenance-marked script after config drift",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["first"]\n`
        );
        expect(apply(box.repo, box.env).ok).toBe(true);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["second"]\n`
        );
        const updated = apply(box.repo, box.env);
        expect(updated.ok).toBe(true);
        if (updated.ok) {
          expect(updated.value.written).toEqual([BB_SETUP_PATH]);
        }
        expect(
          readFileSync(nodePath.join(box.repo, BB_SETUP_PATH), "utf-8")
        ).toContain("\n\nsecond\n");
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "removing the bb target requires manual script retirement",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["bun install"]\n`
        );
        expect(apply(box.repo, box.env).ok).toBe(true);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["codex"]\n`
        );
        const retired = apply(box.repo, box.env);
        expect(retired.ok).toBe(false);
        if (!retired.ok) {
          expect(retired.errors.join("\n")).toMatch(
            /\.bb-env-setup\.sh.*never auto-deleted/su
          );
        }
        expect(
          readFileSync(nodePath.join(box.repo, BB_SETUP_PATH), "utf-8")
        ).toContain("generated by climb");
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "greenfield: check reports dirty, apply writes, check turns clean",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        const before = check(box.repo, box.env);
        expect(before.ok && before.value.report.dirty).toBe(true);
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(true);
        if (applied.ok) {
          expect([...applied.value.written].toSorted()).toEqual(
            [
              CLAUDE_SETTINGS_PATH,
              CODEX_ENV_PATH,
              WORKTREEINCLUDE_PATH,
            ].toSorted()
          );
        }
        const after = check(box.repo, box.env);
        // apply is idempotent.
        expect(after.ok && !after.value.report.dirty).toBe(true);
        const again = apply(box.repo, box.env);
        expect(again.ok).toBe(true);
        if (again.ok) {
          expect(again.value.written).toEqual([]);
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
