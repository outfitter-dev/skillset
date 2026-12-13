import { expect, test } from "bun:test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { adoptSkillset } from "../adopt";
import { classifyPluginAdoptionCandidates } from "../plugin-adoption";
import {
  preparePluginAdoptionSource,
  removePreparedPluginAdoptionSource,
} from "../plugin-adoption-source";
import type { SetupImportCandidate } from "../setup";
import { runSkillsetCli } from "./contract-test-helpers";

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

    const report = await adoptSkillset(root, { write: true });
    expect(report).toMatchObject({ ok: false, write: false, writtenPaths: [] });
    expect(report.candidates).toEqual([
      { kind: "plugin", path: "plugins/two" },
    ]);
    expect(report.surveyDiagnostics).toMatchObject([
      {
        code: "non-portable-plugin-path",
        paths: ["plugins/one/docs\\usage.md"],
        severity: "error",
      },
    ]);
    expect(await readdir(root)).toEqual(["plugins"]);
  }
);

for (const [kind, source, companion] of [
  ["directory", "plugins/one\\two", ""],
  ["manifest companion", "plugins/one", ".claude-plugin/docs\\usage.md"],
] as const) {
  test.skipIf(process.platform === "win32")(
    `a non-portable plugin ${kind} blocks confirmed adoption but plain init reports its writes`,
    async () => {
      const root = await createTestFixtureRoot("adopt-candidate-path-");
      await plugin(root, source, "claude");
      const invalid = companion ? `${source}/${companion}` : source;
      if (companion) {
        await writeFile(path.join(root, invalid), "provider companion");
      }
      const diagnostic = {
        code: "non-portable-plugin-path",
        paths: [invalid],
        severity: "error",
      };
      const direct = await classifyPluginAdoptionCandidates(root, [source]);
      expect(direct).toMatchObject({ diagnostics: [diagnostic], groups: [] });
      const args = ["init", "--root", root, "--yes", "--json"];
      const adopt = await runSkillsetCli(...args, "--adopt", "all");
      expect(adopt.exitCode).toBe(1);
      expect(JSON.parse(adopt.stdout).data).toMatchObject({
        report: {
          candidates: [],
          surveyDiagnostics: [diagnostic],
          write: false,
        },
        state: "blocked",
        writes: [],
      });
      expect(await readdir(root)).toEqual(["plugins"]);

      const init = await runSkillsetCli(...args);
      expect(init.exitCode).toBe(0);
      const { data } = JSON.parse(init.stdout);
      expect(data).toMatchObject({
        report: { importCandidates: [], surveyDiagnostics: [diagnostic] },
        state: "written",
      });
      expect(data.writes).toContain("skillset.yaml");
      expect(await Bun.file(path.join(root, "skillset.yaml")).exists()).toBe(
        true
      );
    }
  );
}

test.skipIf(process.platform === "win32")(
  "marketplace and Agent Plugins paths are diagnosed once alongside usable candidates",
  async () => {
    const root = await createTestFixtureRoot("non-portable-plugin-sources-");
    const listed = "catalog/one\\two";
    const shared = "plugins/three\\four";
    await plugin(root, ".", "claude");
    await plugin(root, listed, "claude");
    await plugin(root, shared, "codex");
    await plugin(root, "plugins/valid", "claude");
    await Bun.write(
      path.join(root, ".claude-plugin/marketplace.json"),
      JSON.stringify({ plugins: [{ source: listed }, { source: shared }] })
    );
    await Bun.write(
      path.join(root, shared, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      })
    );
    const report = await adoptSkillset(root, { write: true });
    expect(report.write).toBe(false);
    expect(report.candidates).toEqual([
      { kind: "plugin", path: "plugins/valid" },
    ]);
    expect(report.surveyDiagnostics.map(({ paths }) => paths)).toEqual([
      [listed],
      [shared],
    ]);
    expect(report.writtenPaths).toEqual([]);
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
