// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { parseBinerConfig } from "../src/config/schema";
import {
  compileProjection,
  planWrites,
} from "../src/emit/project";
import { hasProvenanceMarker } from "../src/emit/provenance";
import type { EmitterAdapter } from "../src/emit/types";
import {
  SAMPLE_TOML,
  fakeAdapter,
  unwrap,
} from "./support/emit";
import { scratchDir } from "./support/fixture";

describe("projection + write planning", () => {
  test("compileProjection is pure and deterministic across simulated fresh machines", () => {
    // Machine A: XDG state points at a populated dir; repo lives in one tmp.
    const config = unwrap(parseBinerConfig(SAMPLE_TOML));
    // affect projection bytes.
    // Machine B: XDG env removed entirely; different cwd/tmp. Neither may
    const stateDir = scratchDir("biner-xdg-");
    writeFileSync(
      nodePath.join(stateDir, "stale-state.json"),
      `{"poison": true}`
    );
    const savedXdg = process.env["XDG_STATE_HOME"];
    let projectionA: string;
    let projectionB: string;
    try {
      process.env["XDG_STATE_HOME"] = stateDir;
      projectionA = JSON.stringify(
        unwrap(compileProjection(config, [fakeAdapter], SAMPLE_TOML))
      );
      delete process.env["XDG_STATE_HOME"];
      projectionB = JSON.stringify(
        unwrap(compileProjection(config, [fakeAdapter], SAMPLE_TOML))
      );
    } finally {
      if (savedXdg === undefined) {
        delete process.env["XDG_STATE_HOME"];
      } else {
        process.env["XDG_STATE_HOME"] = savedXdg;
      }
      rmSync(stateDir, { force: true, recursive: true });
    }
    expect(projectionA).toBe(projectionB);
  });
  test("planWrites folds committed files in deterministically (shared-file layer)", () => {
    const config = unwrap(parseBinerConfig(SAMPLE_TOML));
    const projection = unwrap(
      compileProjection(config, [fakeAdapter], SAMPLE_TOML)
    );
    const committed = new Map<string, string>([
      [".fake/settings.json", `{\n  "foreign": "kept"\n}\n`],
    ]);
    const read = (path: string): string | null => committed.get(path) ?? null;
    const writesA = unwrap(planWrites(projection, read));
    const writesB = unwrap(planWrites(projection, read));
    expect(JSON.stringify(writesA)).toBe(JSON.stringify(writesB));
    const settings = writesA.find((w) => w.path === ".fake/settings.json");
    expect(settings?.content).toContain(`"foreign": "kept"`);
    expect(settings?.content).toContain(`"value": "bun install"`);
    expect(settings?.changed).toBe(true);
    const include = writesA.find((w) => w.path === ".fake-worktreeinclude");
    expect(include?.existing).toBe(null);
    expect(include?.content).toContain(".env");
    expect(hasProvenanceMarker(include?.content ?? "")).toBe(true);
  });
  test("unchanged files plan as changed: false (idempotent apply)", () => {
    const config = unwrap(parseBinerConfig(SAMPLE_TOML));
    const projection = unwrap(
      compileProjection(config, [fakeAdapter], SAMPLE_TOML)
    );
    const first = unwrap(planWrites(projection, () => null));
    const files = new Map(first.map((w) => [w.path, w.content]));
    const second = unwrap(planWrites(projection, (p) => files.get(p) ?? null));
    expect(second.every((w) => !w.changed)).toBe(true);
  });
  test("missing adapter for a selected target is an error", () => {
    const config = unwrap(
      parseBinerConfig(`version = 1\ntargets = ["codex"]\n`)
    );
    const result = compileProjection(config, [fakeAdapter], "x");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/no emitter adapter/u);
    }
  });
  test("two targets emitting the same path is an ownership conflict", () => {
    const config = unwrap(
      parseBinerConfig(`version = 1\ntargets = ["claude", "codex"]\n`)
    );
    const clone: EmitterAdapter = { ...fakeAdapter, target: "codex" };
    const result = compileProjection(config, [fakeAdapter, clone], "x");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/ownership conflict/u);
    }
  });
  test("one target emitting the same path twice is an ownership conflict", () => {
    const config = unwrap(parseBinerConfig(SAMPLE_TOML));
    const duplicate: EmitterAdapter = {
      plan: () => ({
        ok: true,
        value: [
          { content: "first", kind: "file", path: "duplicate" },
          { content: "second", kind: "file", path: "duplicate" },
        ],
      }),
      target: "claude",
    };
    const result = compileProjection(config, [duplicate], "x");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(
        /target:claude and target:claude both claim duplicate/u
      );
    }
  });
});
