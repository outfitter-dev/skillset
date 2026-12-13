import { expect, test } from "bun:test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { adoptSkillset } from "../adopt";
import {
  preparePluginAdoptionSource,
  removePreparedPluginAdoptionSource,
} from "../plugin-adoption-source";
import type { SetupImportCandidate } from "../setup";

const plugin = async (
  root: string,
  name: string,
  provider: "claude" | "codex"
) => {
  const dir = path.join(root, name, `.${provider}-plugin`);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "plugin.json"),
    JSON.stringify({ description: "Demo", name: "demo", version: "1.0.0" })
  );
};

const candidate = {
  kind: "plugin",
  path: "one",
  plugin: {
    identity: "demo",
    paths: ["one", "two"],
    providers: ["claude", "codex"],
    relation: "equivalent",
  },
} satisfies SetupImportCandidate;

test("the prepared plugin must have its own directory under the staging root", async () => {
  const root = await createTestFixtureRoot("prepared-plugin-directory-");
  await plugin(root, "one", "claude");
  await plugin(root, "two", "codex");
  const invalid = {
    ...candidate,
    plugin: { ...candidate.plugin, identity: "." },
  };
  await expect(
    preparePluginAdoptionSource(root, invalid, [invalid])
  ).rejects.toThrow("outside staging root");
});

test.skipIf(process.platform === "win32")(
  "equivalent plugin sources refuse a literal backslash instead of creating a nested file",
  async () => {
    const root = await createTestFixtureRoot("prepared-plugin-path-");
    await plugin(root, "one", "claude");
    await plugin(root, "two", "codex");
    const file = path.join(root, "one", "docs\\usage.md");
    await writeFile(file, "literal");
    const prepare = async () => {
      const staged = await preparePluginAdoptionSource(root, candidate, [
        candidate,
      ]);
      if (staged) {
        await removePreparedPluginAdoptionSource(staged);
      }
    };
    await expect(prepare()).rejects.toThrow("non-portable backslash path");
    expect(await readFile(file, "utf-8")).toBe("literal");
  }
);

test.skipIf(process.platform === "win32")(
  "native plugin survey keeps a literal filename distinct from a nested path before setup",
  async () => {
    const root = await createTestFixtureRoot("adopt-material-path-");
    await plugin(root, "plugins/one", "claude");
    await plugin(root, "plugins/two", "codex");
    await writeFile(path.join(root, "plugins/one/docs\\usage.md"), "same");
    await mkdir(path.join(root, "plugins/two/docs"));
    await writeFile(path.join(root, "plugins/two/docs/usage.md"), "same");

    await expect(adoptSkillset(root, { write: true })).rejects.toThrow(
      "non-portable backslash path"
    );
    expect(await readdir(root)).toEqual(["plugins"]);
  }
);

test.skipIf(process.platform === "win32")(
  "plugin discovery refuses a literal backslash in a candidate directory",
  async () => {
    const root = await createTestFixtureRoot("adopt-candidate-path-");
    await plugin(root, "plugins/one\\two", "claude");
    await expect(adoptSkillset(root)).rejects.toThrow(
      "non-portable backslash path"
    );
    expect(await readdir(root)).toEqual(["plugins"]);
  }
);

test("prepared sources preserve nested paths, bytes and the first equivalent origin", async () => {
  const root = await createTestFixtureRoot("prepared-plugin-nested-");
  await plugin(root, "one", "claude");
  await plugin(root, "two", "codex");
  await mkdir(path.join(root, "one/docs"));
  await writeFile(path.join(root, "one/docs/usage.md"), "nested");
  await mkdir(path.join(root, "two/docs"));
  await writeFile(path.join(root, "two/docs/usage.md"), "nested");
  const staged = await preparePluginAdoptionSource(root, candidate, [
    candidate,
  ]);
  if (!staged) {
    throw new Error("expected a prepared plugin");
  }
  try {
    expect(
      await readFile(path.join(staged.sourcePath, "docs/usage.md"), "utf-8")
    ).toBe("nested");
    expect(staged.originByFile.get("docs/usage.md")).toBe("one/docs/usage.md");
  } finally {
    await removePreparedPluginAdoptionSource(staged);
  }
});
