// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
import {
  APP_ENV,
  SELF_TOML,
  sandbox,
} from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

describeWithGit("check / apply", () => {
  test(
    "check without biner.toml errors with guidance",
    () => {
      const box = sandbox();
      try {
        const result = check(box.repo, box.env);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.join(",")).toMatch(
            /no environment declaration/u
          );
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "editing a managed value makes check dirty with a focused report",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        // Simulate a config change (the managed setup command).
        expect(apply(box.repo, box.env).ok).toBe(true);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          SELF_TOML.replace("bun install", "bun ci")
        );
        const result = check(box.repo, box.env);
        expect(result.ok).toBe(true);
        if (result.ok) {
          // The input hash rides in every provenance marker, so a config edit
          expect(result.value.report.dirty).toBe(true);
          // dirties all managed surfaces; each individual diff stays focused.
          const changed = result.value.report.files.filter(
            (f) => f.status.kind !== "unchanged"
          );
          expect(changed.map((f) => f.path).toSorted()).toEqual(
            [
              CLAUDE_SETTINGS_PATH,
              CODEX_ENV_PATH,
              WORKTREEINCLUDE_PATH,
            ].toSorted()
          );
          const settings = result.value.writes.find(
            (w) => w.path === CLAUDE_SETTINGS_PATH
          );
          expect(settings?.content).toContain("bun ci");
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "unrelated foreign key edits in settings.json are not drift",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const settingsPath = nodePath.join(box.repo, CLAUDE_SETTINGS_PATH);
        const parsed = JSON.parse(readFileSync(settingsPath, "utf-8"));
        parsed.model = "opus";
        writeFileSync(settingsPath, `${JSON.stringify(parsed, null, 2)}\n`);
        const result = check(box.repo, box.env);
        expect(result.ok).toBe(true);
        // The managed fields still match, so the foreign-key edit is NOT
        if (result.ok) {
          // drift — the file classifies as unchanged (scenario 3).
          const settings = result.value.report.files.find(
            (f) => f.path === CLAUDE_SETTINGS_PATH
          );
          expect(settings?.status.kind).toBe("unchanged");
          const write = result.value.writes.find(
            (w) => w.path === CLAUDE_SETTINGS_PATH
          );
          expect(JSON.parse(write?.content ?? "{}").model).toBe("opus");
          expect(result.value.report.dirty).toBe(false);
        }
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "app-owned codex environment is respected by apply",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        mkdirSync(nodePath.join(box.repo, ".codex", "environments"), {
          recursive: true,
        });
        writeFileSync(nodePath.join(box.repo, CODEX_ENV_PATH), APP_ENV);
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(true);
        if (applied.ok) {
          expect(applied.value.respected).toEqual([CODEX_ENV_PATH]);
          expect([...applied.value.written].toSorted()).toEqual(
            [CLAUDE_SETTINGS_PATH, WORKTREEINCLUDE_PATH].toSorted()
          );
          // Byte-for-byte untouched.
        }
        expect(
          readFileSync(nodePath.join(box.repo, CODEX_ENV_PATH), "utf-8")
        ).toBe(APP_ENV);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "ambiguous foreign file refuses apply and leaves everything unwritten",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        writeFileSync(
          nodePath.join(box.repo, WORKTREEINCLUDE_PATH),
          "# hand-rolled\n.env\n"
        );
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(false);
        if (!applied.ok) {
          expect(applied.errors.join(",")).toMatch(/never replaces unmanaged/u);
          // Nothing else got written either (refusal is total).
        }
        expect(() =>
          readFileSync(nodePath.join(box.repo, CLAUDE_SETTINGS_PATH))
        ).toThrow();
        const key = stateKey(gatherRepoIdentity(box.repo));
        expect(loadState(key, box.env)).toBe(null);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "a later unreadable output path prevents every earlier write",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        writeFileSync(
          nodePath.join(box.repo, ".claude"),
          "blocks settings directory\n"
        );
        const applied = apply(box.repo, box.env);
        expect(applied.ok).toBe(false);
        if (!applied.ok) {
          expect(applied.errors.join("\n")).toMatch(
            /\.claude\/settings\.json: read failed/u
          );
        }
        expect(() =>
          readFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH))
        ).toThrow();
        expect(() =>
          readFileSync(nodePath.join(box.repo, CODEX_ENV_PATH))
        ).toThrow();
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
