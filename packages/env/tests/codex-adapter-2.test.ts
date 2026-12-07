// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { isAppOwnedEnvironment } from "../src/adapters/codex";
import {
  APP_GALLIGAN,
  APP_SKILLSET,
} from "./support/codex-adapter";

describe("codex adapter — app-file recognition (golden fixtures)", () => {
  test("recognizes real app-generated files as app-owned", () => {
    expect(isAppOwnedEnvironment(APP_SKILLSET)).toBe(true);
    expect(isAppOwnedEnvironment(APP_GALLIGAN)).toBe(true);
  });
  test("unknown schema shapes are NOT app-owned (fail closed)", () => {
    expect(isAppOwnedEnvironment(`version = 2\nname = "x"\n`)).toBe(false);
    expect(
      isAppOwnedEnvironment(`version = 1\nname = "x"\nextra = true\n`)
    ).toBe(false);
    expect(
      isAppOwnedEnvironment(
        `version = 1\nname = "x"\n[setup]\nrun = ["not-script"]\n`
      )
    ).toBe(false);
    expect(isAppOwnedEnvironment("not toml [")).toBe(false);
    expect(isAppOwnedEnvironment(`version = 1\n`)).toBe(false);
    expect(isAppOwnedEnvironment(`version = 1\nname = "x"\n[setup]\n`)).toBe(
      false
    );
    expect(
      isAppOwnedEnvironment(
        `version = 1\nname = "x"\n[[actions]]\nname = "Run"\nicon = "run"\ncommand = 7\n`
      )
    ).toBe(false);
    expect(
      isAppOwnedEnvironment(
        `version = 1\nname = "x"\n[[actions]]\nname = "Run"\ncommand = "bun dev"\n`
      )
    ).toBe(false);
  });
});
