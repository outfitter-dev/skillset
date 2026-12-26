import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { managedLocksAmong } from "../managed-locks";

test("a configured lock stays managed when it is missing, and a directory at that path is not absence", async () => {
  const root = await createTestFixtureRoot("managed-locks-");
  await writeFile(join(root, "skillset.yaml"), "claude:\n  plugins:\n    path: dist\n");
  expect(await managedLocksAmong(root, ["dist/skillset.lock", "pkg/.claude/skills/skillset.lock"])).toEqual(["dist/skillset.lock"]);

  await mkdir(join(root, "dist/skillset.lock"), { recursive: true });
  await expect(managedLocksAmong(root, ["dist/skillset.lock"])).rejects.toMatchObject({ code: "EISDIR" });
});
