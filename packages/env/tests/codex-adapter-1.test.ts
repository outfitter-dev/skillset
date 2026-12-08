// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  CODEX_ENV_PATH,
  codexAdapter,
} from "../src/adapters/codex";
import { parseBinerConfig } from "../src/config/schema";
import {
  compileProjection,
  planWrites,
} from "../src/emit/project";
import { hasProvenanceMarker } from "../src/emit/provenance";
import { classifyWrites } from "../src/ownership/drift";
import {
  APP_SKILLSET,
  FULL_TOML,
  isolatedSurfaceRegistry,
  planFor,
  unwrap,
} from "./support/codex-adapter";

describe("codex adapter — emission", () => {
  test("emits the app-schema shape with provenance, setup, and cleanup", () => {
    const projection = planFor(FULL_TOML);
    const env = projection.surfaces.find((s) => s.path === CODEX_ENV_PATH);
    expect(env?.kind).toBe("file");
    if (env?.kind !== "file") {
      throw new Error("unreachable");
    }
    expect(hasProvenanceMarker(env.content)).toBe(true);
    const parsed = Bun.TOML.parse(env.content);
    expect(parsed).toMatchObject({ version: 1 });
    expect(parsed).toMatchObject({ name: "biner" });
    expect(parsed).toMatchObject({
      setup: {
        script:
          '{\n:\nbun install\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{\n:\nbun run build\n}',
      },
    });
    expect(parsed).toMatchObject({ cleanup: { script: "rm -rf .turbo dist" } });
  });
  test("golden bytes are deterministic", () => {
    const a = planFor(FULL_TOML);
    const b = planFor(FULL_TOML);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  test("no cleanup section when teardown is empty", () => {
    const projection = planFor(
      `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["bun install"]\n[codex]\nname = "x"\n`
    );
    const [env] = projection.surfaces;
    if (env?.kind !== "file") {
      throw new Error("expected file surface");
    }
    expect(env.content).not.toContain("[cleanup]");
  });
  test("nothing to manage → no write and an untouched app file is respected", () => {
    const projection = planFor(`version = 1\ntargets = ["codex"]\n`);
    expect(unwrap(planWrites(projection, () => null))).toEqual([]);
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === CODEX_ENV_PATH ? APP_SKILLSET : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "respect-foreign"
    );
  });
  test("missing [codex] name refuses with an actionable message", () => {
    const config = unwrap(
      parseBinerConfig(
        `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["x"]\n`
      )
    );
    const result = compileProjection(
      config,
      [codexAdapter],
      "src",
      isolatedSurfaceRegistry
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/\[codex\][\s\S]*name/u);
    }
  });
  test("commands with quotes survive TOML round-trip", () => {
    const projection = planFor(
      `version = 1\ntargets = ["codex"]\n[setup]\nrun = ['echo "hi there"']\n[codex]\nname = "q"\n`
    );
    const [env] = projection.surfaces;
    if (env?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const parsed = Bun.TOML.parse(env.content);
    expect(parsed).toMatchObject({ setup: { script: `echo "hi there"` } });
  });
  test("DEL control character in a command is escaped (emitted TOML stays valid)", () => {
    // The authored biner.toml uses the TOML \\u007F escape (a raw DEL in the
    const del = String.fromCodePoint(127);
    // source is itself invalid TOML); the parsed command contains real DEL.

    const projection = planFor(
      `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["echo a\\u007Fb"]\n[codex]\nname = "d"\n`
    );
    const [env] = projection.surfaces;
    if (env?.kind !== "file") {
      throw new Error("expected file surface");
    }
    expect(env.content.includes(del)).toBe(false);
    expect(env.content).toContain("\\u007F");
  });
  test("per-OS windows table refuses for codex", () => {
    const config = unwrap(
      parseBinerConfig(
        `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["x"]\n[setup.windows]\nrun = ["y"]\n[codex]\nname = "w"\n`
      )
    );
    const result = compileProjection(
      config,
      [codexAdapter],
      "src",
      isolatedSurfaceRegistry
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(/windows.*no verified native/u);
    }
  });
});
