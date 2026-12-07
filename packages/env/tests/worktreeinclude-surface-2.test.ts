// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { compileProjection } from "../src/emit/project";
import type {
  EmitterAdapter,
  NativeSurfaceCompiler,
} from "../src/emit/types";
import { worktreeincludeSurface } from "../src/surfaces/worktreeinclude";
import { base } from "./support/worktreeinclude-surface";

const compiler = (id: string, path: string): NativeSurfaceCompiler => ({
  id,
  plan: () => ({ ok: true, value: [{ content: id, kind: "file", path }] }),
  retire: () => [],
});
describe("projection ownership collisions", () => {
  const target: EmitterAdapter = {
    plan: () => ({ ok: true, value: [] }),
    target: "claude",
  };
  test("rejects duplicate registered surface IDs", () => {
    const result = compileProjection(
      { ...base, targets: ["claude"] },
      [{ ...target, activates: ["worktreeinclude"] }],
      "x",
      [worktreeincludeSurface, worktreeincludeSurface]
    );
    expect(!result.ok && result.errors.join(",")).toMatch(
      /surface:worktreeinclude is registered more than once/u
    );
  });
  test("rejects unknown activation before any surface can retire", () => {
    let retired = false;
    const registered: NativeSurfaceCompiler = {
      id: "known",
      plan: () => ({ ok: true, value: [] }),
      retire: () => {
        retired = true;
        return [{ kind: "retire-file", path: "must-not-retire" }];
      },
    };
    const result = compileProjection(
      base,
      [{ ...target, activates: ["typo"] }],
      "x",
      [registered]
    );
    expect(!result.ok && result.errors).toEqual([
      "target:claude activates unregistered surface:typo — refusing projection",
    ]);
    expect(retired).toBe(false);
  });
  test("rejects distinct surfaces claiming one path", () => {
    const result = compileProjection(
      base,
      [{ ...target, activates: ["one", "two"] }],
      "x",
      [compiler("one", "same"), compiler("two", "same")]
    );
    expect(!result.ok && result.errors.join(",")).toMatch(
      /surface:one and surface:two both claim same/u
    );
  });
  test("rejects surface and target claiming one path", () => {
    const result = compileProjection(
      base,
      [
        {
          ...target,
          activates: ["one"],
          plan: () => ({
            ok: true,
            value: [{ content: "t", kind: "file", path: "same" }],
          }),
        },
      ],
      "x",
      [compiler("one", "same")]
    );
    expect(!result.ok && result.errors.join(",")).toMatch(
      /surface:one and target:claude both claim same/u
    );
  });
});
