import { expect, test } from "bun:test";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
} from "../../../../scripts/test-helpers/git-remote";
import { changeStatus } from "../change-status";

const manifest = "skillset:\n  name: baseline-test\n";
const skill = "---\nname: demo\ndescription: Demo skill.\n---\n\nBody.\n";

const fixture = async () => {
  const parent = await createTestGitFixtureRoot("baseline-links-");
  const root = path.join(parent, "repo");
  const source = path.join(root, ".skillset");
  const sibling = path.join(parent, "sibling");
  await mkdir(source, { recursive: true });
  await mkdir(sibling);

  // Commit the historical layout, then replace it with an ordinary live workspace.
  const compare = async () => {
    await initializeTestGitRepository(root, { disposableRoot: parent });
    await rename(source, path.join(parent, "historical-source"));
    await rename(
      path.join(root, "skillset.yaml"),
      path.join(parent, "historical-config")
    );
    await mkdir(path.join(source, "skills/demo"), { recursive: true });
    await writeFile(path.join(source, "skills/demo/SKILL.md"), skill);
    await writeFile(path.join(root, "skillset.yaml"), manifest);
    return changeStatus(root, { since: "HEAD", sourceDir: ".skillset" });
  };
  return { compare, root, sibling, source };
};

test("a Git baseline cannot rewrite a linked root manifest to strip retired tests", async () => {
  const { compare, root, sibling } = await fixture();
  const config = path.join(sibling, "settings.yaml");
  const before = `${manifest}tests: []\n`;
  await writeFile(config, before);
  await symlink(config, path.join(root, "skillset.yaml"), "file");

  const result = await compare().catch((error: unknown) => error);
  expect(await readFile(config, "utf-8")).toBe(before);
  expect(result).toMatchObject({
    logicalPath: "skillset.yaml",
    name: "RepositoryMutationError",
  });
});

test("merging legacy configuration refuses a dangling canonical manifest", async () => {
  const { compare, root, sibling, source } = await fixture();
  await writeFile(path.join(source, "config.yaml"), manifest);
  await symlink(
    path.join(sibling, "absent.yaml"),
    path.join(root, "skillset.yaml"),
    "file"
  );

  const result = await compare().catch((error: unknown) => error);
  expect(await readdir(sibling)).toEqual([]);
  expect(result).toMatchObject({
    logicalPath: "skillset.yaml",
    name: "RepositoryMutationError",
  });
});

test("migrating a Git baseline refuses a linked source parent", async () => {
  const { compare, root, sibling, source } = await fixture();
  await writeFile(path.join(root, "skillset.yaml"), manifest);
  await mkdir(path.join(sibling, "skills/demo"), { recursive: true });
  await writeFile(path.join(sibling, "skills/demo/SKILL.md"), skill);
  await symlink(sibling, path.join(source, "src"), "dir");

  const result = await compare().catch((error: unknown) => error);
  expect(
    await readFile(path.join(sibling, "skills/demo/SKILL.md"), "utf-8")
  ).toBe(skill);
  expect(result).toMatchObject({
    logicalPath: ".skillset/src",
    name: "RepositoryMutationError",
  });
});

test("recursive baseline merges refuse a linked destination inside an existing directory", async () => {
  const { compare, root, sibling, source } = await fixture();
  await writeFile(path.join(root, "skillset.yaml"), manifest);
  await mkdir(path.join(source, "src/skills/demo"), { recursive: true });
  await writeFile(path.join(source, "src/skills/demo/SKILL.md"), skill);
  await mkdir(path.join(source, "skills"));
  await symlink(sibling, path.join(source, "skills/demo"), "dir");

  const result = await compare().catch((error: unknown) => error);
  expect(await readdir(sibling)).toEqual([]);
  expect(result).toMatchObject({
    logicalPath: ".skillset/skills/demo",
    name: "RepositoryMutationError",
  });
});

test("a legacy plugin manifest cannot migrate through a linked config file", async () => {
  const { compare, root, sibling, source } = await fixture();
  const plugin = path.join(source, "plugins/demo");
  const target = path.join(sibling, "settings.yaml");
  await writeFile(path.join(root, "skillset.yaml"), manifest);
  await mkdir(plugin, { recursive: true });
  await writeFile(target, manifest);
  await symlink(target, path.join(plugin, "config.yaml"), "file");

  await expect(compare()).rejects.toMatchObject({
    logicalPath: ".skillset/plugins/demo/config.yaml",
    name: "RepositoryMutationError",
  });
  expect(await readFile(target, "utf-8")).toBe(manifest);
});

test("an unrelated link does not block a regular legacy baseline", async () => {
  const { compare, root, sibling, source } = await fixture();
  await writeFile(path.join(root, "skillset.yaml"), `${manifest}tests: []\n`);
  await mkdir(path.join(source, "src/skills/demo"), { recursive: true });
  await writeFile(path.join(source, "src/skills/demo/SKILL.md"), skill);
  await symlink(sibling, path.join(root, "unrelated"), "dir");

  const status = await compare();
  expect(status.baseline).toMatchObject({ kind: "git-ref", ref: "HEAD" });
  expect(status.sourceChanges).toEqual([]);
  expect(await readdir(sibling)).toEqual([]);
});
