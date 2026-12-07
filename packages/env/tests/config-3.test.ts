// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { parseBinerConfig } from "../src/config/schema";
import { expectErrors } from "./support/config";

describe("biner.toml authoring schema", () => {
  test("slashless copy names require anchoring when links are present", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache"]\nlink = ["node_modules"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = [".env"]\nlink = ["node_modules"]\n`
      ),
      /overlaps copy pattern/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["/.env"]\nlink = ["node_modules"]\n`
      ).ok
    ).toBe(true);
  });
  test("resolves copy and link independently", () => {
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["bb"]\n[share]\ncopy = [".env"]\n`
      ).ok
    ).toBe(true);
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["codex"]\n[share]\ncopy = [".env"]\n`
      ).ok
    ).toBe(true);
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["codex"]\n[share]\nlink = ["node_modules"]\n`
      ),
      /selected consumers \(codex\).*share-by-link.*select claude/iu
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude", "codex"]\n[share]\ncopy = ["/.env"]\nlink = ["node_modules"]\n`
      ).ok
    ).toBe(true);
  });
  test("rejects duplicate link entries after normalization", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["node_modules/", "node_modules"]\n`
      ),
      /duplicate entry/u
    );
  });
  test("rejects .git anywhere in copy patterns and nested in link paths", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = [".git/config"]\n`
      ),
      /\.git/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["sub/.git/hooks"]\n`
      ),
      /\.git/u
    );
  });
});
