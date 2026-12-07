// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { claudeAdapter } from "../src/adapters/claude";
import type { Target } from "../src/config/schema";
import {
  compileProjection,
  planWrites,
} from "../src/emit/project";
import {
  inputHash,
  provenanceLine,
} from "../src/emit/provenance";
import {
  SURFACE_COMPILERS,
  WORKTREEINCLUDE_PATH,
} from "../src/surfaces/worktreeinclude";
import {
  base,
  projection,
} from "./support/worktreeinclude-surface";

describe("worktreeinclude native surface", () => {
  test("every consumer alone activates the same compiler exactly once", () => {
    for (const targets of [
      ["claude"],
      ["codex"],
      ["bb"],
    ] satisfies Target[][]) {
      expect(
        projection(targets).surfaces.filter(
          (surface) => surface.path === WORKTREEINCLUDE_PATH
        )
      ).toHaveLength(1);
    }
  });
  test("all three consumers emit once independent of target order", () => {
    const forward = projection(["claude", "codex", "bb"]).surfaces.filter(
      (surface) => surface.path === WORKTREEINCLUDE_PATH
    );
    const reverse = projection(["bb", "codex", "claude"]).surfaces.filter(
      (surface) => surface.path === WORKTREEINCLUDE_PATH
    );
    expect(forward).toHaveLength(1);
    expect(JSON.stringify(forward)).toBe(JSON.stringify(reverse));
  });
  test("every remaining consumer prevents retirement", () => {
    for (const targets of [
      ["claude"],
      ["codex"],
      ["bb"],
    ] satisfies Target[][]) {
      expect(
        projection(targets).surfaces.find(
          (surface) => surface.path === WORKTREEINCLUDE_PATH
        )?.kind
      ).toBe("file");
    }
  });
  test("empty copy retires without a fresh write", () => {
    const config = { ...base, share: { copy: [], link: [] } };
    const result = compileProjection(
      config,
      [claudeAdapter],
      "source",
      SURFACE_COMPILERS
    );
    if (!result.ok) {
      throw new Error(result.errors.join("; "));
    }
    expect(result.value.surfaces[0]?.kind).toBe("retire-file");
    const writes = planWrites(result.value, () => null);
    expect(writes.ok && writes.value).toEqual([]);
  });
  test("preserves exact bytes and comment carry", () => {
    const [planned] = projection(["bb"]).surfaces;
    expect(planned?.kind).toBe("file");
    if (planned?.kind !== "file") {
      return;
    }
    expect(planned.content).toBe(
      `${provenanceLine("#", inputHash("source"))}\n/.env\n/.envrc\n`
    );
    const existing = planned.content.replace(
      "/.env\n/.envrc",
      "# env\n/.env\n\n/.envrc"
    );
    const writes = planWrites(projection(["bb"]), (path) =>
      path === WORKTREEINCLUDE_PATH ? existing : null
    );
    expect(writes.ok && writes.value[0]?.content).toBe(existing);
  });
});
