// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { planWrites } from "../src/emit/project";
import { hasProvenanceMarker } from "../src/emit/provenance";
import { WORKTREEINCLUDE_PATH } from "../src/surfaces/worktreeinclude";
import {
  FULL_TOML,
  planFor,
  unwrap,
} from "./support/claude-adapter";

describe("claude adapter — .worktreeinclude", () => {
  test("compiles [share] copy with a provenance header", () => {
    const projection = planFor(FULL_TOML);
    const include = projection.surfaces.find(
      (s) => s.path === WORKTREEINCLUDE_PATH
    );
    expect(include?.kind).toBe("file");
    if (include?.kind !== "file") {
      throw new Error("unreachable");
    }
    expect(hasProvenanceMarker(include.content)).toBe(true);
    expect(include.content.endsWith("\n/.env\n/.envrc\n")).toBe(true);
  });
  test("no copy entries → no .worktreeinclude write when the file is absent", () => {
    const projection = planFor(
      `version = 1\ntargets = ["claude"]\n[share]\nlink = ["node_modules"]\n`
    );
    const writes = unwrap(planWrites(projection, () => null));
    expect(writes.some((write) => write.path === WORKTREEINCLUDE_PATH)).toBe(
      false
    );
  });
});
