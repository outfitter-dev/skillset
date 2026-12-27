import { createHash } from "node:crypto";
import path from "node:path";

import type { ResolvedLintPolicy } from "@skillset/lint";
import {
  LINT_REPLAY_SCHEMA,
  LintPolicyError,
  type LintFinding,
  type LintReplayChange,
  type LintReplayInput,
  type LintReplayReport,
  type LintReplayRule,
  type LintReplayRuleComparison,
  type LintReplaySnapshot,
  type LintRuleId,
  type LintSkip,
} from "@skillset/schema";

import { InputValidationError } from "./input-validation-error";
import { readLintDraft, type LintDraftSource } from "./lint-draft";
import { findingsByIdentity } from "./lint-finding-identity";
import { lintObserved, observeForLint } from "./lint-operation";
import { readFromWorkspace } from "./lint-policy-data";
import { LintSnapshotError, resolveLintRevision, withLintFixture, withLintRevision, withoutCopyPath, type LintSnapshotCopy } from "./lint-snapshot";
import { isRelativePathInside } from "./path";
import { loadBuildGraph } from "./resolver";
import { workspaceRoot } from "./source-rename-paths";

export interface LintReplayRequest {
  /** The draft, as a path from the workspace root. */
  readonly draftPath: string;
  /** Directories in the workspace that are workspaces themselves. */
  readonly fixtures: readonly string[];
  /** Git revisions, in the order to compare them. */
  readonly revisions: readonly string[];
}

/**
 * Judge pinned snapshots of a workspace with the rules of one draft, as the
 * draft and its packages are now. A revision comes from the objects in this
 * clone and a fixture from the working tree. Each is copied to a temporary
 * directory, where it is loaded, rendered, and measured as data, and then
 * removed. The policy a snapshot had is not used. Nothing in it runs, nothing
 * is fetched, and the checkout stays as it is.
 */
export async function replayLintDraft(givenRoot: string, { draftPath, fixtures, revisions }: LintReplayRequest): Promise<LintReplayReport> {
  if (fixtures.length + revisions.length === 0) throw new InputValidationError("skillset: lint replay: give at least one revision or fixture");
  const rootPath = await workspaceRoot(givenRoot);
  const directories = [...new Set(fixtures.map((given) => fixtureOf(rootPath, given)))];
  const draft = await draftOf(rootPath, draftPath);

  // One at a time, because each is a whole copy of the workspace.
  const past: LintReplaySnapshot[] = [];
  for (const revision of revisions) {
    // One that is given again is compared again, and not judged again.
    past.push(past[revisions.indexOf(revision)] ?? await judgeRevision(rootPath, draft, revision));
  }
  const others: LintReplaySnapshot[] = [];
  for (const fixture of directories) {
    others.push(await judged({ kind: "fixture", path: fixture }, () => withLintFixture(rootPath, fixture, (copy) => judge(draft, copy))));
  }
  const snapshots = [...past, ...others];
  const ruleIds = Object.keys(draft.rules).toSorted() as LintRuleId[];
  return {
    comparisons: past.slice(1).map((to, index) => {
      const from = past[index] ?? to;
      return { from: nameOf(from), rules: ruleIds.map((ruleId) => compareRule(ruleId, from, to)), to: nameOf(to) };
    }),
    draft: {
      digest: `sha256:${createHash("sha256").update(JSON.stringify([draft.text, draft.packages])).digest("hex")}`,
      packages: draft.packages.map(({ identity }) => identity),
      path: draft.path,
      rules: draft.rules,
    },
    schema: LINT_REPLAY_SCHEMA,
    snapshots,
    status: snapshots.every(({ state }) => state === "judged") ? "complete" : "incomplete",
  };
}

async function draftOf(rootPath: string, draftPath: string): Promise<LintDraftSource> {
  try {
    return await readLintDraft(rootPath, readFromWorkspace(rootPath), draftPath, ({ problem }) => {
      if (problem !== undefined) throw new LintPolicyError(problem);
    });
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new InputValidationError(`skillset: lint replay: ${error.message}`, { cause: error });
  }
}

function fixtureOf(rootPath: string, given: string): string {
  const directory = path.posix.normalize((path.isAbsolute(given) ? path.relative(rootPath, given) || "." : given).replaceAll(path.sep, "/")).replace(/\/$/u, "");
  if (directory !== "." && !isRelativePathInside(directory, { path: path.posix })) {
    throw new InputValidationError(`skillset: lint replay: ${given} is outside the workspace; a fixture is a directory inside it`);
  }
  return directory;
}

type Judged = Omit<LintReplaySnapshot, "input">;

async function judgeRevision(rootPath: string, draft: LintDraftSource, revision: string): Promise<LintReplaySnapshot> {
  let commit: string | undefined;
  const result = await judged({ kind: "revision", revision }, async () => {
    const found = await resolveLintRevision(rootPath, revision);
    ({ commit } = found);
    return withLintRevision(rootPath, found, (copy) => judge(draft, copy));
  });
  return commit === undefined ? result : { ...result, input: { commit, kind: "revision", revision } };
}

async function judged(input: LintReplayInput, run: () => Promise<Judged>): Promise<LintReplaySnapshot> {
  try {
    return { input, ...await run() };
  } catch (error) {
    if (!(error instanceof LintSnapshotError)) throw error;
    return { input, omitted: [], reason: error.message, rules: [], state: error.state, units: [] };
  }
}

async function judge(draft: LintDraftSource, { digest, omitted, rootPath: copy }: LintSnapshotCopy): Promise<Judged> {
  const inWords = (text: string): string => withoutCopyPath(text, copy);
  const ruleIds = Object.keys(draft.rules).toSorted() as LintRuleId[];
  const graph = await loadBuildGraph(copy).catch((error: unknown) => ({ failure: inWords(error instanceof Error ? error.message : String(error)) }));
  if ("failure" in graph) return { digest, omitted, reason: graph.failure, rules: [], state: "unusable", units: [] };
  const observed = await observeForLint(graph);
  const { covered, facts, renderFailure, report } = await lintObserved(graph, observed, { policy: policyOf(draft) });
  // The same facts under a limit that everything is over give the value of every unit.
  const values = await lintObserved(graph, observed, { policy: policyOf(draft, ruleIds) });
  const rules = ruleIds.flatMap((ruleId): LintReplayRule[] => {
    const coverage = report.coverage.find((entry) => entry.ruleId === ruleId);
    if (coverage === undefined) return [];
    const cutoffs = values.cutoffs.filter((cutoff) => cutoff.ruleId === ruleId);
    const measured = cutoffs.flatMap((cutoff) => "value" in cutoff ? [{ unit: cutoff.unit, value: cutoff.value }] : []).toSorted((left, right) => right.value - left.value || (left.unit < right.unit ? -1 : 1));
    const inWordsOf = (skip: LintSkip): LintSkip => skip.detail === undefined ? skip : { ...skip, detail: inWords(skip.detail) };
    const unmeasured = [
      ...(values.report.coverage.find((entry) => entry.ruleId === ruleId)?.skipped ?? []).filter(({ reason }) => reason === "unavailable" || reason === "absent"),
      ...cutoffs.flatMap((cutoff): readonly LintSkip[] => "reason" in cutoff ? [{ detail: cutoff.reason, reason: "unavailable", unit: cutoff.unit }] : []),
    ].filter(({ unit }) => !coverage.skipped.some((skip) => skip.unit === unit));
    return [{
      ...coverage,
      findings: [...report.findings, ...covered].filter((finding) => finding.ruleId === ruleId).map((finding) => ({ ...finding, message: inWords(finding.message) })),
      ...(measured.length === 0 ? {} : { measured }),
      skipped: coverage.skipped.map(inWordsOf),
      ...(unmeasured.length === 0 ? {} : { unmeasured: unmeasured.map(inWordsOf) }),
    }];
  });
  const unjudged = rules.filter(({ state }) => state === "incomplete").map(({ ruleId }) => ruleId);
  const reasons = [
    ...(renderFailure === undefined ? [] : [`it does not render: ${inWords(renderFailure.message)}`]),
    ...(unjudged.length === 0 ? [] : [`${unjudged.join(", ")} could not judge everything`]),
    ...(omitted.length === 0 ? [] : [`left out ${omitted.join(", ")}`]),
  ];
  const isIncomplete = unjudged.length > 0 || omitted.length > 0;
  return {
    digest,
    omitted,
    ...(isIncomplete ? { reason: reasons.join("; ") } : {}),
    ...(renderFailure === undefined ? {} : { renderFailure: { ...renderFailure, message: inWords(renderFailure.message) } }),
    rules,
    state: isIncomplete ? "incomplete" : "judged",
    units: facts.units.map(({ id }) => id).toSorted(),
  };
}

/** The draft as a whole policy. `measure` gives those rules a limit that every value is over. */
const policyOf = (draft: LintDraftSource, measure: readonly LintRuleId[] = []): ResolvedLintPolicy => {
  const origin = { kind: "policy", path: draft.path } as const;
  return [
    { origin, packages: draft.packages, policy: { overrides: [], rules: draft.rules } },
    ...(measure.length === 0 ? [] : [{
      origin,
      policy: { overrides: [], rules: Object.fromEntries(measure.map((ruleId) => [ruleId, { max: -1, severity: "warning" as const }])) },
    }]),
  ];
};

const nameOf = ({ input }: LintReplaySnapshot): string => input.kind === "revision" ? input.revision : input.path;

function compareRule(ruleId: LintRuleId, from: LintReplaySnapshot, to: LintReplaySnapshot): LintReplayRuleComparison {
  const [before, after] = [from, to].map(({ rules }) => rules.find((rule) => rule.ruleId === ruleId));
  const gap = [from, to].find((snapshot) => snapshot.omitted.length > 0 || snapshot.rules.find((rule) => rule.ruleId === ruleId)?.state === "incomplete")
    ?? [from, to].find(({ rules }) => !rules.some((rule) => rule.ruleId === ruleId));
  if (gap !== undefined || before === undefined || after === undefined) {
    return { reason: gap === undefined ? "a snapshot was not judged" : `${nameOf(gap)} is ${gap.state}`, ruleId, state: "incomplete" };
  }
  const [then, now] = [before, after].map(({ findings }) => findingsByIdentity(findings));
  if (then === undefined || now === undefined) throw new TypeError("both sides have findings");
  const only = (mine: ReadonlyMap<string, LintFinding>, theirs: ReadonlyMap<string, LintFinding>, { units }: LintReplaySnapshot): readonly LintReplayChange[] =>
    [...mine].flatMap(([key, { actual, owners }]) => theirs.has(key) ? [] : [{
      ...(actual === undefined ? {} : { actual }),
      owners,
      subject: owners.every((owner) => units.includes(owner)) ? "present" as const : "absent" as const,
    }]);
  const both = [...now].flatMap(([key, finding]) => {
    const earlier = then.get(key);
    return earlier === undefined ? [] : [{ after: finding.actual, before: earlier.actual, owners: finding.owners }];
  });
  const changed = both.filter((pair) => pair.after !== pair.before);
  return {
    added: only(now, then, from),
    changed: changed.map(({ after: value, before: earlier, owners }) => ({
      ...(value === undefined ? {} : { after: value }),
      ...(earlier === undefined ? {} : { before: earlier }),
      owners,
    })),
    removed: only(then, now, to),
    ruleId,
    state: "compared",
    unchanged: both.length - changed.length,
  };
}
