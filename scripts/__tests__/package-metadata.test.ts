import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { gitSafeEnv } from "../../apps/skillset/src/git-env";
import {
  bunRuntimeDiagnostics,
  distributionBundleDiagnostics,
  distributionOutputGitDiagnostics,
  launcherRuntimeDiagnostics,
  licenseDiagnostics,
  packageBinDiagnostics,
  packedFileDiagnostics,
  projectionDiagnostics,
  readmeMetadataDiagnostics,
  sourceWorkspaceDiagnostics,
  workspaceManifestPaths,
} from "../package-metadata";
import { createTestFixtureRoot } from "../test-helpers/fixture-root";

describe("package metadata checks", () => {
  test("discovers package manifests from the workspace contract", async () => {
    const root = await fixture({
      "apps/cli/package.json": { license: "MIT", name: "cli" },
      "package.json": {
        license: "MIT",
        name: "root",
        workspaces: ["apps/*", "packages/*"],
      },
      "packages/core/package.json": { license: "MIT", name: "core" },
    });

    expect(await workspaceManifestPaths(root)).toEqual([
      "apps/cli/package.json",
      "package.json",
      "packages/core/package.json",
    ]);
    expect(await licenseDiagnostics(root)).toEqual([]);
  });

  test("reports every workspace that does not declare MIT", async () => {
    const root = await fixture({
      "apps/cli/package.json": { name: "cli" },
      "package.json": { license: "MIT", name: "root", workspaces: ["apps/*"] },
    });

    expect(await licenseDiagnostics(root)).toEqual([
      "apps/cli/package.json: expected license MIT, found undefined",
    ]);
  });

  test("requires the public package payload", () => {
    const complete = ["LICENSE", "README.md", "dist/cli.js", "package.json"]
      .map((path) => `packed 1B ${path}`)
      .concat("Total files: 4")
      .join("\n");
    expect(packedFileDiagnostics(complete, "apps/cli")).toEqual([]);
    expect(packedFileDiagnostics("packed 1B package.json", "apps/cli")).toEqual(
      [
        "apps/cli tarball is missing LICENSE",
        "apps/cli tarball is missing README.md",
        "apps/cli tarball is missing dist/cli.js",
        "apps/cli tarball must contain exactly 4 files",
      ]
    );
    expect(
      packedFileDiagnostics(
        `${complete}\npacked 1B dist/extra.js\nTotal files: 5`,
        "apps/cli"
      )
    ).toEqual(["apps/cli tarball must contain exactly 4 files"]);
  });

  test("requires one public CLI bin", async () => {
    const root = await fixture({
      "apps/cli/package.json": {
        bin: { skillset: "dist/cli.js" },
      },
      "apps/skillset/package.json": {
        bin: { skillset: "dist/cli.js" },
      },
    });
    expect(await packageBinDiagnostics(root)).toEqual([]);

    await writeFile(
      join(root, "apps/skillset/package.json"),
      `${JSON.stringify({
        bin: {
          skillset: "dist/cli.js",
          "skillset-toolkit": "dist/toolkit.js",
        },
      })}\n`
    );
    expect(await packageBinDiagnostics(root)).toEqual([
      "apps/skillset/package.json must expose only skillset -> dist/cli.js",
    ]);
  });

  test("requires exact README and LICENSE projections", async () => {
    const root = await fixture({
      LICENSE: "license\n",
      "README.md": "readme\n",
      "apps/skillset/LICENSE": "license\n",
      "apps/skillset/README.md": "stale\n",
      "apps/cli/LICENSE": "license\n",
      "apps/cli/README.md": "readme\n",
      "package.json": { license: "MIT", name: "root", workspaces: ["apps/*"] },
    });

    expect(await projectionDiagnostics(root)).toEqual([
      "apps/skillset/README.md differs from root README.md",
    ]);
  });

  test("keeps the package description and first executable path in the README front door", async () => {
    const root = await fixture({
      "README.md": [
        "# Skillset",
        "",
        "Skillset is a source-first compiler for provider-native agent loadouts.",
        "",
        "```bash",
        "npm install --global skillset",
        "skillset init",
        "```",
      ].join("\n"),
      "apps/skillset/package.json": {
        description:
          "Source-first compiler for provider-native agent loadouts.",
      },
      "apps/cli/package.json": { description: "Bun CLI.", engines: { bun: ">=1.4.0" } },
      "apps/cli/README.md": "Bun CLI.\nBun >=1.4.0\nbun add --global @skillset/cli\nbunx @skillset/cli init\n",
    });

    expect(await readmeMetadataDiagnostics(root)).toEqual([]);
    await writeFile(join(root, "README.md"), "# Skillset\n\nStale copy.\n");
    expect(await readmeMetadataDiagnostics(root)).toEqual([
      "README.md must state the package description in its first 60 lines: Skillset is a source-first compiler for provider-native agent loadouts.",
      "README.md must include the global native install command in its first 60 lines",
      "README.md must include an executable Skillset example in its first 60 lines",
    ]);
  });

  test("separates the Bun CLI floor from the dependency-free Node launcher", async () => {
    const root = await fixture({
      "package.json": { engines: { bun: ">=1.4.0" } },
      "apps/cli/package.json": { engines: { bun: ">=1.4.0" } },
      "apps/skillset/package.json": {
        engines: { node: ">=18" },
        optionalDependencies: {},
      },
    });

    expect(await bunRuntimeDiagnostics(root)).toEqual([]);
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ engines: { bun: ">=1.4.0 <1.5.0" } })}\n`
    );
    expect(await bunRuntimeDiagnostics(root)).toEqual([
      "apps/cli/package.json Bun engine must match package.json engines.bun (>=1.4.0 <1.5.0)",
    ]);
    await writeFile(
      join(root, "apps/cli/package.json"),
      `${JSON.stringify({ engines: { bun: ">=1.4.0 <1.5.0" } })}\n`
    );
    expect(await bunRuntimeDiagnostics(root)).toEqual([]);
    for (const [malformed, problem] of [
      [
        ">=1.4.0\r\n<1.5.0",
        "must use only ASCII spaces around and between version bounds",
      ],
      [
        ">=0.0.0",
        '">=0.0.0" must set a lower bound: it admits 0.0.0',
      ],
      [
        ">=2.0.0 || >=1.4.0-01",
        '">=2.0.0 || >=1.4.0-01" must have the form >=X.Y.Z [<X.Y.Z]: unexpected token "||"',
      ],
    ] as const) {
      await writeFile(
        join(root, "package.json"),
        `${JSON.stringify({ engines: { bun: malformed } })}\n`
      );
      await writeFile(
        join(root, "apps/cli/package.json"),
        `${JSON.stringify({ engines: { bun: malformed } })}\n`
      );
      expect(await bunRuntimeDiagnostics(root)).toEqual([
        `package.json engines.bun ${problem}`,
      ]);
    }
    await writeFile(join(root, "package.json"), '{"engines":{}}\n');
    expect(await bunRuntimeDiagnostics(root)).toEqual([
      "package.json must declare a supported Bun range in engines.bun",
    ]);
    expect(await launcherRuntimeDiagnostics(root)).toContain(
      "apps/skillset/package.json must declare exactly the five required native packages as optional dependencies"
    );
    await writeFile(
      join(root, "apps/skillset/package.json"),
      `${JSON.stringify({
        engines: { node: ">=18" },
        optionalDependencies: {},
        scripts: { postinstall: "node download.js" },
      })}\n`
    );
    expect(await launcherRuntimeDiagnostics(root)).toContain(
      "apps/skillset/package.json launcher must not declare lifecycle scripts"
    );
  });

  test("keeps compiler source dependencies on the private workspace root", async () => {
    const root = await fixture({
      "package.json": {
        devDependencies: {
          "@clack/prompts": "^1.9.0",
          "@skillset/core": "workspace:*",
          "@skillset/lint": "workspace:*",
          "@skillset/provider-evidence": "workspace:*",
          "@skillset/schema": "workspace:*",
          "@skillset/toolkit": "workspace:*",
          "@skillset/transforms": "workspace:*",
          yaml: "^2.8.1",
        },
      },
    });

    expect(await sourceWorkspaceDiagnostics(root)).toEqual([]);
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ devDependencies: {} })}\n`
    );
    expect(await sourceWorkspaceDiagnostics(root)).toEqual([
      "package.json must expose dependency-free launcher source dependencies from the private workspace root: @clack/prompts, @skillset/core, @skillset/lint, @skillset/provider-evidence, @skillset/schema, @skillset/toolkit, @skillset/transforms, yaml",
    ]);
  });

  test("keeps distinct Bun CLI and Node launcher executable entries", async () => {
    const root = await fixture({
      "apps/cli/dist/cli.js": "#!/usr/bin/env bun\ncli\n",
      "apps/skillset/dist/cli.js": "#!/usr/bin/env node\nlauncher\n",
    });
    expect(await distributionBundleDiagnostics(root)).toEqual([]);
    await writeFile(
      join(root, "apps/skillset/dist/cli.js"),
      "#!/usr/bin/env bun\ncli\n"
    );
    expect(await distributionBundleDiagnostics(root)).toEqual([
      "skillset must build a Node launcher executable",
      "skillset launcher must not duplicate the @skillset/cli Bun bundle",
    ]);
  });

  test("keeps CLI distribution output ignored and untracked", async () => {
    const root = await gitFixture({
      ".gitignore": "dist/\n",
      "apps/cli/dist/cli.js": "#!/usr/bin/env bun\n",
    });
    expect(await distributionOutputGitDiagnostics(root)).toEqual([]);

    await runGit(root, "add", "-f", "apps/cli/dist/cli.js");
    expect(await distributionOutputGitDiagnostics(root)).toEqual([
      "apps/cli/dist must remain untracked",
    ]);
  });

  test("requires CLI distribution output to stay ignored", async () => {
    const root = await gitFixture({
      ".gitignore": "node_modules/\n",
      "apps/cli/dist/cli.js": "#!/usr/bin/env bun\n",
    });
    expect(await distributionOutputGitDiagnostics(root)).toEqual([
      "apps/cli/dist must remain ignored",
    ]);
  });
});

async function fixture(files: Record<string, unknown>) {
  const root = await createTestFixtureRoot("skillset-package-metadata-");
  for (const [path, value] of Object.entries(files)) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    const content =
      typeof value === "string" ? value : `${JSON.stringify(value)}\n`;
    await writeFile(destination, content);
  }
  return root;
}

async function gitFixture(files: Record<string, unknown>) {
  const root = await fixture(files);
  await runGit(root, "init", "--quiet");
  return root;
}

async function runGit(root: string, ...args: string[]) {
  const process = Bun.spawn(["git", ...args], {
    cwd: root,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([
    process.exited,
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${stderr.trim()}`);
  }
}
