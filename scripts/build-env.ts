import { copyFile } from "node:fs/promises";
import path from "node:path";

import manifest from "../packages/env/package.json";

const root = path.join(import.meta.dir, "..");
const packageDir = path.join(root, "packages/env");
const result = await Bun.build({
  entrypoints: [path.join(packageDir, "src/index.ts")],
  external: Object.keys(manifest.dependencies).filter(
    (name) => name !== "jsonc-parser"
  ),
  format: "esm",
  naming: "index.js",
  outdir: path.join(packageDir, "dist"),
  target: "node",
});

if (!result.success) {
  throw new AggregateError(
    result.logs,
    "Failed to build @skillset/env for Node"
  );
}

// Bundle JSONC's ESM implementation so consumers can bundle this package again
// without introducing its CommonJS entry's relative runtime requires.
await copyFile(
  path.join(
    path.dirname(Bun.resolveSync("jsonc-parser/package.json", packageDir)),
    "LICENSE.md"
  ),
  path.join(packageDir, "dist/jsonc-parser-LICENSE.md")
);
