// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import nodePath from "node:path";

import { writeFileAtomic } from "../src/emit/atomic";
import { scratchDir } from "./support/fixture";

describe("atomic writes", () => {
  test("replacing a file preserves its permission bits (OS-625)", () => {
    const dir = scratchDir("biner-atomic-");
    try {
      const target = nodePath.join(dir, "secret.json");
      writeFileAtomic(target, "v1\n");
      chmodSync(target, 0o600);
      writeFileAtomic(target, "v2\n");
      expect(readFileSync(target, "utf-8")).toBe("v2\n");
      // oxlint-disable-next-line no-bitwise -- POSIX permission mask
      expect(statSync(target).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  test("writes content and leaves no temp files behind", () => {
    const dir = scratchDir("biner-atomic-");
    try {
      const target = nodePath.join(dir, "nested", "out.txt");
      writeFileAtomic(target, "hello\n");
      expect(readFileSync(target, "utf-8")).toBe("hello\n");
      const leftovers = readdirSync(nodePath.join(dir, "nested")).filter((f) =>
        f.startsWith(".biner-write-")
      );
      expect(leftovers).toEqual([]);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  test("new files use normal umask-derived permissions", () => {
    const dir = scratchDir("biner-atomic-");
    try {
      const target = nodePath.join(dir, "new.txt");
      writeFileAtomic(target, "managed secret\n");
      // oxlint-disable-next-line no-bitwise -- POSIX permission mask
      expect(statSync(target).mode & 0o777).toBe(0o666 & ~process.umask());
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
