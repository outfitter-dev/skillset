// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { parseBinerConfig } from "../src/config/schema";
import { expectErrors } from "./support/config";

describe("biner.toml authoring schema", () => {
  test("rejects copy patterns that gitignore would reinterpret as syntax", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/foo "]\nlink = ["cache/foo"]\n`
      ),
      /trailing spaces/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = [".git "]\n`
      ),
      /trailing spaces/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["# not a pattern"]\n`
      ),
      /gitignore comment/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[z-a].txt"]\nlink = ["cache/z.txt"]\n`
      ),
      /descending character range z-a/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[9-0].txt"]\n`
      ),
      /descending character range 9-0/u
    );
  });
  test("rejects case-insensitive collisions in share.link", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["Node_Modules", "node_modules"]\n`
      ),
      /collision/u
    );
  });
  test("rejects a path declared in both copy and link", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["shared"]\nlink = ["shared"]\n`
      ),
      /both copy and link/u
    );
  });
  test("copy/link overlap check survives ./ prefix and case spelling", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["./shared"]\nlink = ["shared"]\n`
      ),
      /both copy and link/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["Shared"]\nlink = ["shared"]\n`
      ),
      /both copy and link/u
    );
  });
  test("rejects ancestor and descendant overlap across copy and link", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["shared"]\nlink = ["shared/cache"]\n`
      ),
      /overlaps.*both copy and link/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["shared/cache"]\nlink = ["shared"]\n`
      ),
      /overlaps.*both copy and link/u
    );
  });
  test("rejects glob/link and nested-link overlaps", () => {
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/**"]\nlink = ["cache"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["cache", "cache/token"]\n`
      ),
      /nested link destinations/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/**"]\nlink = ["Cache/token"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/**"]\nlink = ["cache/[foo]"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/*"]\nlink = ["cache/[foo]"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\nlink = ["cache/[foo]", "cache/[foo]/nested"]\n`
      ),
      /nested link destinations/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["config/**"]\nlink = ["cache"]\n`
      ).ok
    ).toBe(true);
  });
  test("allows anchored and segment-constrained globs disjoint from links", () => {
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["/.env*"]\nlink = ["node_modules"]\n`
      ).ok
    ).toBe(true);
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/*.txt"]\nlink = ["cache/assets"]\n`
      ).ok
    ).toBe(true);
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/*.txt"]\nlink = ["cache/data.txt"]\n`
      ),
      /overlaps copy pattern/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[ab].txt"]\nlink = ["cache/c.txt"]\n`
      ).ok
    ).toBe(true);
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[ab].txt"]\nlink = ["cache/a.txt"]\n`
      ),
      /overlaps copy pattern/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[]a].txt"]\nlink = ["cache/c.txt"]\n`
      ).ok
    ).toBe(true);
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[]a].txt"]\nlink = ["cache/].txt"]\n`
      ),
      /overlaps copy pattern/u
    );
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[[:digit:]].txt"]\nlink = ["cache/1.txt"]\n`
      ),
      /overlaps copy pattern/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[[:digit:]].txt"]\nlink = ["cache/a.txt"]\n`
      ).ok
    ).toBe(true);
    expectErrors(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[![:digit:]].txt"]\nlink = ["cache/a.txt"]\n`
      ),
      /overlaps copy pattern/u
    );
    expect(
      parseBinerConfig(
        `version = 1\ntargets = ["claude"]\n[share]\ncopy = ["cache/[![:digit:]].txt"]\nlink = ["cache/1.txt"]\n`
      ).ok
    ).toBe(true);
  });
});
