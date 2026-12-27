import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { inactiveReason, packageRules, settingFor, type LintPackageSource, type ResolvedLintPolicy } from "@skillset/lint";
import {
  LINT_DRAFT_SCHEMA,
  LintPolicyError,
  parseLintPackageRefs,
  parseLintPolicy,
  policyRuleOf,
  policyRules,
  type LintDraftActivation,
  type LintDraftChange,
  type LintDraftRefusal,
  type LintDraftReport,
  type LintDraftRule,
  type LintDraftSide,
  type LintDraftUndo,
  type LintDraftUndoStep,
  type LintPackageExampleOutcome,
  type LintPackageRef,
  type LintPromiseOutcome,
  type LintReport,
  type LintRuleCoverage,
  type LintRuleId,
  type LintRuleOptions,
  type LintRuleSetting,
  type LintSkip,
} from "@skillset/schema";

import { publishAtomicFile } from "./atomic-file-publication";
import { InputValidationError } from "./input-validation-error";
import { withLintAdoptionLock, type LintAdoptionLockTestHooks } from "./lint-adoption-lock";
import { compareFindings } from "./lint-draft-matches";
import { lintObserved, observeForLint } from "./lint-operation";
import { loadLintPackage, PACKAGE_MANIFESTS } from "./lint-package-files";
import { parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { editLintPolicy } from "./lint-policy-edit";
import { loadLintPolicy, POLICY_FILES, policyFiles } from "./lint-policy-files";
import { brokenPromise, judgeLintPromises } from "./lint-promises";
import { isRelativePathInside } from "./path";
import { prepareRepositoryMutationPath } from "./repository-mutation";
import type { BuildGraph } from "./types";

export interface LintDraftRequest {
  /**
   * Write the selected rules to the workspace's policy file. `reviewed` is the
   * digest of the preview the person saw, and `rules` must then name each rule.
   */
  readonly adopt?: { readonly reviewed: string | undefined };
  /** The draft, as a path from the workspace root. */
  readonly draftPath: string;
  /** The rules of the draft to try. Every rule it sets, when left out. */
  readonly rules?: readonly string[];
}

/** Stops an adoption just before its last read, or between that and its write. For tests of those moments. */
export interface LintDraftTestHooks {
  readonly afterCheck?: () => Promise<void> | void;
  readonly beforeWrite?: () => Promise<void> | void;
  readonly lock?: LintAdoptionLockTestHooks;
}

export interface LintDraftSource {
  readonly packages: readonly LintPackageSource[];
  readonly path: string;
  readonly rules: Readonly<Record<string, LintRuleOptions>>;
  readonly text: string;
}

/**
 * Try a draft policy against one loaded workspace, and adopt rules from it
 * when asked. A draft is a policy file that sets rules and declares the
 * packages they come from. It is data, like every policy: nothing in it runs,
 * and nothing is fetched.
 *
 * The workspace is rendered and measured once. The policy as it is judges
 * those facts for `baseline`, and the policy with the selected rules written
 * into it judges the same facts for `current`. That second policy is the exact
 * text adoption writes, so a lint run after adoption reports what `current`
 * did. A preview writes nothing.
 *
 * Adoption runs the preview again and writes only when its digest is the one
 * reviewed, no example is wrong, and both sides are complete. It writes one
 * file, the workspace's own policy, in one step.
 */
export async function previewLintDraft(
  graph: BuildGraph,
  request: LintDraftRequest,
  hooks: LintDraftTestHooks = {}
): Promise<LintDraftReport> {
  const { rootPath } = graph;
  try {
    const read = readFromWorkspace(rootPath);
    const outcomes = new Map<string, LintPackageExampleOutcome>();
    const onExample = (outcome: LintPackageExampleOutcome) => void outcomes.set(`${outcome.ruleId} ${outcome.index}`, outcome);
    const draft = await readLintDraft(rootPath, read, request.draftPath, onExample);
    const selected = select(draft, request);
    const needed = draft.packages.filter(({ identity }) => selected.some((ruleId) => ruleId.startsWith(`${identity.namespace}/`)));

    // First, so that a policy that can't be used as it is says so in its own words.
    const before = await loadLintPolicy(rootPath, read);
    const existing = await rootPolicy(read);
    const file = existing?.file ?? POLICY_FILES[0] ?? "skillset.lint.yaml";
    const edited = editLintPolicy(file, existing?.text, {
      packages: Object.fromEntries(needed.map(({ identity }) => [identity.namespace, referenceTo(identity)])),
      rules: Object.fromEntries(selected.map((ruleId) => [ruleId, draft.rules[ruleId] ?? {}])),
    });
    const withDraft: ReadPolicyFile = async (name) => name === file ? edited.text : read(name);
    // The current side still judges when an example is wrong, so that the preview can show both. The outcomes
    // are already known from the draft, and the policy can declare another package under the same namespace.
    const after = edited.changes.length === 0 ? before : await loadLintPolicy(rootPath, withDraft, () => {});

    const observed = await observeForLint(graph);
    const [baseline, current] = await Promise.all([before, after].map((policy) =>
      lintObserved(graph, observed, policy === undefined ? {} : { policy })
    ));
    if (baseline === undefined || current === undefined) throw new TypeError("both policies give a report");
    const { comparison, matches } = await compareFindings(rootPath, baseline.facts, {
      baseline: { policy: before ?? [], report: baseline.report },
      current: { policy: after ?? [], report: current.report },
      selected,
    });
    const side = ({ renderFailure, report }: typeof baseline, found: LintDraftSide["matches"]): LintDraftSide => ({
      coverage: report.coverage.filter(({ ruleId }) => selected.includes(ruleId)),
      incomplete: report.coverage.flatMap(({ ruleId, skipped, state }) =>
        state === "incomplete" ? [{ ruleId, skipped: skipped.filter(({ reason }) => reason === "unavailable") }] : []
      ),
      matches: found,
      ...(renderFailure === undefined ? {} : { renderFailure }),
      status: report.status,
      summary: report.summary,
    });
    const complete = baseline.report.status !== "incomplete" && current.report.status !== "incomplete";
    const examples = [...outcomes.values()].toSorted((left, right) =>
      left.ruleId === right.ruleId ? left.index - right.index : left.ruleId < right.ruleId ? -1 : 1
    );
    const promises = judgeLintPromises(after ?? [], `${file} with the draft`);
    // A promise that the policy breaks already is not the draft's doing, so it is shown and blocks nothing.
    const broken = new Set(judgeLintPromises(before ?? [], file).flatMap(conflictKeys));
    const blocked = blockers(examples, needed, complete, promises.map((promise) => ({
      ...promise,
      conflicts: promise.conflicts.filter((_conflict, index) => !broken.has(conflictKeys(promise)[index] ?? "")),
    })));

    const files = new Map<string, string | null>();
    for (const name of [
      ...policyFiles(before ?? []),
      ...policyFiles(after ?? []),
      ...[...draft.packages, ...sourcesOf(before), ...sourcesOf(after)].flatMap(({ identity }) =>
        PACKAGE_MANIFESTS.map((manifest) => path.posix.join(identity.path, manifest))
      ),
    ].toSorted()) {
      if (!files.has(name)) files.set(name, await read(name) ?? null);
    }
    const shown: Omit<LintDraftReport, "digest"> = {
      baseline: side(baseline, matches.baseline),
      blocked,
      comparison: { ...comparison, complete },
      current: side(current, matches.current),
      draft: { path: draft.path, rules: rulesOf(draft, selected, { after: after ?? [], before: before ?? [], current: current.report }) },
      examples,
      policy: {
        activates: activatedBy(before ?? [], after ?? [], selected),
        changes: edited.changes,
        exists: existing !== undefined,
        path: file,
      },
      promises,
      schema: LINT_DRAFT_SCHEMA,
      status: complete ? (blocked.length > 0 ? "blocked" : "ready") : "incomplete",
    };
    const preview: LintDraftReport = {
      ...shown,
      digest: digestOf({
        baseline: baseline.report,
        current: current.report,
        draft: draft.text,
        facts: baseline.facts,
        files: [...files],
        policy: edited.text,
        selected,
        shown,
      }),
    };
    if (request.adopt === undefined) return preview;
    if (request.rules === undefined || request.rules.length === 0) {
      throw new LintPolicyError("adoption writes only the rules it is given; name each one");
    }
    // Nothing to write is not a refusal: the policy already says what was asked.
    if (edited.changes.length === 0) return { ...preview, adoption: { refusals: [], state: "unchanged", written: [] } };
    const refusals = [...blocked, ...staleness(preview.digest, request.adopt.reviewed)];
    if (refusals.length > 0) return { ...preview, adoption: { refusals, state: "refused", written: [] } };
    await writePolicy(rootPath, file, edited.text, async () => {
      await hooks.beforeWrite?.();
      // Loaded again too, because a pinned package can be replaced by a link to another directory.
      const again = await loadLintPolicy(rootPath, withDraft, () => {}).catch((error: unknown) => {
        if (error instanceof InputValidationError) return undefined;
        throw error;
      });
      for (const [name, text] of [[draft.path, draft.text] as const, ...files]) {
        if ((await read(name) ?? null) !== text) throw changedDuring(name);
      }
      if (!isDeepStrictEqual(again, after)) throw changedDuring("a policy or package that the rules depend on");
      await hooks.afterCheck?.();
    }, hooks.lock);
    return { ...preview, adoption: { refusals: [], state: "adopted", undo: undoOf(draft, file, existing !== undefined, edited.changes), written: [file] } };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new InputValidationError(`skillset: lint draft: ${error.message}`, { cause: error });
  }
}

/** What puts the policy file back, entry by entry, and where each entry came from. */
function undoOf(draft: LintDraftSource, file: string, existed: boolean, changes: readonly LintDraftChange[]): LintDraftUndo {
  const packageOf = (namespace: string) => draft.packages.find(({ identity }) => identity.namespace === namespace)?.identity;
  return {
    created: !existed,
    file,
    note: existed
      ? `Edit ${file} by hand. If a rules or packages section is left with no entry, remove its key too or write {} after it, because a policy can't have a blank one. Removing a packages entry also turns off the other rules of that package.`
      : `Adoption created ${file}, so deleting the file reverses all of it.`,
    steps: changes.map((change): LintDraftUndoStep => {
      const source = packageOf(change.kind === "package" ? change.namespace : change.ruleId.slice(0, change.ruleId.indexOf("/")));
      const origin = { draft: draft.path, ...(source === undefined ? {} : { package: source }) };
      if (change.kind === "package") return { action: "remove", entry: `packages.${change.namespace}`, origin, wrote: change.package };
      return change.before === undefined
        ? { action: "remove", entry: `rules.${change.ruleId}`, origin, wrote: change.after }
        : { action: "restore", entry: `rules.${change.ruleId}`, origin, restore: change.before, wrote: change.after };
    }),
  };
}

/** Read a draft as data: its rules, and the packages they come from. `onExample` is told what each example did. */
export async function readLintDraft(
  rootPath: string,
  read: ReadPolicyFile,
  given: string,
  onExample: (outcome: LintPackageExampleOutcome) => void
): Promise<LintDraftSource> {
  const file = path.posix.normalize((path.isAbsolute(given) ? path.relative(rootPath, given) : given).replaceAll(path.sep, "/"));
  if (file === "." || !isRelativePathInside(file, { path: path.posix })) {
    throw new LintPolicyError(`${given} is outside the workspace; a draft is a file inside it`);
  }
  const text = await read(file);
  if (text === undefined) throw new LintPolicyError(`${file} does not exist`);
  try {
    const data = parseData(file, text);
    for (const key of ["extends", "overrides"]) {
      if (typeof data === "object" && data !== null && key in data) {
        throw new LintPolicyError(`a draft sets rules, and can't have ${key}; adoption writes only rules, so put ${key} in the policy itself`);
      }
    }
    const packages: LintPackageSource[] = [];
    for (const [namespace, reference] of Object.entries(parseLintPackageRefs(data))) {
      packages.push(await loadLintPackage(rootPath, read, { file, namespace, reference }, onExample));
    }
    const registry = Object.fromEntries(packages.flatMap(({ manifest }) =>
      Object.entries(manifest.rules).map(([id, rule]) => [id, policyRuleOf(rule)] as const)
    ));
    const { rules } = parseLintPolicy(data, { ...policyRules, ...registry });
    if (Object.keys(rules).length === 0) throw new LintPolicyError("it sets no rule; list at least one under rules");
    return { packages, path: file, rules: rules as LintDraftSource["rules"], text };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new LintPolicyError(`${file}: ${error.message}`, { cause: error });
  }
}

function select({ path: file, rules }: LintDraftSource, { rules: asked }: LintDraftRequest): readonly LintRuleId[] {
  const known = Object.keys(rules).toSorted() as LintRuleId[];
  const unknown = asked?.find((ruleId) => !Object.hasOwn(rules, ruleId));
  if (unknown !== undefined) throw new LintPolicyError(`${file} does not set ${unknown}; it sets ${known.join(", ")}`);
  return asked === undefined ? known : known.filter((ruleId) => asked.includes(ruleId));
}

/** The workspace's own policy file. Two of them is an error that `loadLintPolicy` reports. */
async function rootPolicy(read: ReadPolicyFile): Promise<{ readonly file: string; readonly text: string } | undefined> {
  for (const file of POLICY_FILES) {
    const text = await read(file);
    if (text !== undefined) return { file, text };
  }
  return undefined;
}

/** How the workspace's own policy, which is at the root, names a package. */
const referenceTo = ({ name, path: directory, version }: LintPackageSource["identity"]): LintPackageRef =>
  name === undefined || version === undefined ? `./${directory}` : { name, version };

const sourcesOf = (policy: ResolvedLintPolicy | undefined): readonly LintPackageSource[] =>
  (policy ?? []).flatMap(({ packages = [] }) => packages);

/** Rules that only the second policy knows, because it declares their package, and that it has on. */
const activatedBy = (before: ResolvedLintPolicy, after: ResolvedLintPolicy, selected: readonly string[]): readonly LintDraftActivation[] =>
  [...packageRules(after).values()].flatMap(({ id }) => {
    if (packageRules(before).has(id) || selected.includes(id)) return [];
    const setting = settingFor(after, id);
    return setting.severity === "off" ? [] : [{ ruleId: id, setting }];
  });

function rulesOf(
  draft: LintDraftSource,
  selected: readonly string[],
  { after, before, current }: Readonly<Record<"after" | "before", ResolvedLintPolicy>> & { readonly current: LintReport }
): readonly LintDraftRule[] {
  return (Object.keys(draft.rules).toSorted() as LintRuleId[]).map((ruleId) => {
    const settingIn = (policy: ResolvedLintPolicy) =>
      Object.hasOwn(policyRules, ruleId) || packageRules(policy).has(ruleId) ? settingFor(policy, ruleId) : undefined;
    const [then, now] = [settingIn(before), settingIn(after)];
    const source = draft.packages.find(({ identity }) => ruleId.startsWith(`${identity.namespace}/`));
    // A finding shows that the rule judged something, even where another value was missing.
    const isOpen = selected.includes(ruleId) && !current.findings.some((finding) => finding.ruleId === ruleId);
    const judged = isOpen ? current.coverage.find((entry) => entry.ruleId === ruleId) : undefined;
    const notJudged = judged === undefined || now === undefined ? undefined : whyNotJudged(judged, now);
    return {
      ...(now === undefined ? {} : { after: now }),
      ...(then === undefined ? {} : { before: then }),
      ...(notJudged === undefined ? {} : { notJudged }),
      ...(source === undefined ? {} : { package: source.identity }),
      ruleId,
      selected: selected.includes(ruleId),
      set: draft.rules[ruleId] ?? {},
    };
  });
}

/** Why a rule judged nothing, in words, or `undefined` when it judged something. */
function whyNotJudged({ evaluated, ruleId, skipped, state }: LintRuleCoverage, setting: LintRuleSetting): string | undefined {
  if (state === "disabled") return inactiveReason(ruleId, setting) ?? "the policy turns the rule off for every unit";
  if (evaluated !== 0) return undefined;
  const gap = skipped.find(({ reason }) => reason === "unavailable");
  if (gap !== undefined) return gap.detail ?? "a value it needs could not be read";
  if (ruleId === "workspace/grant-widened") {
    return "it compares access with an earlier commit, and a trial has none; after you adopt it, run skillset check --only lint --since <ref>";
  }
  const reasons = [...new Set(skipped.map(({ detail, reason }) => detail ?? SKIPPED[reason]))];
  return reasons.length === 0 ? "the workspace has nothing for it to judge" : `it left out every unit it could judge: ${reasons.join("; ")}`;
}

const SKIPPED: Readonly<Record<LintSkip["reason"], string>> = {
  absent: "the value does not exist",
  disabled: "the policy turns the rule off",
  draft: "it is a draft",
  "explicit-only": "only a person can invoke it",
  unavailable: "the value could not be read",
};

/** One for each conflict of a promise, the same under two policies when the same rule reports the same example. */
const conflictKeys = ({ conflicts, index, ruleId }: LintPromiseOutcome): readonly string[] =>
  conflicts.map((conflict) => JSON.stringify([ruleId, index, conflict.ruleId]));

/** A package with a wrong example can't be read by lint at all, so one blocks every rule of that package. */
function blockers(
  examples: readonly LintPackageExampleOutcome[],
  needed: readonly LintPackageSource[],
  complete: boolean,
  promises: readonly LintPromiseOutcome[]
): readonly LintDraftRefusal[] {
  return [
    ...examples.flatMap(({ problem, ruleId }): LintDraftRefusal[] =>
      problem !== undefined && needed.some(({ identity }) => ruleId.startsWith(`${identity.namespace}/`))
        ? [{ code: "wrong-example", message: problem }]
        : []
    ),
    ...promises.flatMap(brokenPromise).map((message) => ({ code: "broken-promise" as const, message })),
    ...(complete ? [] : [{
      code: "incomplete" as const,
      message: "a rule could not judge everything, so the preview can't show everything the draft changes; fix what is incomplete first",
    }]),
  ];
}

function staleness(digest: string, reviewed: string | undefined): readonly LintDraftRefusal[] {
  if (reviewed === undefined) return [{ code: "not-reviewed", message: "adoption needs the digest of the preview you reviewed" }];
  return reviewed === digest ? [] : [{
    code: "stale",
    message: `the draft, the policy, a package, or the workspace has changed since ${reviewed} was printed; review the preview again`,
  }];
}

const digestOf = (reviewed: unknown): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(reviewed)).digest("hex")}`;

const changedDuring = (what: string): LintPolicyError =>
  new LintPolicyError(`${what} changed during the adoption; nothing was written, so review the preview again`);

/**
 * Replace the policy file in one step, so that a reader sees the old file or
 * the new one. The path must stay in the workspace with no link on the way.
 * `checkUnchanged` runs last, and throws when what was reviewed is no longer
 * there. No other adoption can write between the two, so the second of two
 * at once sees the policy that the first one wrote.
 */
async function writePolicy(
  rootPath: string,
  file: string,
  text: string,
  checkUnchanged: () => Promise<void>,
  hooks?: LintAdoptionLockTestHooks
): Promise<void> {
  await withLintAdoptionLock(rootPath, async ({ assertOwned }) => {
    const target = await prepareRepositoryMutationPath(rootPath, file, { createParents: false });
    const mode = await stat(target.path).then(({ mode: bits }) => bits & 0o777, () => undefined);
    await publishAtomicFile(target.path, text, {
      beforeRename: async () => {
        await checkUnchanged();
        await assertOwned();
      },
      ...(mode === undefined ? {} : { mode }),
    });
  }, hooks);
}
