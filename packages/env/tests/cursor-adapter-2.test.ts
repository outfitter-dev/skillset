// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import nodePath from "node:path";

import { CURSOR_WORKTREES_PATH } from "../src/adapters/cursor";
import { planWrites } from "../src/emit/project";
import { classifyWrites, manifestAfterApply } from "../src/ownership/drift";
import { planFor, unwrap } from "./support/cursor-adapter";
import { scratchDir } from "./support/fixture";

describe("cursor adapter — .cursor/worktrees.json", () => {
  test("managed setup edits refuse while foreign keys and source changes remain safe", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["setup-a"]\n`;
    const original = planFor(source);
    const first = unwrap(planWrites(original, () => null));
    const emitted = JSON.parse(first[0]?.content ?? "{}") as Record<
      string,
      unknown
    >;
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        original.emitterFormatVersion,
        original.inputHash,
        first
      ),
    };
    const foreignEdit = `${JSON.stringify(
      { ...emitted, "setup-worktree-windows": ["setup-windows"] },
      null,
      2
    )}\n`;
    const next = planFor(source.replace("setup-a", "setup-b"));
    const safe = unwrap(planWrites(next, () => foreignEdit));
    expect(classifyWrites(safe, state).refusals).toEqual([]);
    expect(safe[0]?.content).toContain("setup-windows");

    const managedEdit = foreignEdit.replace("setup-a", "hand-edit");
    const refused = classifyWrites(
      unwrap(planWrites(next, () => managedEdit)),
      state
    );
    expect(refused.files[0]?.status.kind).toBe("refuse-foreign");
    expect(refused.refusals.join("\n")).toMatch(
      /managed part.*edited by hand/u
    );
  });
  test("a marker pasted into a user-owned key never grants ownership", () => {
    const projection = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["setup"]\n`
    );
    const foreign = `${JSON.stringify(
      {
        "setup-worktree-unix": ["pnpm i"],
        "setup-worktree-windows": [": biner-setup fmt-v2; pnpm i"],
      },
      null,
      2
    )}\n`;
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === CURSOR_WORKTREES_PATH ? foreign : null
      )
    );
    // The user's hand-written setup-worktree-unix must never be replaced
    const report = classifyWrites(writes, null);
    // because a marker string appears elsewhere in the file.

    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
  });
  test("the compiled command runs through a POSIX shell", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["printf ready > .ready"]\n`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const [command] = JSON.parse(surface.content)["setup-worktree-unix"];
    if (command === undefined) {
      throw new Error("expected compiled command");
    }
    const repo = scratchDir("biner-cursor-");
    try {
      const result = Bun.spawnSync(["sh", "-c", command], { cwd: repo });
      expect(result.exitCode).toBe(0);
      expect(readFileSync(nodePath.join(repo, ".ready"), "utf-8")).toBe(
        "ready"
      );
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
  test("setup failure propagates through the compiled command", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["exit 23"]\n`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const [command] = JSON.parse(surface.content)["setup-worktree-unix"];
    if (command === undefined) {
      throw new Error("expected compiled command");
    }
    const repo = scratchDir("biner-cursor-");
    try {
      const result = Bun.spawnSync(["sh", "-c", command], { cwd: repo });
      expect(result.exitCode).toBe(23);
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
});
