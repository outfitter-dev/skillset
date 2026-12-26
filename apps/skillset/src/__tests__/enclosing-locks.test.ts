import { expect, test } from "bun:test";

import { readEnclosingLocks } from "../enclosing-locks";

const lock = (...files: readonly string[]) => ({ items: [{ files }] });

test("locks come nearest first, and a file another lock claims is never read", async () => {
  const locks = new Map([
    ["skillset.lock", lock("AGENTS.md")],
    [".agents/skills/skillset.lock", lock("s/SKILL.md", "s/examples/skillset.lock")],
    [".agents/skills/s/skillset.lock", lock()],
  ]);
  const read: string[] = [];
  const found = await readEnclosingLocks(".agents/skills/s/examples/notes.md", async (path) => {
    read.push(path);
    return locks.get(path);
  });

  expect(found.map(({ lockPath }) => lockPath)).toEqual([
    ".agents/skills/s/skillset.lock",
    ".agents/skills/skillset.lock",
    "skillset.lock",
  ]);
  expect(read).not.toContain(".agents/skills/s/examples/skillset.lock");
});
