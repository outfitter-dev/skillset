import path from "node:path";

import {
  LINT_FIX_SCHEMA,
  LintPolicyError,
  type LintFixCandidate,
  type LintFixChangedProblem,
  type LintFixProblem,
  type LintFixReport,
  type LintReport,
  type LintRuleId,
} from "@skillset/schema";

import { InputValidationError } from "./input-validation-error";
import { accessOf } from "./lint-access";
import { observeWorkspace } from "./lint-facts";
import { LintFixPatchError, readLintFixPatch } from "./lint-fix-patch";
import { readFromWorkspace } from "./lint-policy-data";
import { policyFiles } from "./lint-policy-files";
import { isRelativePathInside } from "./path";
import { loadBuildGraph } from "./resolver";
import { lintInIsolation, lintUnder } from "./source-refactor-isolation";
import { compareRefactorLint, hasFewerOwners, loadRefactorLintPolicy } from "./source-refactor-lint";
import { workspaceRoot } from "./source-rename-paths";

/**
 * Try each suggested fix against the workspace's own lint policy. A fix is a
 * patch to authored source. Each is applied and rendered alone in a disposable
 * copy, and what lint reports there is compared with what it reports now, so a
 * fix that clears one rule and breaks another is shown as a regression.
 * Nothing in the workspace is written, and no model or network is involved.
 */
export async function previewLintFixes(givenRoot: string, paths: readonly string[]): Promise<LintFixReport> {
  if (paths.length === 0) throw new InputValidationError("skillset: lint fix: give at least one patch");
  const rootPath = await workspaceRoot(givenRoot);
  const patches = [...new Set(paths.map((given) => patchPathOf(rootPath, given)))];
  const lintPolicy = await loadRefactorLintPolicy(rootPath);
  if (lintPolicy.state === "unavailable") throw new InputValidationError(`skillset: ${lintPolicy.reason}`);
  const graph = await loadBuildGraph(rootPath);
  const observation = await observeWorkspace(graph);
  // A fix can be what makes the workspace render again, so one that doesn't is still a baseline.
  const rendered = observation.render.state === "observed" ? observation.render.value : [];
  const access = accessOf(graph, observation);
  const before = await lintUnder(lintPolicy, graph, observation);
  if (before === undefined) throw new TypeError("a loaded policy gave no lint report");

  const read = readFromWorkspace(rootPath);
  const policyPaths = policyFiles(lintPolicy.policy ?? []);
  const judgePatch = async (file: string): Promise<LintFixCandidate> => {
    let files: LintFixCandidate["files"] = [];
    try {
      const text = await read(file);
      if (text === undefined) throw new LintFixPatchError(`${file} does not exist`);
      const patch = await readLintFixPatch(graph, text, policyPaths);
      ({ files } = patch);
      const { failure, lint } = await lintInIsolation(rootPath, graph, rendered, patch.operations, lintPolicy, access);
      const comparison = lint === undefined ? undefined : compare(before, lint);
      return { ...(comparison === undefined ? {} : { comparison }), files, path: file, ...stateOf(comparison, failure) };
    } catch (error) {
      if (!(error instanceof LintFixPatchError || error instanceof LintPolicyError)) throw error;
      return { files, path: file, reason: error.message, state: "unusable" };
    }
  };
  const candidates: LintFixCandidate[] = [];
  // One at a time, because each one builds a copy of the workspace.
  for (const file of patches) candidates.push(await judgePatch(file));
  const works = candidates.flatMap((candidate) => candidate.state === "works" ? [candidate.path] : []);
  return {
    baseline: { findings: before.findings.length, status: before.status },
    candidates,
    schema: LINT_FIX_SCHEMA,
    status: works.length > 0 ? "ready" : candidates.some(({ state }) => state === "incomplete") ? "incomplete" : "blocked",
    works,
  };
}

function patchPathOf(rootPath: string, given: string): string {
  const file = path.posix.normalize((path.isAbsolute(given) ? path.relative(rootPath, given) : given).replaceAll(path.sep, "/"));
  if (!isRelativePathInside(file, { path: path.posix })) {
    throw new InputValidationError(`skillset: lint fix: ${given} is outside the workspace; give a patch inside it`);
  }
  return file;
}

function compare(before: LintReport, after: LintReport): NonNullable<LintFixCandidate["comparison"]> {
  const lint = compareRefactorLint(before, after);
  if (lint.state !== "compared") throw new TypeError("two lint reports could not be compared");
  const { added, changed, removed } = lint;
  const [unjudgedBefore, unjudgedAfter] = [incompleteRules(before), incompleteRules(after)];
  const from = (rules: readonly LintRuleId[], problem: LintFixProblem): boolean => "ruleId" in problem && rules.includes(problem.ruleId);
  return {
    added: added.filter((problem) => !from(unjudgedBefore, problem)),
    changed: changed.map((pair) => ({ ...pair, worse: isWorse(pair) })),
    incomplete: unjudgedAfter,
    removed: removed.filter((problem) => !from(unjudgedAfter, problem)),
    revealed: added.filter((problem) => from(unjudgedBefore, problem)),
  };
}

const incompleteRules = ({ coverage }: LintReport): readonly LintRuleId[] =>
  coverage.flatMap(({ ruleId, state }) => state === "incomplete" ? [ruleId] : []);

/** Two problems of one rule on one unit are one that got better only when a measure or the targets say so. */
function isWorse({ after, before }: Omit<LintFixChangedProblem, "worse">): boolean {
  if (before.severity === "warning" && after.severity === "error") return true;
  const [old, now] = [targetsOf(before), targetsOf(after)];
  if (now.some((target) => !old.includes(target))) return true;
  if (hasFewerOwners(before, after)) return false;
  const [was, is] = [measureOf(before), measureOf(after)];
  return was === undefined || is === undefined ? before.message !== after.message : is > was;
}

const targetsOf = (problem: LintFixProblem): readonly string[] => "ruleId" in problem ? problem.targets ?? [] : [];

const measureOf = (problem: LintFixProblem): number | undefined => "ruleId" in problem ? problem.actual : undefined;

function stateOf(comparison: LintFixCandidate["comparison"], failure: string | undefined): Pick<LintFixCandidate, "reason" | "state"> {
  const reason = failure === undefined ? {} : { reason: failure };
  if (comparison === undefined) return { reason: failure ?? "the changed source could not be linted", state: "does-not-render" };
  const { added, changed, incomplete, removed } = comparison;
  // A rule's own finding says more than the render that failed on it.
  if (changed.some(({ worse }) => worse) || added.some((problem) => failure === undefined || "ruleId" in problem)) return { ...reason, state: "regression" };
  if (failure !== undefined) return { ...reason, state: "does-not-render" };
  if (incomplete.length > 0) return { reason: `${incomplete.join(", ")} could not judge everything`, state: "incomplete" };
  return { state: removed.length > 0 ? "works" : "no-effect" };
}
