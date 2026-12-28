import { createHash } from "node:crypto";

import { capabilityRules, ruleIdsFor, settingFor, type ResolvedLintPolicy } from "@skillset/lint";
import {
  LINT_COMPARISON_SCHEMA,
  type LintChangeCause,
  type LintComparedFinding,
  type LintComparedSide,
  type LintComparisonReport,
  type LintComparisonRun,
  type LintFinding,
  type LintReport,
  type LintRuleId,
  type LintRuleSetting,
  type LintSide,
  type LintUnitSource,
} from "@skillset/schema";

import { InputValidationError } from "./input-validation-error";
import { accessOf } from "./lint-access";
import { findingsByIdentity } from "./lint-finding-identity";
import { lintObserved, observeForLint, type LintObservedWorkspace } from "./lint-operation";
import { describePolicyChanges, isPartlyWeaker, replayExamples } from "./lint-policy-effect";
import { loadLintPolicy } from "./lint-policy-files";
import { LintSnapshotError, resolveLintRevision, withLintRevision, withoutCopyPath, type LintSnapshotCopy } from "./lint-snapshot";
import { loadBuildGraph } from "./resolver";
import { workspaceRoot } from "./source-rename-paths";
import type { BuildGraph } from "./types";

export interface LintComparisonRequest {
  /** Git revisions. */
  readonly after: string;
  readonly before: string;
}

interface Side {
  readonly loaded?: { readonly graph: BuildGraph; readonly observed: LintObservedWorkspace; readonly root: string };
  readonly policy?: ResolvedLintPolicy;
  readonly said: LintComparedSide;
}

/**
 * Judge the content of two revisions by the policy of each, so that a finding
 * that went away because the policy got weaker is told apart from one that the
 * content fixed. Both revisions come from the objects in this clone, and both
 * policies are read as data from the revision they belong to. Nothing in them
 * runs, nothing is fetched, and the checkout stays as it is.
 */
export async function compareLintRevisions(givenRoot: string, { after, before }: LintComparisonRequest): Promise<LintComparisonReport> {
  const rootPath = await workspaceRoot(givenRoot);
  // Both copies have to be there while either policy judges either content.
  return withSide(rootPath, before, (then) => withSide(rootPath, after, (now) => compareSides(then, now)));
}

async function withSide<Result>(rootPath: string, revision: string, use: (side: Side) => Promise<Result>): Promise<Result> {
  let commit: string | undefined;
  let problem: LintSnapshotError;
  try {
    const found = await resolveLintRevision(rootPath, revision);
    ({ commit } = found);
    return await withLintRevision(rootPath, found, async (copy) => use(await loadSide(copy, revision, found.commit)));
  } catch (error) {
    // Only this revision can raise one here, because the callback handles its own.
    if (!(error instanceof LintSnapshotError)) throw error;
    problem = error;
  }
  return use({
    said: {
      ...(commit === undefined ? {} : { commit }),
      omitted: [],
      policy: { state: "unavailable" },
      reason: problem.message,
      revision,
      state: problem.state,
    },
  });
}

async function loadSide({ digest, omitted, rootPath: root }: LintSnapshotCopy, revision: string, commit: string): Promise<Side> {
  const resolved = await loadLintPolicy(root).then(
    (policy) => ({ policy: policy ?? [], state: policy === undefined ? "default" as const : "declared" as const }),
    (error: unknown) => {
      if (!(error instanceof InputValidationError)) throw error;
      return { reason: withoutCopyPath(error.message, root), state: "unsupported" as const };
    }
  );
  const graph = await loadBuildGraph(root).catch((error: unknown) => ({ failure: withoutCopyPath(error instanceof Error ? error.message : String(error), root) }));
  const said = {
    commit,
    digest,
    omitted,
    policy: "policy" in resolved
      ? { digest: `sha256:${createHash("sha256").update(JSON.stringify(resolved.policy)).digest("hex")}`, state: resolved.state }
      : resolved,
    revision,
  };
  const policy = "policy" in resolved ? { policy: resolved.policy } : {};
  if ("failure" in graph) return { ...policy, said: { ...said, reason: graph.failure, state: "unusable" } };
  return { ...policy, loaded: { graph, observed: await observeForLint(graph), root }, said: { ...said, state: "loaded" } };
}

/** One content under one policy. */
interface Run {
  readonly findings: ReadonlyMap<string, LintFinding>;
  readonly incomplete: ReadonlySet<LintRuleId>;
  readonly units: readonly LintUnitSource[];
}

/** `earlier` is the content that access is compared with, for the rule about wider access. */
async function run({ loaded }: Side, { policy }: Side, earlier?: Side): Promise<Run | undefined> {
  if (loaded === undefined || policy === undefined) return undefined;
  const { facts, report } = await lintObserved(loaded.graph, loaded.observed, {
    ...(earlier?.loaded === undefined ? {} : { access: accessOf(earlier.loaded.graph, earlier.loaded.observed.observation) }),
    policy,
  });
  const said = report.findings.map((finding) => ({ ...finding, message: withoutCopyPath(finding.message, loaded.root) }));
  return { findings: findingsByIdentity(said), incomplete: incompleteIn(report), units: facts.units };
}

const incompleteIn = ({ coverage }: LintReport): ReadonlySet<LintRuleId> =>
  new Set(coverage.flatMap(({ ruleId, state }) => state === "incomplete" ? [ruleId] : []));

async function compareSides(before: Side, after: Side): Promise<LintComparisonReport> {
  const then = await run(before, before);
  const contentOnly = await run(after, before, before);
  const policyOnly = await run(before, after);
  const now = await run(after, after, before);
  const runs = [
    describeRun("before", "before", then),
    describeRun("after", "before", contentOnly),
    describeRun("before", "after", policyOnly),
    describeRun("after", "after", now),
  ];
  const units = [...new Map([...then?.units ?? policyOnly?.units ?? [], ...now?.units ?? contentOnly?.units ?? []].map((unit) => [`${unit.id} ${unit.path}`, unit])).values()];
  const policyChanges = before.policy === undefined || after.policy === undefined ? undefined : describePolicyChanges(before.policy, after.policy, units);
  const examples = before.policy === undefined || after.policy === undefined ? [] : replayExamples(before.policy, after.policy);
  const { findings, unchanged }: Pick<LintComparisonReport, "findings" | "unchanged"> = then === undefined || contentOnly === undefined || policyOnly === undefined || now === undefined
    ? { findings: [] }
    : compareRuns({ contentOnly, now, policyOnly, then }, { after: after.policy ?? [], before: before.policy ?? [] });
  const isWhole = [before, after].every(({ said }) => said.omitted.length === 0) && runs.every(({ state }) => state === "complete");
  return {
    after: after.said,
    before: before.said,
    examples,
    findings,
    policyChanges: policyChanges ?? [],
    runs,
    schema: LINT_COMPARISON_SCHEMA,
    status: isWhole ? "complete" : "incomplete",
    ...(unchanged === undefined ? {} : { unchanged }),
    ...(policyChanges === undefined ? {} : {
      weaker: policyChanges.some(isPartlyWeaker) || examples.some(({ state }) => state === "dropped"),
    }),
  };
}

const describeRun = (content: LintSide, policy: LintSide, result: Run | undefined): LintComparisonRun => result === undefined
  ? { content, incomplete: [], policy, state: "unsupported" }
  : {
      content,
      findings: result.findings.size,
      incomplete: [...result.incomplete].toSorted(),
      policy,
      state: result.incomplete.size === 0 ? "complete" : "incomplete",
    };

function compareRuns(
  { contentOnly, now, policyOnly, then }: Readonly<Record<"contentOnly" | "now" | "policyOnly" | "then", Run>>,
  policies: Readonly<Record<LintSide, ResolvedLintPolicy>>
): Pick<LintComparisonReport, "findings" | "unchanged"> {
  const settingIn = (side: LintSide, units: readonly LintUnitSource[], { owners: [owner], ruleId }: LintFinding): LintRuleSetting | undefined => {
    const unit = units.find(({ id }) => id === owner);
    return unit !== undefined && ruleIdsFor(policies[side], unit.kind).includes(ruleId) ? settingFor(policies[side], ruleId, unit.path) : undefined;
  };
  let unchanged = 0;
  const findings = [...new Set([...then.findings.keys(), ...now.findings.keys(), ...contentOnly.findings.keys()])].flatMap((key): LintComparedFinding[] => {
    const [before, after, byContent, byPolicy] = [then, now, contentOnly, policyOnly].map((result) => result.findings.get(key));
    const known = before ?? after ?? byContent;
    if (known === undefined) return [];
    const isUnsure = [then, now, contentOnly, policyOnly].some(({ incomplete }) => incomplete.has(known.ruleId));
    const describe = (change: LintComparedFinding["change"], cause: LintChangeCause, shown: Pick<LintComparedFinding, "after" | "before">): LintComparedFinding => {
      const setBefore = settingIn("before", then.units, known) ?? settingIn("before", now.units, known);
      const setAfter = settingIn("after", now.units, known) ?? settingIn("after", then.units, known);
      const other = change === "removed" ? now : then;
      return {
        ...shown,
        cause: isUnsure ? "unknown" : cause,
        change,
        ruleId: known.ruleId,
        settings: { ...(setAfter === undefined ? {} : { after: setAfter }), ...(setBefore === undefined ? {} : { before: setBefore }) },
        unitsOnlyHere: known.owners.filter((owner) => !other.units.some(({ id }) => id === owner)),
      };
    };
    if (before !== undefined && after !== undefined) {
      if (saysTheSame(before, after)) {
        unchanged += 1;
        return [];
      }
      return [describe("changed", causeOfChange({ after, before, byContent, byPolicy }), { after, before })];
    }
    if (before !== undefined) return [describe("removed", causeOf(byContent === undefined, byPolicy === undefined), { before })];
    if (after !== undefined) return [describe("added", causeOf(byContent !== undefined, byPolicy !== undefined), { after })];
    return byContent === undefined ? [] : [describe("hidden", "policy", { after: byContent })];
  });
  return { findings, unchanged };
}

/** Whether two findings with one identity say the same, wherever their files and lines are now. */
const saysTheSame = (left: LintFinding, right: LintFinding): boolean => substanceOf(left) === substanceOf(right);

/** A condition of a package rule can have its values in the message alone, with the line a heading is on. */
const substanceOf = ({ actual, message, ruleId, severity, targets, threshold }: LintFinding): string => JSON.stringify([
  actual ?? null,
  Object.hasOwn(capabilityRules, ruleId) ? null : message.replaceAll(/ on line \d+/gu, ""),
  severity,
  targets?.toSorted() ?? [],
  threshold?.max ?? null,
  threshold?.unit ?? null,
]);

/** What changed a finding that both revisions have, from what each of the two makes of the earlier one alone. */
const causeOfChange = (
  { after, before, byContent, byPolicy }: Readonly<Record<"after" | "before", LintFinding>> & Readonly<Record<"byContent" | "byPolicy", LintFinding | undefined>>
): LintChangeCause => {
  const [isContent, isPolicy] = [byContent, byPolicy].map((alone) => alone !== undefined && saysTheSame(alone, after));
  if (isContent || isPolicy) return causeOf(isContent === true, isPolicy === true);
  return [byContent, byPolicy].every((alone) => alone !== undefined && saysTheSame(alone, before)) ? "together" : "both";
};

/** What did it, from what each of the two does alone. */
const causeOf = (byContent: boolean, byPolicy: boolean): LintChangeCause =>
  byContent && byPolicy ? "either" : byContent ? "content" : byPolicy ? "policy" : "together";
