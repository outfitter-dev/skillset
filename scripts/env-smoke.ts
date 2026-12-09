import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dir, "..");
const smoke = await mkdtemp(path.join(tmpdir(), "skillset-env-pack-"));
try {
  await Bun.$`bun pm pack --destination ${smoke} --quiet`.cwd(
    path.join(root, "packages/env")
  );
  const entries = await readdir(smoke);
  const tarballs = entries.filter((file) => file.endsWith(".tgz"));
  assert.equal(tarballs.length, 1);
  const [tarball] = tarballs;
  assert.ok(tarball);
  const archive = path.join(smoke, tarball);
  const files = await new Bun.Archive(
    Bun.gunzipSync(await Bun.file(archive).bytes())
  ).files();
  for (const file of [
    "LICENSE",
    "NOTICE.md",
    "src/index.ts",
    "dist/index.js",
    "dist/types/index.d.ts",
    "dist/jsonc-parser-LICENSE.md",
  ]) {
    assert.ok(files.has(`package/${file}`), `Missing packed ${file}`);
  }
  const packedJsoncLicense = files.get("package/dist/jsonc-parser-LICENSE.md");
  assert.ok(packedJsoncLicense);
  const jsoncDirectory = path.dirname(
    Bun.resolveSync(
      "jsonc-parser/package.json",
      path.join(root, "packages/env")
    )
  );
  assert.deepEqual(
    Buffer.from(await packedJsoncLicense.arrayBuffer()),
    await readFile(path.join(jsoncDirectory, "LICENSE.md"))
  );
  const packedManifest = files.get("package/package.json");
  assert.ok(packedManifest);
  const manifest = await packedManifest.json();
  assert.notEqual(manifest.private, true, "Env must be publishable");
  assert.equal(manifest.publishConfig?.access, "public");
  assert.equal(manifest.dependencies["@skillset/core"], undefined);

  await Promise.all(
    ["node", "bun"].map(async (runtime) => {
      const cwd = path.join(smoke, runtime);
      await mkdir(cwd);
      await writeFile(
        path.join(cwd, "package.json"),
        '{"name":"env-consumer","private":true,"type":"module"}\n'
      );
      await copyFile(
        path.join(root, "scripts/fixtures/env-consumer/check.mjs"),
        path.join(cwd, "check.mjs")
      );
      await Bun.$`bun add --ignore-scripts ${archive}`.cwd(cwd).quiet();
      const dependencies = await Bun.$`bun pm ls --all`.cwd(cwd).quiet();
      assert.ok(!dependencies.text().includes("@skillset/core"));
      await Bun.$`${runtime} check.mjs`.cwd(cwd);
      console.error(
        `skillset: packed @skillset/env passed the ${runtime} consumer`
      );
    })
  );
  const nodeConsumer = path.join(smoke, "node");
  await copyFile(
    path.join(root, "scripts/fixtures/env-consumer/check.ts"),
    path.join(nodeConsumer, "check.ts")
  );
  const compiler = path.join(
    path.dirname(Bun.resolveSync("typescript/package.json", root)),
    "bin/tsc"
  );
  const bunTypes = path.dirname(Bun.resolveSync("@types/bun/package.json", root));
  const nodeTypes = path.dirname(
    Bun.resolveSync("@types/node/package.json", bunTypes)
  );
  for (const resolution of ["nodenext", "bundler"]) {
    const module = resolution === "nodenext" ? "nodenext" : "esnext";
    await Bun.$`bun ${compiler} --strict --noEmit --target es2023 --module ${module} --moduleResolution ${resolution} --types node --typeRoots ${path.dirname(nodeTypes)} check.ts`.cwd(
      nodeConsumer
    );
    console.error(
      `skillset: packed @skillset/env passed the strict ${resolution} TypeScript consumer`
    );
  }

  const bundledRun = path.join(smoke, "bundled-run");
  await mkdir(bundledRun);
  const bundledEntry = path.join(bundledRun, "check.mjs");
  await Bun.$`bun build check.mjs --target=node --outfile=${bundledEntry}`.cwd(
    nodeConsumer
  );
  await Bun.$`node check.mjs`.cwd(bundledRun);
  console.error(
    "skillset: packed @skillset/env passed the bundled Node consumer"
  );
} finally {
  await rm(smoke, { force: true, recursive: true });
}
