import { lintWorkspace } from "@skillset/core/internal/lint-operation";
import { loadLintPolicy } from "@skillset/core/internal/lint-policy-files";
import { loadBuildGraph } from "@skillset/core/internal/resolver";

// What a workspace's lint policy resolves to and finds, for a native binary
// that has no runtime, package manager or compiler beside it.
const [root] = process.argv.slice(2);
if (!root) {
  throw new Error("Expected a workspace root");
}
const graph = await loadBuildGraph(root);
const policy = await loadLintPolicy(root);
if (policy === undefined) {
  throw new Error("Expected a lint policy");
}
const report = await lintWorkspace(graph, { policy });
console.log(
  JSON.stringify({
    coverage: report.coverage.filter(({ ruleId }) =>
      ruleId.startsWith("example/")
    ),
    findings: report.findings,
    layers: policy,
    status: report.status,
    summary: report.policy,
  })
);
