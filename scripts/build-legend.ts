import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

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

export const buildLegend = async (root: string) => {
  const packageDir = path.join(root, legendDir);
  const dist = path.join(packageDir, "dist");

  await rm(dist, { force: true, recursive: true });
  await mkdir(dist, { recursive: true });
  await Promise.all([
    copyFile(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE")),
    ...legendSubjects.map((subject) => buildSubject(root, dist, subject)),
  ]);
};

if (import.meta.main) {
  await buildLegend(path.join(import.meta.dir, ".."));
}
