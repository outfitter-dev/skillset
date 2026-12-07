import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gitSafeEnv } from "../packages/core/src/git-env";
import {
  buildLegend,
  legendDir,
  legendJsonFiles,
  legendSource,
  legendSubjects,
} from "./build-legend";

const root = path.join(import.meta.dir, "..");
export const verifyTarball = async (
  tarball: string,
  ref: string,
  expectedManifest: Record<string, unknown>,
  publicSource?: ReadonlyMap<string, Buffer>
) => {
  const files = await new Bun.Archive(
    Bun.gunzipSync(await Bun.file(tarball).bytes())
  ).files();
  const packedHooks: { targets: string[] } = await files
    .get("package/dist/hooks.json")
    ?.json();
  const modules = ["index", ...packedHooks.targets];
  assert.deepEqual(
    [...files.keys()].toSorted(),
    [
      "package/LICENSE",
      "package/README.md",
      "package/package.json",
      ...modules.flatMap((name) =>
        [".d.ts", ".js"].map((extension) => `package/dist/${name}${extension}`)
      ),
      ...legendSubjects.flatMap(({ name }) =>
        [".d.ts", ".js", ".json", ".schema.json"].map(
          (extension) => `package/dist/${name}${extension}`
        )
      ),
    ].toSorted()
  );
  const manifest = await files.get("package/package.json")?.json();
  assert.equal(manifest?.name, "@skillset/legend");
  assert.deepEqual(manifest, expectedManifest);
  assert.deepEqual(
    manifest.exports,
    Object.fromEntries([
      [".", { types: "./dist/index.d.ts", import: "./dist/index.js" }],
      ...packedHooks.targets.map((name) => [
        `./${name}`,
        { types: `./dist/${name}.d.ts`, import: `./dist/${name}.js` },
      ]),
      ...legendSubjects.flatMap(({ name }) => [
        [
          `./${name}`,
          { types: `./dist/${name}.d.ts`, import: `./dist/${name}.js` },
        ],
        [`./${name}.json`, `./dist/${name}.json`],
        [`./${name}.schema.json`, `./dist/${name}.schema.json`],
      ]),
    ])
  );
  for (const key of [
    "bin",
    "bundleDependencies",
    "bundledDependencies",
    "dependencies",
    "devDependencies",
    "overrides",
    "optionalDependencies",
    "peerDependencies",
    "scripts",
  ]) {
    assert.equal(
      Object.hasOwn(manifest, key),
      false,
      `Unexpected ${key} in packed manifest`
    );
  }

  const gitEnv = gitSafeEnv();
  await Promise.all(
    legendJsonFiles.map(async (name) => {
      const blob = `${ref}:${legendSource}/${name}`;
      const [{ stdout: source }, packed] = await Promise.all([
        Bun.$`git cat-file blob ${blob}`.cwd(root).env(gitEnv).quiet(),
        files.get(`package/dist/${name}`)?.arrayBuffer(),
      ]);
      assert.ok(
        packed && source.equals(Buffer.from(packed)),
        `${name} differs from ${blob}`
      );
      if (publicSource) {
        assert.ok(
          source.equals(publicSource.get(name) ?? Buffer.alloc(0)),
          `${blob} differs from public Git`
        );
      }
      console.error(
        `skillset: packed ${name} matches ${ref} (SHA-256 ${createHash("sha256").update(source).digest("hex")})`
      );
    })
  );
};

export const checkConsumer = async (
  runtime: "bun" | "node",
  scratch: string,
  packageSpec: string,
  published?: { version: string; source: ReadonlyMap<string, Buffer> }
) => {
  const cwd = path.join(scratch, runtime);
  const executable =
    runtime === "node"
      ? (process.env.SKILLSET_LEGEND_NODE ?? runtime)
      : runtime;
  await mkdir(cwd);
  await Promise.all([
    writeFile(
      path.join(cwd, "package.json"),
      '{"name":"legend-consumer","private":true,"type":"module"}\n'
    ),
    writeFile(
      path.join(cwd, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          noEmit: true,
          noUncheckedIndexedAccess: false,
          strict: true,
          types: [],
        },
        files: ["types.mts"],
      })
    ),
    ...["check.mjs", "types.mts"].map((file) =>
      copyFile(
        path.join(root, "scripts/fixtures/legend-consumer", file),
        path.join(cwd, file)
      )
    ),
  ]);

  const registry = "https://registry.npmjs.org";
  const install =
    runtime === "node"
      ? Bun.$`npm install ${published ? "--prefer-online" : "--offline"} --registry=${registry} --ignore-scripts --no-audit --no-fund ${packageSpec}`
      : Bun.$`bun add --no-cache --ignore-scripts --registry ${registry} ${packageSpec}`;
  await install.cwd(cwd).quiet();
  if (published) {
    const installedDir = path.join(cwd, "node_modules/@skillset/legend");
    const manifest = await Bun.file(
      path.join(installedDir, "package.json")
    ).json();
    assert.equal(manifest.version, published.version);
    for (const [name, source] of published.source) {
      const installed = await readFile(path.join(installedDir, "dist", name));
      assert.ok(
        installed.equals(source),
        `Installed ${name} differs from public Git`
      );
    }
  }
  await Bun.$`${executable} check.mjs`.cwd(cwd);
  await Bun.$`bun ${path.join(root, "node_modules/typescript/bin/tsc")} --project tsconfig.json`.cwd(
    cwd
  );
  const version = await Bun.$`${executable} --version`.cwd(cwd).quiet();
  console.error(
    `skillset: @skillset/legend passed clean ${runtime} ${version.text().trim()} ESM and TypeScript checks`
  );
};

export async function packLegend(packageDir: string, smoke: string) {
  await Bun.$`bun pm pack --destination ${smoke} --quiet --ignore-scripts`.cwd(
    packageDir
  );
  const entries = await readdir(smoke);
  const tarballs = entries.filter((entry) => entry.endsWith(".tgz"));
  const [file] = tarballs;
  if (!file || tarballs.length !== 1) {
    throw new Error("Expected one @skillset/legend tarball");
  }
  return path.join(smoke, file);
}

if (import.meta.main) {
  const smoke = await mkdtemp(path.join(tmpdir(), "skillset-legend-pack-"));
  try {
    await buildLegend(root);
    const packageDir = path.join(root, legendDir);
    const tarball = await packLegend(packageDir, smoke);
    const manifest = await Bun.file(
      path.join(packageDir, "package.json")
    ).json();
    assert.equal(manifest.private, true, "Legend publishing is not enabled");
    const ref = (
      await Bun.$`git rev-parse HEAD`.cwd(root).env(gitSafeEnv()).quiet()
    )
      .text()
      .trim();
    await verifyTarball(tarball, ref, manifest);
    await checkConsumer("node", smoke, tarball);
    await checkConsumer("bun", smoke, tarball);
  } finally {
    await rm(smoke, { force: true, recursive: true });
  }
}
