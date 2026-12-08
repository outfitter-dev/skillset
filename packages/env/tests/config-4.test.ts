// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import {
  findCaseCollisions,
  normalizeDeclaredPath,
  resolveContained,
} from "../src/config/paths";
import { expectErrors } from "./support/config";
import { scratchDir } from "./support/fixture";

describe("path validation", () => {
  test("normalizes to NFC and strips ./ and trailing slash", () => {
    // café in NFD
    const decomposed = "cafe\u0301";
    const result = normalizeDeclaredPath(`./${decomposed}/`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("café");
    }
  });
  test("rejects .git paths case-insensitively", () => {
    expectErrors(normalizeDeclaredPath(".git/hooks"), /\.git/u);
    expectErrors(normalizeDeclaredPath(".GIT/config"), /\.git/u);
  });
  test("rejects backslashes and control characters", () => {
    expectErrors(normalizeDeclaredPath("a\\b"), /backslash/u);
    expectErrors(normalizeDeclaredPath("a\u0007b"), /control/u);
  });
  test("finds case and Unicode-normalization collisions", () => {
    expect(findCaseCollisions(["README", "readme"]).length).toBe(1);
    expect(findCaseCollisions(["caf\u00E9", "cafe\u0301"]).length).toBe(1);
    expect(findCaseCollisions(["a", "b"]).length).toBe(0);
    // exact repeat, not a collision
    expect(findCaseCollisions(["a", "a"]).length).toBe(0);
  });
  test("containment: rejects symlink escape from the repo", () => {
    const outside = scratchDir("biner-outside-");
    const repo = scratchDir("biner-repo-");
    try {
      symlinkSync(outside, nodePath.join(repo, "escape"));
      const result = resolveContained(repo, "escape/file.txt");
      expectErrors(result, /escapes the repository/u);
      const fine = resolveContained(repo, "sub/dir/file.txt");
      expect(fine.ok).toBe(true);
    } finally {
      rmSync(outside, { force: true, recursive: true });
      rmSync(repo, { force: true, recursive: true });
    }
  });
  test("rejects Windows-ambiguous segments (trailing dot/space)", () => {
    expectErrors(normalizeDeclaredPath("dir/name."), /Windows-ambiguous/u);
    expectErrors(normalizeDeclaredPath("dir/name "), /Windows-ambiguous/u);
  });
  test("containment: rejects dangling symlinks (target does not exist yet)", () => {
    const repo = scratchDir("biner-repo-");
    try {
      symlinkSync(
        nodePath.join(repo, "..", "not-there-yet"),
        nodePath.join(repo, "dangling")
      );
      expectErrors(
        resolveContained(repo, "dangling/file.txt"),
        /dangling symlink/u
      );
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
  test("containment: rejects a symlink that resolves into Git metadata", () => {
    const repo = scratchDir("biner-repo-");
    try {
      mkdirSync(nodePath.join(repo, ".git", "hooks"), { recursive: true });
      symlinkSync(nodePath.join(repo, ".git", "hooks"), nodePath.join(repo, ".claude"));
      expectErrors(
        resolveContained(repo, ".claude/settings.json"),
        /resolves into Git metadata/u
      );
      symlinkSync(nodePath.join(repo, ".git"), nodePath.join(repo, "meta"));
      expectErrors(resolveContained(repo, "meta"), /resolves into Git metadata/u);
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
  test("containment: symlink inside the repo is allowed", () => {
    const repo = scratchDir("biner-repo-");
    try {
      mkdirSync(nodePath.join(repo, "real"));
      writeFileSync(nodePath.join(repo, "real", "f.txt"), "x");
      symlinkSync(nodePath.join(repo, "real"), nodePath.join(repo, "alias"));
      const result = resolveContained(repo, "alias/f.txt");
      expect(result.ok).toBe(true);
    } finally {
      rmSync(repo, { force: true, recursive: true });
    }
  });
});
