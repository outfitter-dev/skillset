import {
  LINT_FACT_LIST_SCHEMA,
  LINT_PACKAGE_SUBJECTS,
  lintFactMeanings,
  lintFacts,
  type LintFact,
  type LintFactEntry,
  type LintFactId,
  type LintFactKind,
  type LintFactListing,
  type LintFactPresence,
  type LintPhase,
  type LintScope,
} from "@skillset/schema";

import { lintObserved, observeForLint } from "./lint-operation";
import type { BuildGraph } from "./types";

const kindOf = (id: LintFactId): LintFactKind => {
  const { unit } = lintFacts[id];
  return unit === "text" || unit === "headings" ? unit : "number";
};

const READ_AS = { headings: "heading", number: "fact", text: "property" } as const;

/** One fact as a rule names it, without anything measured. */
export function describeLintFact(id: LintFactId): Omit<LintFactEntry, "workspace"> {
  const { phases, scope, unit } = lintFacts[id];
  const kind = kindOf(id);
  const canRead = LINT_PACKAGE_SUBJECTS.some((subject) => subject === scope);
  return {
    id,
    kind,
    meaning: lintFactMeanings[id],
    name: id.slice(scope.length + 1),
    phases,
    ...(canRead ? { readAs: READ_AS[kind] } : {}),
    subject: scope,
    unit,
  };
}

/** The facts of one subject, or of every subject, in the order of their ids. */
export const describeLintFacts = (subject?: LintScope): readonly Omit<LintFactEntry, "workspace">[] =>
  (Object.keys(lintFacts) as LintFactId[]).toSorted().flatMap((id) =>
    subject === undefined || lintFacts[id].scope === subject ? [describeLintFact(id)] : []
  );

function presenceOf(facts: readonly LintFact[], phase: LintPhase): LintFactPresence {
  const of = <State extends LintFact["observation"]["state"]>(state: State) =>
    facts.filter((fact) => fact.observation.state === state);
  const [first] = of("observed");
  const [gap] = of("unavailable");
  return {
    absent: of("absent").length,
    observed: of("observed").length,
    phase,
    ...(first?.observation.state === "observed" ? {
      sample: {
        ...(first.artifact === undefined ? {} : { artifact: first.artifact.path }),
        owners: first.owners,
        sources: first.sources,
        value: first.observation.value,
      },
    } : {}),
    unavailable: of("unavailable").length,
    ...(gap?.observation.state === "unavailable" ? { unavailableReason: gap.observation.reason } : {}),
  };
}

/**
 * Every fact a lint rule can read, with what one loaded workspace has for
 * each: how many values were read, how many don't exist, how many could not be
 * read, and one value that was. The workspace is rendered and measured once,
 * as lint does it, and nothing is written.
 *
 * A workspace that can't be rendered still gets the whole list. The listing is
 * then `incomplete` and says why, and no rendered value counts as read.
 */
export async function listLintFacts(graph: BuildGraph): Promise<LintFactListing> {
  const observed = await observeForLint(graph);
  // The report is not used. The call gives the render's error in the words lint reports it.
  const { facts, renderFailure } = await lintObserved(graph, observed);
  const entries = describeLintFacts().map((entry): LintFactEntry => ({
    ...entry,
    workspace: entry.phases.map((phase) =>
      presenceOf(facts.facts.filter((fact) => fact.id === entry.id && fact.phase === phase), phase)
    ),
  }));
  const incomplete = renderFailure !== undefined ||
    entries.some(({ workspace }) => workspace.some(({ unavailable }) => unavailable > 0));
  return {
    facts: entries,
    ...(renderFailure === undefined ? {} : { renderFailure }),
    schema: LINT_FACT_LIST_SCHEMA,
    status: incomplete ? "incomplete" : "complete",
  };
}
