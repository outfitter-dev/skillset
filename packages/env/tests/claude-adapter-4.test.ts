// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { composeSetupCommand } from "../src/adapters/claude";
import { unwrap } from "./support/claude-adapter";

describe("claude adapter — per-OS setup", () => {
  test("macos/linux variants compile to a uname switch, variant overrides default", () => {
    const command = unwrap(
      composeSetupCommand({
        macos: { run: ["brew bundle", "bun install"] },
        run: ["bun install"],
      })
    );
    expect(command).toBe(
      `case "$(uname -s)" in Darwin) {\n:\nbrew bundle\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{\n:\nbun install\n} ;; Linux) {\n:\nbun install\n} ;; *) {\n:\nbun install\n} ;; esac`
    );
  });
  test("windows setup table refuses for claude with a clear message", () => {
    const result = composeSetupCommand({ run: ["x"], windows: { run: ["y"] } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(
        /setup\.windows.*no verified native/u
      );
    }
  });
  test("no setup → null command → no hook entry", () => {
    expect(unwrap(composeSetupCommand({ run: [] }))).toBe(null);
  });
  test("standalone background commands remain valid when composed", () => {
    const result = composeSetupCommand({
      run: ["sleep 0 &", "echo ready"],
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.value !== null) {
      expect(result.value).toContain(
        'sleep 0 &\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{'
      );
      expect(Bun.spawnSync(["sh", "-n", "-c", result.value]).exitCode).toBe(0);
    }
  });
});
