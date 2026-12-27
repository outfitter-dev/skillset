import { describe, expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { applyWorkspaceTransaction } from "../workspace-transaction";

async function workspace(files: readonly string[], directories: readonly string[] = []): Promise<string> {
  const root = await createTestFixtureRoot("skillset-workspace-transaction-");
  for (const directory of directories) await mkdir(nodePath.join(root, directory), { recursive: true });
  for (const file of files) {
    await mkdir(nodePath.dirname(nodePath.join(root, file)), { recursive: true });
    await writeFile(nodePath.join(root, file), `${file}\n`);
  }
  return root;
}

describe("workspace transaction empty parents", () => {
  test("a directory emptied through two or more child directories is removed", async () => {
    const root = await workspace(["kit/SKILL.md", "kit/references/a.md", "kit/scripts/b.sh", "kit/assets/deep/c.txt", "keep/d.txt"]);
    await applyWorkspaceTransaction(root, {
      deletes: ["kit/assets/deep/c.txt"],
      moves: [
        { from: "kit/SKILL.md", to: "home/kit.md" },
        { from: "kit/references/a.md", to: "home/kit/references/a.md" },
        { from: "kit/scripts/b.sh", to: "home/kit/scripts/b.sh" },
      ],
      removeEmptyParents: true,
    });
    expect((await readdir(root)).toSorted()).toEqual(["home", "keep"]);
  });

  test("a directory that still holds an unrelated file or directory stays, with everything in it", async () => {
    const root = await workspace(
      ["kit/references/a.md", "kit/scripts/b.sh", "kit/notes/mine.txt"],
      ["kit/empty-before", "kit/scripts/empty-before"]
    );
    await applyWorkspaceTransaction(root, {
      moves: [
        { from: "kit/references/a.md", to: "home/a.md" },
        { from: "kit/scripts/b.sh", to: "home/b.sh" },
      ],
      removeEmptyParents: true,
    });
    // `scripts` holds a directory the transaction did not empty, so it stays, and so does that directory.
    expect((await readdir(nodePath.join(root, "kit"))).toSorted()).toEqual(["empty-before", "notes", "scripts"]);
    expect(await readdir(nodePath.join(root, "kit/scripts"))).toEqual(["empty-before"]);
    expect(await readdir(nodePath.join(root, "kit/notes"))).toEqual(["mine.txt"]);
  });

  test("without the option no directory is removed", async () => {
    const root = await workspace(["kit/references/a.md", "kit/scripts/b.sh"]);
    await applyWorkspaceTransaction(root, {
      moves: [
        { from: "kit/references/a.md", to: "home/a.md" },
        { from: "kit/scripts/b.sh", to: "home/b.sh" },
      ],
    });
    expect((await readdir(nodePath.join(root, "kit"))).toSorted()).toEqual(["references", "scripts"]);
  });
});
