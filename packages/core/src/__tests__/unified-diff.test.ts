import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";
import { diffLines, unifiedDiff } from "../unified-diff";

const numbered = (count: number): string[] => Array.from({ length: count }, (_, index) => `line ${index + 1}`);

test("equal texts have no diff", () => {
  expect(unifiedDiff("a.md", "same\n", "same\n")).toBe("");
});

test("a changed line keeps three lines of context", () => {
  const before = numbered(9);
  const after = before.with(4, "changed");
  expect(unifiedDiff("dir/a.md", `${before.join("\n")}\n`, `${after.join("\n")}\n`)).toBe([
    "--- a/dir/a.md",
    "+++ b/dir/a.md",
    "@@ -2,7 +2,7 @@",
    " line 2",
    " line 3",
    " line 4",
    "-line 5",
    "+changed",
    " line 6",
    " line 7",
    " line 8",
    "",
  ].join("\n"));
});

test("distant changes get their own hunks and near ones share one", () => {
  const before = numbered(30);
  const far = before.with(0, "x").with(20, "y");
  const near = before.with(0, "x").with(6, "y");
  const hunks = (after: readonly string[]) =>
    unifiedDiff("a.md", `${before.join("\n")}\n`, `${after.join("\n")}\n`).match(/^@@/gmu)?.length;
  expect(hunks(far)).toBe(2);
  expect(hunks(near)).toBe(1);
});

test("a region too large to compare is one replacement", () => {
  const before = numbered(2500);
  const after = before.map((line, index) => index === 1200 ? line : `new ${line}`);
  expect(diffLines(before, after)).toEqual([{ afterEnd: 2500, afterStart: 0, beforeEnd: 2500, beforeStart: 0 }]);
});

test("git applies every shape of patch", async () => {
  const root = await createTestFixtureRoot("skillset-unified-diff-");
  const cases: readonly (readonly [string, string])[] = [
    ["a\nb\nc\n", "a\nB\nc\n"],
    ["a\nb\nc\n", "a\nb\nc\nd\n"],
    ["a\nb\nc\n", "z\na\nb\nc\n"],
    ["a\nb\nc\n", "c\n"],
    ["a\nb", "a\nb\nc\n"],
    ["a\nb\n", "a\nb"],
    ["a\r\nb\r\n", "a\nb\n"],
    [`${numbered(40).join("\n")}\n`, `${numbered(40).with(3, "x").toSpliced(20, 2).concat("tail").join("\n")}\n`],
  ];
  for (const [before, after] of cases) {
    await writeFile(join(root, "note.md"), before);
    await writeFile(join(root, "change.patch"), unifiedDiff("note.md", before, after));
    const applied = Bun.spawnSync(["git", "apply", "change.patch"], { cwd: root, env: testGitEnv(), stderr: "pipe" });
    expect(applied.stderr.toString()).toBe("");
    expect(await readFile(join(root, "note.md"), "utf8")).toBe(after);
  }
});
