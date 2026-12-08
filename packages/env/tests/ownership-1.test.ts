// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { normalizeRemoteUrl } from "../src/ownership/identity";

describe("remote normalization", () => {
  test("unifies scp, https, and ssh forms", () => {
    expect(normalizeRemoteUrl("git@github.com:outfitter-dev/biner.git")).toBe(
      "github.com/outfitter-dev/biner"
    );
    expect(
      normalizeRemoteUrl("https://github.com/outfitter-dev/biner.git")
    ).toBe("github.com/outfitter-dev/biner");
    expect(
      normalizeRemoteUrl("ssh://git@GitHub.com:2222/outfitter-dev/biner/")
    ).toBe("github.com/outfitter-dev/biner");
  });
  test("local path remotes yield no durable identity", () => {
    expect(normalizeRemoteUrl("/Users/mg/some/local/repo")).toBe(null);
    expect(normalizeRemoteUrl("")).toBe(null);
  });
  test("trailing slash and .git strip in the right order", () => {
    expect(normalizeRemoteUrl("https://github.com/a/b.git/")).toBe(
      "github.com/a/b"
    );
  });
});
