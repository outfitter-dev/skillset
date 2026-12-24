// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { parseBinerConfig } from "../src/config/schema";
import { expectErrors } from "./support/config";

describe("biner.toml authoring schema", () => {
  test("accepts the spec's example config", () => {
    const result = parseBinerConfig(`
version = 1
targets = ["claude", "codex"]

[setup]
run = ["bun install", "bun run build"]

[teardown]
run = ["rm -rf .turbo dist"]

[share]
copy = ["/.env", "/.envrc"]
link = ["node_modules"]

[claude]
mode = "native"
`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targets).toEqual(["claude", "codex"]);
      expect(result.value.setup.run).toEqual(["bun install", "bun run build"]);
      expect(result.value.share.copy).toEqual(["/.env", "/.envrc"]);
      expect(result.value.share.link).toEqual(["node_modules"]);
      expect(result.value.claude.mode).toBe("native");
    }
  });
  test("accepts per-OS setup tables", () => {
    const result = parseBinerConfig(`
version = 1
targets = ["codex"]
[setup]
run = ["bun install"]
[setup.macos]
run = ["brew bundle"]
`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.setup.macos?.run).toEqual(["brew bundle"]);
    }
  });
  test("accepts bb as an explicit target without a bb-specific table", () => {
    const result = parseBinerConfig(
      `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["bun install"]\n`
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targets).toEqual(["bb"]);
    }
    expectErrors(
      parseBinerConfig(`version = 1\ntargets = ["bb"]\n[bb]\nmode = "x"\n`),
      /unrecognized key.*bb/iu
    );
  });
  test.each(["bb", "codex"])("accepts %s-only share.copy", (target) => {
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["${target}"]\n[share]\ncopy = ["/.env"]\n`
      ).ok
    ).toBe(true);
  });
  test.each(["bb", "codex"])(
    "refuses %s-only share.link with consumer-specific guidance",
    (target) => {
      expectErrors(
        parseBinerConfig(
          `version = 1\ntargets = ["${target}"]\n[share]\nlink = ["node_modules"]\n`
        ),
        new RegExp(
          `selected consumers \\(${target}\\).*no.*share-by-link.*select claude`,
          "iu"
        )
      );
    }
  );
  test("allows mixed share.link when Claude represents the intent", () => {
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["codex", "claude", "bb"]\n[share]\nlink = ["node_modules"]\n`
      ).ok
    ).toBe(true);
  });
  test("defaults are applied: empty setup/teardown/share, native claude mode", () => {
    const result = parseBinerConfig(`version = 1\ntargets = ["claude"]\n`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.setup.run).toEqual([]);
      expect(result.value.teardown.run).toEqual([]);
      expect(result.value.share).toEqual({ copy: [], link: [] });
      expect(result.value.claude.mode).toBe("native");
    }
  });
  test("rejects invalid TOML", () => {
    expectErrors(parseBinerConfig("version = ["), /not valid TOML/u);
  });
  test("rejects missing or wrong version", () => {
    expectErrors(parseBinerConfig(`targets = ["claude"]\n`), /version/u);
    expectErrors(
      parseBinerConfig(`version = 2\ntargets = ["claude"]\n`),
      /version.*must be 1/u
    );
  });
  test("rejects empty targets — harness detection never decides", () => {
    expectErrors(
      parseBinerConfig(`version = 1\ntargets = []\n`),
      /at least one target/u
    );
  });
  test("rejects unknown targets", () => {
    expectErrors(
      parseBinerConfig(`version = 1\ntargets = ["emacs"]\n`),
      /targets/u
    );
  });
  test("rejects duplicate targets", () => {
    expectErrors(
      parseBinerConfig(`version = 1\ntargets = ["claude", "claude"]\n`),
      /duplicate/u
    );
  });
  test("rejects unknown top-level keys (strict schema)", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[worktrees]\ndir = "x"\n`
      ),
      /worktrees/u
    );
  });
  test("rejects unknown keys inside tables", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[setup]\nscript = "x"\n`
      ),
      /setup/u
    );
  });
  test("rejects claude custom mode with a phase-3 message", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[claude]\nmode = "custom"\n`
      ),
      /phase 3/u
    );
  });
  test("rejects traversal and absolute paths in share.link", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["../outside"]\n`
      ),
      /traverse/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["/abs"]\n`
      ),
      /absolute/u
    );
  });
  test("rejects a leading ./ in share.copy and shows the pattern that works", () => {
    for (const [pattern, corrected] of [
      ["./.env.local", "/.env.local"],
      ["./config/*.local", "/config/*.local"],
      ["!./.env.example", "!/.env.example"],
    ]) {
      const result = parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["${pattern}"]\n`
      );
      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.errors.join("\n")).toContain(
        `use "${corrected}"`
      );
    }
    for (const pattern of [".env.local", "/.env.local", ".config/x"]) {
      expect(
        parseBinerConfig(
          `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["${pattern}"]\n`
        ).ok
      ).toBe(true);
    }
  });
  test("rejects traversal in share.copy patterns", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["../.env"]\n`
      ),
      /traverse/u
    );
  });
});
