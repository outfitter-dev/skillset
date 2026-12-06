import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

export const legendDir = "packages/legend";
export const legendSource = "docs/reference/legend/v1";

/** One published subpath per subject: data, schema, ESM export and types. */
export const legendSubjects = [
  { name: "hooks", type: "HooksLegend" },
  { name: "payloads", type: "PayloadsLegend" },
  { name: "sessions", type: "SessionsLegend" },
] as const;

export const legendJsonFiles = legendSubjects.flatMap(({ name }) => [
  `${name}.json`,
  `${name}.schema.json`,
]);

const buildSubject = async (
  root: string,
  dist: string,
  { name, type }: (typeof legendSubjects)[number]
) => {
  const dataPath = path.join(root, legendSource, `${name}.json`);
  const schemaPath = path.join(root, legendSource, `${name}.schema.json`);
  const [data, schema] = await Promise.all([
    readFile(dataPath, "utf-8"),
    readFile(schemaPath, "utf-8"),
  ]);
  const declarationSource = Buffer.from(
    JSON.stringify({ ...JSON.parse(schema), title: type })
  );
  const banner = `// Generated from ${name}.schema.json.`;
  const generated =
    await Bun.$`bun run --bun --silent json2ts --no-format --strictIndexSignatures --bannerComment ${banner} < ${declarationSource}`
      .cwd(root)
      .quiet();

  await Promise.all([
    copyFile(dataPath, path.join(dist, `${name}.json`)),
    copyFile(schemaPath, path.join(dist, `${name}.schema.json`)),
    writeFile(
      path.join(dist, `${name}.js`),
      `export const ${name} = JSON.parse(${JSON.stringify(data.trim())});\n`
    ),
    writeFile(
      path.join(dist, `${name}.d.ts`),
      `${generated.text()}\nexport declare const ${name}: ${type};\n`
    ),
  ]);
};

/**
 * Readers ride in the subject's own module, so the tarball keeps one file set
 * per subject. Each reader source has no imports; the entry binds it to the
 * legend data shipped beside it.
 */
const readerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
} as const;

/** Reader sources the build reads, relative to `legendDir`. A staged build needs each one. */
export const legendReaderSources = ["src/read-hook-payload.ts"] as const;

const appendHooksReader = async (root: string, dist: string) => {
  const [sourcePath] = legendReaderSources;
  const fileName = path.basename(sourcePath);
  const source = await readFile(path.join(root, legendDir, sourcePath), "utf-8");
  const js = ts.transpileModule(source, {
    compilerOptions: { ...readerOptions, removeComments: true },
    fileName,
  });
  const declarations = ts.transpileDeclaration(source, {
    compilerOptions: { ...readerOptions, declaration: true },
    fileName,
    reportDiagnostics: true,
  });
  if ((declarations.diagnostics?.length ?? 0) > 0) {
    throw new Error(`${fileName} needs explicit types on its exports.`);
  }
  const [data, types] = await Promise.all([
    readFile(path.join(dist, "hooks.js"), "utf-8"),
    readFile(path.join(dist, "hooks.d.ts"), "utf-8"),
  ]);
  await Promise.all([
    writeFile(
      path.join(dist, "hooks.js"),
      `import { payloads } from "./payloads.js";\n${data}${js.outputText}export const readHookPayload = (target, payload, options) =>\n  readHookPayloadWith({ hooks, payloads }, target, payload, options);\n`
    ),
    writeFile(
      path.join(dist, "hooks.d.ts"),
      `${types}${declarations.outputText}/** \`readHookPayloadWith\` bound to the legends in this package. */\nexport declare const readHookPayload: (target: "claude" | "codex" | "cursor", payload: unknown, options?: ReadHookPayloadOptions) => HookPayloadResult;\n`
    ),
  ]);
};

export const buildLegend = async (root: string) => {
  const packageDir = path.join(root, legendDir);
  const dist = path.join(packageDir, "dist");

  await rm(dist, { force: true, recursive: true });
  await mkdir(dist, { recursive: true });
  await Promise.all([
    copyFile(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE")),
    ...legendSubjects.map((subject) => buildSubject(root, dist, subject)),
  ]);
  await appendHooksReader(root, dist);
};

if (import.meta.main) {
  await buildLegend(path.join(import.meta.dir, ".."));
}
