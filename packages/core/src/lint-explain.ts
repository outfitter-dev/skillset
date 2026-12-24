import { directReaders, transitiveReaders } from "@skillset/lint";
import type { LintExplanation, LintFactSet, LintFinding, LintObservation } from "@skillset/schema";

import { explainGraphPath, type ExplainResult } from "./authoring";
import { lintWithFacts } from "./lint-operation";
import { unitAt } from "./lint-selection";
import { loadBuildGraph } from "./resolver";
import type { BuildGraph, SkillsetOptions } from "./types";

export type ExplainedPath = ExplainResult & { readonly lint: LintObservation<LintExplanation> };

/**
 * `explainPath` with what lint knows about the path, from one loaded graph.
 * Lint also recognizes source that no lock entry names: a shared file, which
 * renders only inside its readers, and a skill's evals, which do not render.
 */
export async function explainWithLint(
  rootPath: string,
  inputPath: string,
  options: SkillsetOptions = {}
): Promise<ExplainedPath> {
  const graph = await loadBuildGraph(rootPath, options);
  const result = await explainGraphPath(graph, rootPath, inputPath, options);
  const value = await explainLint(graph, result.path, result.entries.map(({ sourcePath }) => sourcePath));
  const lint = { state: "observed", value } as const;
  if (result.kind !== "unknown" && value.units.length > 0) return { ...result, lint };
  if (value.readers.state === "observed") {
    return result.kind === "unknown"
      ? { ...result, kind: "source-shared", lint, notes: ["Shared source; it renders inside the units that read it."] }
      : { ...result, lint };
  }
  if (value.facts.some(({ sources }) => sources.includes(result.path))) {
    return { ...result, kind: "source-skill", lint, notes: ["Evals for this skill; they don't render."] };
  }
  return { ...result, lint: { reason: "lint does not measure this path", state: "absent" } };
}

/**
 * What the lint operation measured and found for the unit at `file`, and for
 * the units that read it. For a path that lint does not know, such as a
 * rendered file, pass its authored sources as `sources`.
 */
export async function explainLint(
  graph: BuildGraph,
  file: string,
  sources: readonly string[] = []
): Promise<LintExplanation> {
  const { facts, report } = await lintWithFacts(graph);
  const known = unitAt(facts, file);
  const units = new Set(
    (known === undefined ? sources : [file]).flatMap((source) => unitAt(facts, source)?.id ?? [])
  );
  return {
    facts: facts.facts.filter(({ owners }) => owners.some((owner) => units.has(owner))),
    findings: report.findings.filter((finding) =>
      finding.owners.some((owner) => units.has(owner)) || contributesTo(facts, file, finding)
    ),
    readers: readersOf(facts, file),
    status: report.status,
    units: facts.units.filter(({ id }) => units.has(id)).map(({ id }) => id),
  };
}

/** Whether `file` is one of the finding's contributors, or text that one of them includes. */
function contributesTo({ references }: LintFactSet, file: string, { contributors = [], owners }: LintFinding): boolean {
  return contributors.some(({ path }) =>
    path === file ||
    references.edges.some((edge) =>
      edge.kind === "inline" && "path" in edge.to && edge.to.path === file &&
      owners.includes(edge.owner) && edge.chain[1] === path
    )
  );
}

function readersOf({ references }: LintFactSet, file: string): LintExplanation["readers"] {
  const direct = directReaders(references, file);
  const transitive = transitiveReaders(references, file);
  if (direct.state !== "observed") return direct;
  if (transitive.state !== "observed") return transitive;
  if (transitive.value.length === 0) return { reason: "no unit reads this file as shared text", state: "absent" };
  const included = references.edges.find((edge) =>
    edge.kind === "inline" && "path" in edge.to && edge.to.path === file
  );
  return {
    state: "observed",
    value: {
      ...(included?.characters === undefined ? {} : { characters: included.characters }),
      direct: direct.value,
      ...(included?.lines === undefined ? {} : { lines: included.lines }),
      transitive: transitive.value,
    },
  };
}
