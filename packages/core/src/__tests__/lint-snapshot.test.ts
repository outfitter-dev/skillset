import { expect, test } from "bun:test";

import { isSnapshotPath } from "../lint-snapshot";

test("a snapshot has only paths that stay inside its copy", () => {
  for (const path of ["a", "a/b.md", ".gitignore", "a/.github/b", "a\\b", "c:d", "nul"]) expect(isSnapshotPath(path, "linux")).toBe(true);
  for (const path of ["", "/a", "a//b", "../a", "a/../b", "a/.", ".git/config", "a/.GIT/config"]) expect(isSnapshotPath(path, "linux")).toBe(false);
});

test("a name that Windows reads as another place is not one there", () => {
  for (const path of ["a/b.md", ".gitignore", "a b/c", "console.md", "com.md"]) expect(isSnapshotPath(path, "win32")).toBe(true);
  for (const path of ["..\\a", "a\\..\\..\\b", "C:\\a", "C:a", "C:/a", "a/b:c", "a/..  ", "a./b", "a/NUL", "com1.md", "a\nb"]) {
    expect(isSnapshotPath(path, "win32")).toBe(false);
  }
});
