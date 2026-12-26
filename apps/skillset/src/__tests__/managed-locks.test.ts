import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { enclosingLocks } from "../managed-locks";

test("a directory named like a lock holds output and is not a lock", async () => {
  const root = await createTestFixtureRoot("managed-locks-");
  const directory = ".claude/skills/s/examples/skillset.lock";
  await mkdir(join(root, directory), { recursive: true });
  await writeFile(join(root, directory, "README.md"), "An example.\n");
  expect(await enclosingLocks(root, `${directory}/README.md`)).toEqual([".claude/skills/skillset.lock", "skillset.lock"]);
});
