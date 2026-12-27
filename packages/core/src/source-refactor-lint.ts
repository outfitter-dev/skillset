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
 * The same targets are matched first, because some rules report each target on
 * its own. What is left is matched when one side's targets include the other's,
 * as when a skill was over a limit on one target and is now over it on two.
 * There too, two that say the same come first, so the order of a report does
 * not decide which finding spread and which one went away. Last, a problem that
 * several units share is the same one when only some of them still have it, as
 * when one of three skills with the same description gets its own.
 */
export function compareRefactorLint(before: LintReport, after: LintReport): SourceRefactorLint {
  const [old, now] = [before, after].map(({ findings, unrecognized }): readonly Problem[] => [...findings, ...unrecognized]);
  const same = pair(old ?? [], now ?? [], contentOf);
  const near = pair(same.removed, same.added, (problem) => JSON.stringify([subjectOf(problem), targetsOf(problem)]));
  const said = pair(near.removed, near.added, (problem) => JSON.stringify([subjectOf(problem), messageOf(problem)]), overlap);
  const spread = pair(said.removed, said.added, subjectOf, overlap);
  const shrunk = pair(spread.removed, spread.added, ruleOf, (earlier, later) => hasFewerOwners(earlier, later) && overlap(earlier, later));
  return {
    added: shrunk.added,
    changed: [...near.pairs, ...said.pairs, ...spread.pairs, ...shrunk.pairs],
    incomplete: [...new Set([before, after].flatMap(({ coverage }) => coverage.flatMap(({ ruleId, state }) => (state === "incomplete" ? [ruleId] : []))))].toSorted(),
    removed: shrunk.removed,
    state: "compared",
  };
}

function pair(
  before: readonly Problem[],
  after: readonly Problem[],
  keyOf: (problem: Problem) => string,
  matches: (earlier: Problem, later: Problem) => boolean = () => true
) {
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
    const others = waiting.get(keyOf(problem)) ?? [];
    const index = others.findIndex((other) => matches(other, problem));
    const [earlier] = index === -1 ? [] : others.splice(index, 1);
    if (earlier === undefined) added.push(problem);
    else pairs.push({ after: problem, before: earlier });
  }
  const left = new Set([...waiting.values()].flat());
  return { added, pairs, removed: before.filter((problem) => left.has(problem)) };
}

const contentOf = (problem: Problem): string =>
  JSON.stringify("ruleId" in problem ? { ...problem, message: messageOf(problem), range: problem.range?.path } : problem);

/** What a problem says, without the line that a heading is on. The quote before it closes the heading's own text. */
const messageOf = ({ message }: Problem): string => message.replaceAll(/(?<=(?<!\\)") on line \d+/gu, "");

const subjectOf = (problem: Problem): string =>
  JSON.stringify("ruleId" in problem
    ? [problem.ruleId, problem.code, problem.owners, problem.featureId, problem.range?.path]
    : [problem.code, problem.featureId, problem.path]);

const ruleOf = (problem: Problem): string => JSON.stringify("ruleId" in problem ? [problem.ruleId, problem.code] : [problem.code]);

const ownersOf = (problem: Problem): readonly string[] => ("ruleId" in problem ? problem.owners : []);

/** The later one is about some of the units the earlier one is about, and no other. */
export const hasFewerOwners = (earlier: Problem, later: Problem): boolean =>
  ownersOf(later).length < ownersOf(earlier).length && includesEvery(ownersOf(earlier), ownersOf(later));

const targetsOf = (problem: Problem): readonly string[] => ("ruleId" in problem ? problem.targets ?? [] : []);

/** One side's targets include the other's. */
const overlap = (earlier: Problem, later: Problem): boolean =>
  includesEvery(targetsOf(earlier), targetsOf(later)) || includesEvery(targetsOf(later), targetsOf(earlier));

/** An empty list is not a smaller one: a finding without targets is about the source. */
const includesEvery = (all: readonly string[], some: readonly string[]): boolean => some.length > 0 && some.every((target) => all.includes(target));
