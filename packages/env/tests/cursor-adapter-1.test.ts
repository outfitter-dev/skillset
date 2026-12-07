// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  CURSOR_WORKTREES_PATH,
  cursorAdapter,
} from "../src/adapters/cursor";
import { parseBinerConfig } from "../src/config/schema";
import {
  compileProjection,
  planWrites,
} from "../src/emit/project";
import { EMITTER_FORMAT_VERSION } from "../src/emit/types";
import { classifyWrites } from "../src/ownership/drift";
import {
  isolatedSurfaceRegistry,
  planFor,
  unwrap,
} from "./support/cursor-adapter";

describe("cursor adapter — .cursor/worktrees.json", () => {
  test("compiles one setup command to deterministic worktrees.json bytes", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["bun install --frozen-lockfile"]\n`;
    const projection = planFor(source);
    const surface = projection.surfaces.find(
      (candidate) => candidate.path === CURSOR_WORKTREES_PATH
    );
    expect(surface?.kind).toBe("file");
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    expect(surface.content).toBe(
      `${JSON.stringify(
        {
          "setup-worktree-unix": [
            `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; bun install --frozen-lockfile`,
          ],
        },
        null,
        2
      )}\n`
    );
    expect(JSON.parse(surface.content)).toMatchObject({
      "setup-worktree-unix": [expect.stringContaining("bun install")],
    });
  });
  test("compiles macOS and Linux variants through the shared POSIX switch", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["default"]\n[setup.macos]\nrun = ["mac"]\n[setup.linux]\nrun = ["linux"]\n`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const commands = JSON.parse(surface.content)["setup-worktree-unix"];
    expect(commands).toHaveLength(1);
    expect(commands?.[0]).toContain(
      `case "$(uname -s)" in Darwin) {\n:\nmac\n} ;; Linux) {\n:\nlinux\n} ;; *) {\n:\ndefault\n} ;; esac`
    );
  });
  test("refuses Windows setup because the composition is POSIX-only", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup.windows]\nrun = ["setup.ps1"]\n`;
    const config = unwrap(parseBinerConfig(source));
    const result = compileProjection(
      config,
      [cursorAdapter],
      source,
      isolatedSurfaceRegistry
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(
        /cursor setup.*windows.*no verified native representation/u
      );
    }
  });
  test("empty setup retires the file instead of creating one", () => {
    const projection = planFor(`version = 1\ntargets = ["cursor"]\n`);
    expect(projection.surfaces).toEqual([
      expect.objectContaining({
        kind: "retire-file",
        path: CURSOR_WORKTREES_PATH,
      }),
    ]);
  });
  test("does not compile teardown into cursor's setup-only lifecycle", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["setup"]\n[teardown]\nrun = ["teardown"]\n`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    expect(surface.content).toContain("setup");
    expect(surface.content).not.toContain("teardown");
  });
  test("unmarked worktrees.json with equivalent commands refuses", () => {
    const source = `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["setup"]\n`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const unmarked = `${JSON.stringify({ "setup-worktree-unix": ["setup"] }, null, 2)}\n`;
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === CURSOR_WORKTREES_PATH ? unmarked : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "refuse-foreign"
    );
  });
  test("the in-band marker proves managed updates without local history", () => {
    const first = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["first"]\n`
    );
    const [firstSurface] = first.surfaces;
    if (firstSurface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const second = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["second"]\n`
    );
    const writes = unwrap(
      planWrites(second, (path) =>
        path === CURSOR_WORKTREES_PATH ? firstSurface.content : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "provenance-marker",
    });
  });
  test("managed rewrites carry user-added foreign keys losslessly", () => {
    const first = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["first"]\n`
    );
    const [firstSurface] = first.surfaces;
    if (firstSurface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const withForeign = `${JSON.stringify(
      {
        ...JSON.parse(firstSurface.content),
        "setup-worktree-windows": ["powershell ./setup.ps1"],
      },
      null,
      2
    )}\n`;
    const second = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["second"]\n`
    );
    const writes = unwrap(
      planWrites(second, (path) =>
        path === CURSOR_WORKTREES_PATH ? withForeign : null
      )
    );
    const [write] = writes;
    if (write === undefined) {
      throw new Error("expected resolved write");
    }
    const merged = JSON.parse(write.content);
    expect(merged["setup-worktree-windows"]).toEqual([
      "powershell ./setup.ps1",
    ]);
    expect(String(merged["setup-worktree-unix"])).toContain("second");
    expect(classifyWrites(writes, null).files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "provenance-marker",
    });
  });
  test("an unparseable worktrees.json is a per-file refusal, not a compile error", () => {
    // JSONC-style comments are common in .cursor files; ownership cannot be
    const projection = planFor(
      `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["setup"]\n`
    );
    // this one path while the rest of the compile stays inspectable.
    // proven for bytes biner cannot parse, so the ownership layer refuses
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === CURSOR_WORKTREES_PATH
          ? `// hand-authored\n{ "setup-worktree": ["bun install"] }\n`
          : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "refuse-foreign"
    );
  });
});
