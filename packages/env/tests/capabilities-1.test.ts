// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import type { PortableIntent } from "../src/capabilities";
import {
  CAPABILITY_FACTS,
  capability,
  resolveIntentCoverage,
} from "../src/capabilities";
import { TARGETS } from "../src/config/schema";
import type { Target } from "../src/config/schema";

describe("portable-intent capabilities", () => {
  test("records exactly one complete fact for every target x intent pair", () => {
    expect(CAPABILITY_FACTS).toHaveLength(TARGETS.length * 4);
    for (const target of TARGETS) {
      for (const intent of [
        "setup",
        "teardown",
        "share.copy",
        "share.link",
      ] satisfies PortableIntent[]) {
        const fact = capability(target, intent);
        expect(fact.target).toBe(target);
        expect(fact.intent).toBe(intent);
        expect(fact.lifecyclePath.length).toBeGreaterThan(0);
        expect(fact.platformBoundary.length).toBeGreaterThan(0);
        expect(fact.caveat.length).toBeGreaterThan(0);
        expect(fact.evidence.length).toBeGreaterThan(0);
      }
    }
  });
  test("preserves the material consumer boundaries", () => {
    expect(capability("claude", "setup").support).toBe("limited");
    expect(capability("claude", "setup").lifecyclePath).toBe(
      "startup-scoped SessionStart"
    );
    expect(capability("claude", "teardown").support).toBe("unsupported");
    expect(capability("bb", "setup").support).toBe("supported");
    expect(capability("bb", "setup").caveat).toContain("POSIX");
    expect(capability("bb", "teardown").support).toBe("unsupported");
    expect(capability("codex", "setup").platformBoundary).toContain(
      "ChatGPT desktop app managed"
    );
    expect(capability("codex", "teardown").support).toBe("observed");
    expect(capability("codex", "share.copy").caveat).toMatch(
      /ignored matches.*symlinks.*Ordering.*not documented/iu
    );
    expect(capability("cursor", "setup").support).toBe("supported");
    expect(capability("cursor", "setup").activatingSurface).toBe(
      ".cursor/worktrees.json"
    );
    expect(capability("cursor", "setup").platformBoundary).toBe(
      "Cursor-created local worktrees on macOS and Linux"
    );
    expect(capability("cursor", "setup").caveat).toContain(
      "setup-worktree-unix"
    );
    expect(capability("cursor", "setup").caveat).toContain(
      "Windows worktrees receive no compiled setup"
    );
    expect(capability("cursor", "teardown").support).toBe("unsupported");
    expect(capability("cursor", "share.copy").support).toBe("unsupported");
    expect(capability("cursor", "share.copy").caveat).toMatch(
      /No ignored-file copy surface/u
    );
    for (const target of [
      "codex",
      "bb",
      "cursor",
      "t3code",
    ] satisfies Target[]) {
      expect(capability(target, "share.link").support).toBe("unsupported");
    }
    expect(capability("t3code", "setup").support).toBe("limited");
    expect(capability("t3code", "setup").activatingSurface).toBe("t3.json");
    expect(capability("t3code", "teardown").support).toBe("limited");
    expect(capability("t3code", "teardown").activatingSurface).toBe("t3.json");
    expect(capability("t3code", "share.copy").support).toBe("unsupported");
  });
  test("freezes the exported table and every shared fact", () => {
    expect(Object.isFrozen(CAPABILITY_FACTS)).toBe(true);
    for (const fact of CAPABILITY_FACTS) {
      expect(Object.isFrozen(fact)).toBe(true);
    }
  });
  test("reports represented, partial, and unrepresented deterministically", () => {
    expect(resolveIntentCoverage(["codex"], "share.copy")).toBe("represented");
    expect(resolveIntentCoverage(["claude", "codex", "bb"], "share.copy")).toBe(
      "represented"
    );
    expect(resolveIntentCoverage(["claude", "codex"], "share.link")).toBe(
      "partial"
    );
    expect(resolveIntentCoverage(["codex", "bb"], "share.link")).toBe(
      "unrepresented"
    );
  });
});
