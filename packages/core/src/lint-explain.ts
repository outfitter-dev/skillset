import { directReaders, transitiveReaders } from "@skillset/lint";
import type { LintExplanation, LintFactSet, LintFinding } from "@skillset/schema";

import { lintWithFacts } from "./lint-operation";
import { unitAt } from "./lint-selection";
import type { BuildGraph } from "./types";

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
