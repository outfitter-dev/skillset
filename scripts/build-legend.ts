import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const legendDir = "packages/legend";
export const legendSource = "docs/reference/legend/v1";
export const legendJsonFiles = [
  "hooks.json",
  "hooks.schema.json",
] as const;

export const buildLegend = async (root: string) => {
  const packageDir = path.join(root, legendDir);
  const dist = path.join(packageDir, "dist");
  const [hooksFile, schemaFile] = legendJsonFiles;
  const hooksPath = path.join(root, legendSource, hooksFile);
  const schemaPath = path.join(root, legendSource, schemaFile);
  const [hooksJson, schema] = await Promise.all([
    readFile(hooksPath, "utf-8"),
    readFile(schemaPath, "utf-8"),
  ]);
  const declarationSource = Buffer.from(
    JSON.stringify({ ...JSON.parse(schema), title: "HooksLegend" })
  );
  const banner = "// Generated from hooks.schema.json.";
  const generated =
    await Bun.$`bun run --bun --silent json2ts --no-format --strictIndexSignatures --bannerComment ${banner} < ${declarationSource}`
      .cwd(root)
      .quiet();

  await rm(dist, { force: true, recursive: true });
  await mkdir(dist, { recursive: true });
  await Promise.all([
    copyFile(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE")),
    copyFile(hooksPath, path.join(dist, hooksFile)),
    copyFile(schemaPath, path.join(dist, schemaFile)),
    writeFile(
      path.join(dist, "hooks.js"),
      `export const hooks = JSON.parse(${JSON.stringify(hooksJson.trim())});\n`
    ),
    writeFile(
      path.join(dist, "hooks.d.ts"),
      `${generated.text()}\nexport declare const hooks: HooksLegend;\n`
    ),
  ]);
};

if (import.meta.main) {
  await buildLegend(path.join(import.meta.dir, ".."));
}
