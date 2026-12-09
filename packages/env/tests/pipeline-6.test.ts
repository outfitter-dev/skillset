// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { BB_SETUP_PATH } from "../src/adapters/bb";
import { CODEX_ENV_PATH } from "../src/adapters/codex";
import { discoverSurfaces } from "../src/discovery";
import { init } from "../src/pipeline";
import { WORKTREEINCLUDE_PATH } from "../src/surfaces/worktreeinclude";
import { APP_ENV, sandbox } from "./support/pipeline";

describe("init", () => {
  test("refuses without explicit targets", () => {
    const box = sandbox();
    try {
      const result = init(box.repo, box.env, { adopt: false, targets: [] });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join(",")).toMatch(/explicit target selection/u);
        expect(result.errors.join(",")).toContain(
          "--targets claude,codex,bb,cursor"
        );
      }
    } finally {
      box.cleanup();
    }
  });
  test("greenfield init writes biner.toml only", () => {
    const box = sandbox();
    try {
      const result = init(box.repo, box.env, {
        adopt: false,
        codexName: "fresh",
        targets: ["claude", "codex"],
      });
      expect(result.ok).toBe(true);
      const written = readFileSync(
        nodePath.join(box.repo, "biner.toml"),
        "utf-8"
      );
      expect(written).toContain(`targets = ["claude", "codex"]`);
      // init never touches native surfaces.
      expect(written).toContain(`name = "fresh"`);
      expect(() =>
        readFileSync(nodePath.join(box.repo, CODEX_ENV_PATH))
      ).toThrow();
    } finally {
      box.cleanup();
    }
  });
  test("discovery classifies observed surfaces and hints consumers, never deciding", () => {
    const box = sandbox();
    try {
      mkdirSync(nodePath.join(box.repo, ".codex", "environments"), {
        recursive: true,
      });
      writeFileSync(nodePath.join(box.repo, CODEX_ENV_PATH), APP_ENV);
      const discovered = discoverSurfaces(box.repo);
      const codexSurface = discovered.surfaces.find(
        (s) => s.id === "codex-environment"
      );
      expect(codexSurface?.observed).toBe(true);
      expect(codexSurface?.shape).toBe("app-owned");
      expect(codexSurface?.possibleConsumers.map((c) => c.target)).toEqual([
        "codex",
      ]);
      expect(discovered.codexAppOwned).toBe(true);
    } finally {
      box.cleanup();
    }
  });
  test("discovery recognizes bb's native setup script", () => {
    const box = sandbox();
    try {
      writeFileSync(
        nodePath.join(box.repo, BB_SETUP_PATH),
        "#!/usr/bin/env bash\n"
      );
      const discovered = discoverSurfaces(box.repo);
      expect(discovered.bbSetup).toBe("#!/usr/bin/env bash\n");
      const bbSurface = discovered.surfaces.find((s) => s.id === "bb-setup");
      expect(bbSurface?.observed).toBe(true);
      expect(bbSurface?.shape).toBe("unmanaged");
      expect(bbSurface?.possibleConsumers.map((c) => c.target)).toEqual(["bb"]);
    } finally {
      box.cleanup();
    }
  });
  test("discovery observes .cursor/worktrees.json with cursor as possible consumer", () => {
    const box = sandbox();
    try {
      mkdirSync(nodePath.join(box.repo, ".cursor"), { recursive: true });
      writeFileSync(
        nodePath.join(box.repo, ".cursor", "worktrees.json"),
        `{ "setup-worktree": ["bun install"] }\n`
      );
      const discovered = discoverSurfaces(box.repo);
      const cursorSurface = discovered.surfaces.find(
        (s) => s.id === "cursor-worktrees"
      );
      expect(cursorSurface?.observed).toBe(true);
      expect(cursorSurface?.shape).toBe("unmanaged");
      expect(cursorSurface?.possibleConsumers.map((c) => c.target)).toEqual([
        "cursor",
      ]);
    } finally {
      box.cleanup();
    }
  });
  test("discovering .worktreeinclude does not uniquely assert Claude", () => {
    const box = sandbox();
    try {
      writeFileSync(nodePath.join(box.repo, WORKTREEINCLUDE_PATH), ".env\n");
      const discovered = discoverSurfaces(box.repo);
      const shared = discovered.surfaces.find(
        (s) => s.id === "worktreeinclude"
      );
      expect(shared?.observed).toBe(true);
      // All three documented consumers appear as hints; none is selected.
      expect(shared?.shape).toBe("unmanaged");
      // Codex is hinted ONLY for Desktop app-managed local worktrees.
      expect(shared?.possibleConsumers.map((c) => c.target).toSorted()).toEqual(
        ["bb", "claude", "codex"]
      );
      expect(
        shared?.possibleConsumers.find((c) => c.target === "codex")
          ?.lifecycleScope
      ).toMatch(/desktop app managed local worktrees only/iu);
    } finally {
      box.cleanup();
    }
  });
  test("adoption imports an app-owned codex environment losslessly", () => {
    const box = sandbox();
    try {
      mkdirSync(nodePath.join(box.repo, ".codex", "environments"), {
        recursive: true,
      });
      writeFileSync(nodePath.join(box.repo, CODEX_ENV_PATH), APP_ENV);
      const result = init(box.repo, box.env, {
        adopt: true,
        targets: ["codex"],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.adopted).toEqual([CODEX_ENV_PATH]);
        expect(result.value.binerToml).toContain(
          `run = ["./scripts/bootstrap.sh codex"]`
        );
        expect(result.value.binerToml).toContain(`name = "skillset"`);
        // The app file itself is untouched by init.
      }
      expect(
        readFileSync(nodePath.join(box.repo, CODEX_ENV_PATH), "utf-8")
      ).toBe(APP_ENV);
    } finally {
      box.cleanup();
    }
  });
  test("adoption refuses an existing bb setup script before writing", () => {
    const box = sandbox();
    try {
      const script = "#!/usr/bin/env bash\ncustom setup\n";
      writeFileSync(nodePath.join(box.repo, BB_SETUP_PATH), script);
      const result = init(box.repo, box.env, {
        adopt: true,
        targets: ["bb"],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join("\n")).toMatch(
          /\.bb-env-setup\.sh.*cannot prove a lossless import.*refusing without writing/u
        );
      }
      expect(
        readFileSync(nodePath.join(box.repo, BB_SETUP_PATH), "utf-8")
      ).toBe(script);
      expect(() =>
        readFileSync(nodePath.join(box.repo, "biner.toml"))
      ).toThrow();
    } finally {
      box.cleanup();
    }
  });
});
