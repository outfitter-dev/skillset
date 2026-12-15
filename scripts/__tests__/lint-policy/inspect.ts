import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

import { loadBuildGraph } from "@skillset/core/internal/resolver";
import { runCountPolicy } from "@skillset/lint";
import { countRules, parseLintPolicy } from "@skillset/schema";
import { parseDocument } from "yaml";

const prefix =
  'import type { LintPolicy } from "@skillset/schema";\n\nexport default ';
const suffix = " satisfies LintPolicy;";

const readData = (body: string, json: boolean): unknown => {
  const data = json ? JSON.parse(body) : undefined;
  const document = parseDocument(body);
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue) {
    throw issue;
  }
  return json ? data : document.toJS({ maxAliasCount: 0 });
};

export const readLiteral = (source: string): unknown => {
  const text = source.trim().replaceAll("\r\n", "\n");
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) {
    throw new Error(
      "Unsupported TypeScript: expected a default JSON literal satisfying LintPolicy"
    );
  }
  const body = text.slice(prefix.length, -suffix.length);
  // JSON.parse rejects expressions. YAML's unique-key check catches duplicate budgets.
  return readData(body, true);
};

export const inspect = async (root: string) => {
  const names = [
    "skillset.lint.ts",
    "skillset.lint.yaml",
    "skillset.lint.json",
  ];
  const candidates = await Promise.all(
    names.map(async (name) => {
      const file = path.join(root, name);
      const stat = await lstat(file).catch((error) => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
      if (!stat) {
        return;
      }
      if (!stat.isFile()) {
        throw new Error(`Expected a regular file: ${name}`);
      }
      return file;
    })
  );
  const files = candidates.filter(Boolean);
  const [file] = files;
  if (!file || files.length !== 1) {
    throw new Error("Expected exactly one lint policy file");
  }
  const text = await readFile(file, "utf-8");
  const policy = parseLintPolicy(
    file.endsWith(".ts")
      ? readLiteral(text)
      : readData(text, file.endsWith(".json")),
    countRules
  );
  const graph = await loadBuildGraph(root);
  const diagnostics = runCountPolicy(countRules, policy, [
    {
      facts: { pluginCount: graph.plugins.length },
      kind: "workspace",
      path: "skillset.yaml",
    },
    ...graph.plugins.map((plugin) => ({
      facts: { skillCount: plugin.skills.length },
      kind: "plugin" as const,
      path: path
        .relative(graph.rootPath, plugin.configPath)
        .replaceAll("\\", "/"),
    })),
  ]);
  return { diagnostics, policy };
};

if (import.meta.main) {
  const [root] = process.argv.slice(2);
  if (!root) {
    throw new Error("Expected a workspace root");
  }
  console.log(JSON.stringify(await inspect(root)));
}
