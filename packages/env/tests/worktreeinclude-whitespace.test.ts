import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { init } from "../src/pipeline";
import {
  parseWorktreeincludePatterns,
  proveWorktreeincludeAdoption,
  WORKTREEINCLUDE_PATH,
} from "../src/surfaces/worktreeinclude";
import { sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

test(
  "gitignore patterns preserve significant leading spaces and first-column comment semantics",
  () => {
    expect(
      parseWorktreeincludePatterns("# comment\n secrets\n #notes\n\n   \n")
    ).toEqual([" secrets", " #notes"]);
    expect(parseWorktreeincludePatterns("\u00A0\n")).toEqual(["\u00A0"]);
    expect(proveWorktreeincludeAdoption(" secrets\n", "secrets\n").ok).toBe(
      false
    );
    expect(proveWorktreeincludeAdoption(" #notes\n", "#notes\n").ok).toBe(
      false
    );
  },
  SLOW
);
describeWithGit("worktreeinclude import in an isolated Git repo", () => {
  test(
    "adoption retains leading-space patterns through configuration and emission",
    () => {
      const box = sandbox(true);
      try {
        const file = path.join(box.repo, WORKTREEINCLUDE_PATH);
        const original = "# user comment\n secrets\n #notes\n";
        writeFileSync(file, original);
        const result = init(box.repo, box.env, {
          adopt: true,
          targets: ["bb"],
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.binerToml).toContain(
            'copy = [" secrets", " #notes"]'
          );
        }
        expect(readFileSync(file, "utf-8")).toBe(original);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test.each(["secret ", "secret\\ "])(
    "adoption refuses unsupported pattern %j without rewriting the input",
    (pattern) => {
      const box = sandbox(true);
      try {
        const file = path.join(box.repo, WORKTREEINCLUDE_PATH);
        const original = `${pattern}\n`;
        writeFileSync(file, original);
        const result = init(box.repo, box.env, {
          adopt: true,
          targets: ["bb"],
        });
        expect(result.ok).toBe(false);
        expect(readFileSync(file, "utf-8")).toBe(original);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
});
