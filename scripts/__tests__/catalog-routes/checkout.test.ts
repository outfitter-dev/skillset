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

  test("an object a partial clone never fetched is an error, and is not fetched", async () => {
    const out = await createTestFixtureRoot("catalog-routes-partial-");
    const [origin, clone, scratch] = [path.join(out, "origin"), path.join(out, "clone"), path.join(out, "scratch")];
    await mkdir(origin);
    await mkdir(scratch);
    await writeFile(path.join(origin, "note.md"), "One\n");
    const commit = await initializeTestGitRepository(origin, { disposableRoot: out });
    await runTestGit(origin, "config", "uploadpack.allowFilter", "true");
    await runTestGit(out, "clone", "--quiet", "--no-checkout", "--filter=tree:0", `file://${origin}`, clone);
    // Git refuses a lazy fetch over `file` on its own unless the environment allows it, which would hide a missing refusal here.
    const allowed = process.env.GIT_ALLOW_PROTOCOL;
    process.env.GIT_ALLOW_PROTOCOL = "file";
    // Lists what the clone holds, and never fetches.
    const held = () => runTestGit(clone, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)");
    try {
      expect(await held()).toBe(`commit ${commit}`);
      await expect(checkOutCommit(clone, "HEAD", scratch)).rejects.toThrow(/git rev-parse --verify [0-9a-f]+\^\{tree\} failed/u);
      expect(await held()).toBe(`commit ${commit}`);
      // The promisor would have answered, so only the refusal to ask kept the tree out.
      await runTestGit(clone, "rev-parse", "HEAD^{tree}");
      expect(await held()).toContain("tree ");
    } finally {
      if (allowed === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
      else process.env.GIT_ALLOW_PROTOCOL = allowed;
    }
  });
});
