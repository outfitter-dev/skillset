// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import type { RepoIdentity } from "../src/ownership/identity";
import { stateKey } from "../src/ownership/identity";

describe("state key", () => {
  const base: RepoIdentity = {
    gitCommonDir: "/Users/a/repo/.git",
    name: "biner",
    remote: "github.com/outfitter-dev/biner",
  };
  test("is readable-slug + 12-hex-hash and stable", () => {
    const key = stateKey(base);
    expect(key).toMatch(/^biner-[0-9a-f]{12}$/u);
    expect(stateKey(base)).toBe(key);
  });
  test("two clones of the same remote get different keys", () => {
    const cloneB = { ...base, gitCommonDir: "/Users/b/repo/.git" };
    expect(stateKey(cloneB)).not.toBe(stateKey(base));
  });
  test("two forks with the same name get different keys", () => {
    const fork = { ...base, remote: "github.com/fork-owner/biner" };
    expect(stateKey(fork)).not.toBe(stateKey(base));
  });
  test("local-only fallback is explicit and distinct", () => {
    const local = { ...base, remote: null };
    expect(stateKey(local)).not.toBe(stateKey(base));
    expect(stateKey(local)).toMatch(/^biner-[0-9a-f]{12}$/u);
  });
  test("the main checkout keeps its key when its git dir is recorded", () => {
    expect(stateKey({ ...base, gitDir: base.gitCommonDir })).toBe(
      stateKey(base)
    );
  });
  test("each linked worktree gets its own key", () => {
    const one = { ...base, gitDir: "/Users/a/repo/.git/worktrees/one" };
    const two = { ...base, gitDir: "/Users/a/repo/.git/worktrees/two" };
    expect(stateKey(one)).not.toBe(stateKey(base));
    expect(stateKey(one)).not.toBe(stateKey(two));
    expect(stateKey(one)).toMatch(/^biner-[0-9a-f]{12}$/u);
  });
  test("slug is sanitized", () => {
    const weird = { ...base, name: "My Répo!!" };
    expect(stateKey(weird)).toMatch(/^my-r-po-[0-9a-f]{12}$/u);
  });
});
