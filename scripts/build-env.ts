import { mkdirSync, writeFileSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

import manifest from "../packages/env/package.json";
import { buildLegend } from "./build-legend";

const root = path.join(import.meta.dir, "..");
const packageDir = path.join(root, "packages/env");

// Build the workspace legend data before bundling and emitting declarations.
await buildLegend(root);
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


await rm(path.join(packageDir, "dist/types"), { force: true, recursive: true });

// Emit declarations independently of the host implementation so TypeScript
// consumers need only the public API's types, including in NodeNext projects.
const declarations = ts.createProgram(
  [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: packageDir })].map((file) =>
    path.join(packageDir, file)
  ),
  {
    declaration: true,
    emitDeclarationOnly: true,
    esModuleInterop: true,
    exactOptionalPropertyTypes: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmitOnError: true,
    noUncheckedIndexedAccess: true,
    outDir: path.join(packageDir, "dist/types"),
    rootDir: path.join(packageDir, "src"),
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2023,
    types: ["bun"],
  }
);
const emitted = declarations.emit(undefined, (file, source) => {
  // TypeScript preserves extensionless source imports in emitted declarations.
  // Node ESM resolution requires their runtime .js spelling.
  const text = source.replace(
    /(\bfrom\s+|\bimport\()(["'])(\.{1,2}\/[^"']+)\2/gu,
    (match, prefix: string, quote: string, specifier: string) =>
      path.extname(specifier) ? match : prefix + quote + specifier + ".js" + quote
  );
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
});
const diagnostics = [...ts.getPreEmitDiagnostics(declarations), ...emitted.diagnostics];
if (emitted.emitSkipped || diagnostics.length > 0) {
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => root,
      getNewLine: () => "\n",
    })
  );
}
