import { expect, test } from "bun:test";

import { isManagedLock, lockCandidates } from "../managed-lock-location";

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

test("candidates run from the nearest directory to the root", () => {
  expect(lockCandidates(".claude/skills/s/SKILL.md")).toEqual([
    ".claude/skills/s/skillset.lock", ".claude/skills/skillset.lock", ".claude/skillset.lock", "skillset.lock",
  ]);
  expect(lockCandidates("AGENTS.md")).toEqual(["skillset.lock"]);
});
