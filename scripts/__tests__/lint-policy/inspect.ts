import { readFile } from "node:fs/promises";
import path from "node:path";

import { lintWorkspace } from "@skillset/core/internal/lint-operation";
import {
  loadLintPolicy,
  type ReadPolicyFile,
} from "@skillset/core/internal/lint-policy-files";
import { loadBuildGraph } from "@skillset/core/internal/resolver";

const TYPED = "skillset.lint.ts";
const prefix =
  'import type { LintPolicy } from "@skillset/schema";\n\nexport default ';
const suffix = " satisfies LintPolicy;";

/** The JSON inside a typed policy, which is found without running the file. */
export const readLiteral = (source: string): string => {
  const text = source.trim().replaceAll("\r\n", "\n");
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) {
    throw new Error(
      "Unsupported TypeScript: expected a default JSON literal satisfying LintPolicy"
    );
  }
  return text.slice(prefix.length, -suffix.length);
};

/** Give the production loader a typed policy as the JSON one it stands for. */
const readTypedToo =
  (root: string): ReadPolicyFile =>
  async (file) => {
    const read = (name: string) =>
      readFile(path.join(root, name), "utf-8").catch((error): undefined => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
    const text = await read(file);
    if (file === TYPED) {
      return undefined;
    }
    if (file !== "skillset.lint.json" || text !== undefined) {
      return text;
    }
    const typed = await read(TYPED);
    return typed === undefined ? undefined : readLiteral(typed);
  };

export const inspect = async (root: string) => {
  const graph = await loadBuildGraph(root);
  const policy = await loadLintPolicy(root, readTypedToo(root));
  if (policy === undefined) {
    throw new Error("Expected a lint policy");
  }
  const { findings, status } = await lintWorkspace(graph, { policy });
  return {
    findings: findings
      .filter(({ ruleId }) => ruleId.endsWith("-count"))
      .map(({ message, range, ruleId, severity }) => ({
        message,
        path: range?.path,
        ruleId,
        severity,
      })),
    layers: policy.map((layer) => layer.policy),
    status,
  };
};

if (import.meta.main) {
  const [root] = process.argv.slice(2);
  if (!root) {
    throw new Error("Expected a workspace root");
  }
  console.log(JSON.stringify(await inspect(root)));
}
