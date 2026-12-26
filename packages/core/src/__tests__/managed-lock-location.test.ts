import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { DEFAULT_LOCK_PATHS, isManagedLock, lockCandidates, readKnownManagedLockPaths } from "../managed-lock-location";

const lock = (outputRoot: string) => JSON.stringify({ outputRoot });

test("a default location is always a lock, and elsewhere the content must name its own directory", () => {
  for (const path of ["skillset.lock", ".agents/skills/skillset.lock", ".claude/rules/skillset.lock", ".claude/skills/skillset.lock", "plugins/skillset.lock"]) {
    expect(isManagedLock(path, "{damaged")).toBe(true);
    expect(isManagedLock(path, undefined)).toBe(true);
  }
  expect(isManagedLock("bundles/p/skillset.lock", lock("bundles/p"))).toBe(true);
  for (const content of [undefined, "{damaged", "null", "[]", lock("."), lock(".claude/skills")]) {
    expect(isManagedLock("pkg/.claude/skills/skillset.lock", content)).toBe(false);
  }
  expect(isManagedLock("bundles/p/notes.json", lock("bundles/p"))).toBe(false);
});

test("a configured lock location stays a lock when its content is missing or damaged", async () => {
  const known = new Set([...DEFAULT_LOCK_PATHS, "dist/skillset.lock"]);
  expect(isManagedLock("dist/skillset.lock", undefined, known)).toBe(true);
  expect(isManagedLock("dist/skillset.lock", "{damaged", known)).toBe(true);
  expect(isManagedLock("pkg/.claude/skills/skillset.lock", undefined, known)).toBe(false);

  const root = await createTestFixtureRoot("known-lock-paths-");
  await writeFile(join(root, "skillset.yaml"), "claude:\n  plugins:\n    path: dist\n");
  expect((await readKnownManagedLockPaths(root)).has("dist/skillset.lock")).toBe(true);
  await mkdir(join(root, "empty"));
  expect(await readKnownManagedLockPaths(join(root, "empty"))).toEqual(DEFAULT_LOCK_PATHS);
});

test("candidates run from the nearest directory to the root", () => {
  expect(lockCandidates(".claude/skills/s/SKILL.md")).toEqual([
    ".claude/skills/s/skillset.lock", ".claude/skills/skillset.lock", ".claude/skillset.lock", "skillset.lock",
  ]);
  expect(lockCandidates("AGENTS.md")).toEqual(["skillset.lock"]);
});
