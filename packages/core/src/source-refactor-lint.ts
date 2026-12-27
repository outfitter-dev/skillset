/* eslint-disable func-style -- The comparison comes first and its helpers after it. */

import type { ResolvedLintPolicy } from "@skillset/lint";
import type { LintFinding, LintReport, LintUnrecognized } from "@skillset/schema";

import { InputValidationError } from "./input-validation-error";
import { loadLintPolicy } from "./lint-policy-files";
import type { SourceRefactorLint } from "./source-refactor-types";

/** The workspace's lint policy, or why it can't be used. A plan with a policy that lint refuses still shows every other part. */
export type RefactorLintPolicy =
  | { readonly policy: ResolvedLintPolicy | undefined; readonly state: "loaded" }
  | { readonly reason: string; readonly state: "unavailable" };

export async function loadRefactorLintPolicy(rootPath: string): Promise<RefactorLintPolicy> {
  try {
    return { policy: await loadLintPolicy(rootPath), state: "loaded" };
  } catch (error) {
    if (!(error instanceof InputValidationError)) throw error;
    return { reason: error.message.replace(/^skillset: /u, ""), state: "unavailable" };
  }
}

type Problem = LintFinding | LintUnrecognized;

/**
 * What the change does to the lint report. A problem is the same one before
 * and after when everything it says is the same, wherever in its file it now
 * is. Of the rest, two that the same rule reports for the same units and file
 * are one that changed, such as a body that was too long and is longer now.
 */
export function compareRefactorLint(before: LintReport, after: LintReport): SourceRefactorLint {
  const [old, now] = [before, after].map(({ findings, unrecognized }): readonly Problem[] => [...findings, ...unrecognized]);
  const same = pair(old ?? [], now ?? [], contentOf);
  const near = pair(same.removed, same.added, subjectOf);
  return {
    added: near.added,
    changed: near.pairs,
    incomplete: [...new Set([before, after].flatMap(({ coverage }) => coverage.flatMap(({ ruleId, state }) => (state === "incomplete" ? [ruleId] : []))))].toSorted(),
    removed: near.removed,
    state: "compared",
  };
}

function pair(before: readonly Problem[], after: readonly Problem[], keyOf: (problem: Problem) => string) {
  const waiting = new Map<string, Problem[]>();
  for (const problem of before) {
    const key = keyOf(problem);
    const others = waiting.get(key);
    if (others === undefined) waiting.set(key, [problem]);
    else others.push(problem);
  }
  const added: Problem[] = [];
  const pairs: { readonly after: Problem; readonly before: Problem }[] = [];
  for (const problem of after) {
    const earlier = waiting.get(keyOf(problem))?.shift();
    if (earlier === undefined) added.push(problem);
    else pairs.push({ after: problem, before: earlier });
  }
  const left = new Set([...waiting.values()].flat());
  return { added, pairs, removed: before.filter((problem) => left.has(problem)) };
}

const contentOf = (problem: Problem): string =>
  JSON.stringify("ruleId" in problem ? { ...problem, range: problem.range?.path } : problem);

const subjectOf = (problem: Problem): string =>
  JSON.stringify("ruleId" in problem
    ? [problem.ruleId, problem.code, problem.owners, problem.featureId, problem.range?.path, problem.targets]
    : [problem.code, problem.featureId, problem.path]);
