import { describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { checkOutCommit } from "../../catalog-routes/checkout";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { initializeTestGitRepository, runTestGit } from "../../test-helpers/git-remote";

describe("commit checkout", () => {
  test("writes the bytes Git stores, whatever the attributes ask for", async () => {
    const out = await createTestFixtureRoot("catalog-routes-checkout-");
    const [repo, scratch] = [path.join(out, "repo"), path.join(out, "scratch")];
    await mkdir(repo);
    await mkdir(scratch);
    const files = { ".gitattributes": "*.md text eol=crlf ident\nleft-out.md export-ignore\n", "left-out.md": "One\nTwo\n", "note.md": "Sold for $Id$\nTwice\n" };
    for (const [file, content] of Object.entries(files)) await writeFile(path.join(repo, file), content);
    const commit = await initializeTestGitRepository(repo, { disposableRoot: out });
    const found = await checkOutCommit(repo, "HEAD", scratch);
    expect(found.commit).toBe(commit);
    expect(found.tree).toBe(await runTestGit(repo, "rev-parse", "HEAD^{tree}"));
    for (const [file, content] of Object.entries(files)) expect(await readFile(path.join(found.root, file), "utf8")).toBe(content);
  });
});
