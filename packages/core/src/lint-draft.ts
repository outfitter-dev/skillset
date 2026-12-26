import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { bodyIncludes, packageRules, settingFor, type LintPackageSource, type ResolvedLintPolicy } from "@skillset/lint";
import {
  LINT_DRAFT_SCHEMA,
  LintPolicyError,
  parseLintPackageRefs,
  parseLintPolicy,
  policyRuleOf,
  policyRules,
  type LintDraftAffectedSource,
  type LintDraftMatch,
  type LintDraftRefusal,
  type LintDraftReport,
  type LintDraftRule,
  type LintDraftSide,
  type LintFactSet,
  type LintFinding,
  type LintPackageExampleOutcome,
  type LintPackageRef,
  type LintReport,
  type LintRuleId,
  type LintRuleOptions,
} from "@skillset/schema";

import { publishAtomicFile } from "./atomic-file-publication";
import { isMissingPathError, MISSING_PATH_ENOENT } from "./fs-existence";
import { InputValidationError } from "./input-validation-error";
import { lintObserved, observeForLint } from "./lint-operation";
import { loadLintPackage, PACKAGE_MANIFESTS } from "./lint-package-files";
import { parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { editLintPolicy } from "./lint-policy-edit";
import { loadLintPolicy, POLICY_FILES, policyFiles } from "./lint-policy-files";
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

/** Stops an adoption between its last read and its write. For tests of that moment. */
export interface LintDraftTestHooks {
  readonly beforeWrite?: () => Promise<void> | void;
}

interface Draft {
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
    const draft = await readDraft(rootPath, read, request.draftPath, onExample);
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
    // The current side still judges when an example is wrong, so that the preview can show both.
    const after = edited.changes.length === 0 ? before : await loadLintPolicy(rootPath, withDraft, onExample);

    const observed = await observeForLint(graph);
    const [baseline, current] = await Promise.all([before, after].map((policy) =>
      lintObserved(graph, observed, policy === undefined ? {} : { policy })
    ));
    if (baseline === undefined || current === undefined) throw new TypeError("both policies give a report");
    const { facts } = baseline;
    const side = ({ report }: { readonly report: LintReport }): LintDraftSide => ({
      incomplete: report.coverage.flatMap(({ ruleId, skipped, state }) =>
        state === "incomplete" ? [{ ruleId, skipped: skipped.filter(({ reason }) => reason === "unavailable") }] : []
      ),
      matches: report.findings.filter(({ ruleId }) => selected.includes(ruleId)).map((finding) => matchOf(facts, finding)),
      status: report.status,
      summary: report.summary,
    });
    const [added, removed] = difference(baseline.report.findings, current.report.findings)
      .map((findings) => findings.map((finding) => matchOf(facts, finding)));
    const complete = baseline.report.status !== "incomplete" && current.report.status !== "incomplete";
    const examples = [...outcomes.values()].toSorted((left, right) =>
      left.ruleId === right.ruleId ? left.index - right.index : left.ruleId < right.ruleId ? -1 : 1
    );
    const blocked = blockers(examples, needed, complete);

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
    const preview: LintDraftReport = {
      baseline: side(baseline),
      blocked,
      comparison: { added: added ?? [], affectedSources: affected(facts, added ?? [], removed ?? []), complete, removed: removed ?? [] },
      current: side(current),
      digest: digestOf({
        baseline: baseline.report,
        current: current.report,
        draft: { path: draft.path, text: draft.text },
        facts,
        files: [...files],
        policy: { file, text: edited.text },
        selected,
      }),
      draft: { path: draft.path, rules: rulesOf(draft, selected, before ?? [], after ?? []) },
      examples,
      policy: { changes: edited.changes, exists: existing !== undefined, path: file },
      schema: LINT_DRAFT_SCHEMA,
      status: complete ? (blocked.length > 0 ? "blocked" : "ready") : "incomplete",
    };
    if (request.adopt === undefined) return preview;
    if (request.rules === undefined || request.rules.length === 0) {
      throw new LintPolicyError("adoption writes only the rules it is given; name each one");
    }
    // Nothing to write is not a refusal: the policy already says what was asked.
    if (edited.changes.length === 0) return { ...preview, adoption: { refusals: [], state: "unchanged", written: [] } };
    const refusals = [...blocked, ...staleness(preview.digest, request.adopt.reviewed)];
    if (refusals.length > 0) return { ...preview, adoption: { refusals, state: "refused", written: [] } };
    await writePolicy(rootPath, file, existing?.text, edited.text, hooks);
    return { ...preview, adoption: { refusals: [], state: "adopted", written: [file] } };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new InputValidationError(`skillset: lint draft: ${error.message}`, { cause: error });
  }
}

async function readDraft(
  rootPath: string,
  read: ReadPolicyFile,
  given: string,
  onExample: (outcome: LintPackageExampleOutcome) => void
): Promise<Draft> {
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
    return { packages, path: file, rules: rules as Draft["rules"], text };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new LintPolicyError(`${file}: ${error.message}`, { cause: error });
  }
}

function select({ path: file, rules }: Draft, { rules: asked }: LintDraftRequest): readonly LintRuleId[] {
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

function rulesOf(draft: Draft, selected: readonly string[], before: ResolvedLintPolicy, after: ResolvedLintPolicy): readonly LintDraftRule[] {
  return (Object.keys(draft.rules).toSorted() as LintRuleId[]).map((ruleId) => {
    const settingIn = (policy: ResolvedLintPolicy) =>
      Object.hasOwn(policyRules, ruleId) || packageRules(policy).has(ruleId) ? settingFor(policy, ruleId) : undefined;
    const [then, now] = [settingIn(before), settingIn(after)];
    const source = draft.packages.find(({ identity }) => ruleId.startsWith(`${identity.namespace}/`));
    return {
      ...(now === undefined ? {} : { after: now }),
      ...(then === undefined ? {} : { before: then }),
      ...(source === undefined ? {} : { package: source.identity }),
      ruleId,
      selected: selected.includes(ruleId),
      set: draft.rules[ruleId] ?? {},
    };
  });
}

/** A package with a wrong example can't be read by lint at all, so one blocks every rule of that package. */
function blockers(
  examples: readonly LintPackageExampleOutcome[],
  needed: readonly LintPackageSource[],
  complete: boolean
): readonly LintDraftRefusal[] {
  return [
    ...examples.flatMap(({ problem, ruleId }): LintDraftRefusal[] =>
      problem !== undefined && needed.some(({ identity }) => ruleId.startsWith(`${identity.namespace}/`))
        ? [{ code: "wrong-example", message: problem }]
        : []
    ),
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

/** A finding is the same one on both sides when the same rule reports the same units at the same file. */
const identityOf = ({ featureId, owners, range, ruleId }: LintFinding): string =>
  JSON.stringify([ruleId, owners, featureId ?? null, range?.path ?? null]);

/** What only the second list has, then what only the first has. A changed message or limit is neither. */
function difference(before: readonly LintFinding[], after: readonly LintFinding[]): readonly [LintFinding[], LintFinding[]] {
  const group = (findings: readonly LintFinding[]) => {
    const groups = new Map<string, LintFinding[]>();
    for (const finding of findings) groups.set(identityOf(finding), [...(groups.get(identityOf(finding)) ?? []), finding]);
    return groups;
  };
  const [then, now] = [group(before), group(after)];
  const extra = (from: ReadonlyMap<string, LintFinding[]>, other: ReadonlyMap<string, LintFinding[]>) =>
    [...from].flatMap(([key, findings]) => findings.slice(other.get(key)?.length ?? 0));
  return [extra(now, then), extra(then, now)];
}

function matchOf(facts: LintFactSet, finding: LintFinding): LintDraftMatch {
  const owners = finding.owners.flatMap((owner) => facts.units.find(({ id }) => id === owner) ?? []);
  const chains = [
    // Text that an include puts in the body can only be behind a finding about the rendered body.
    ...(finding.phase === "rendered" ? owners.flatMap((unit) => bodyIncludes(facts, unit)) : []),
    // A finding about a shared file's reach points at the file, and every reader's way to it is behind it.
    ...facts.references.edges.filter(({ to }) => "path" in to && to.path === finding.range?.path),
  ].flatMap(({ chain, to }) => "path" in to ? [[...chain, to.path]] : []);
  const keys = [...new Set(chains.map((chain) => JSON.stringify(chain)))].toSorted();
  return {
    // A chain that another continues is listed once, at its full length.
    expansionPaths: keys.filter((key) => !keys.some((other) => other !== key && other.startsWith(`${key.slice(0, -1)},`)))
      .map((key) => JSON.parse(key) as string[]),
    finding,
    sources: owners.map((unit) => unit.path),
  };
}

function affected(facts: LintFactSet, added: readonly LintDraftMatch[], removed: readonly LintDraftMatch[]): readonly LintDraftAffectedSource[] {
  const units = new Map<string, { added: Set<LintRuleId>; removed: Set<LintRuleId> }>();
  for (const [kind, matches] of [["added", added], ["removed", removed]] as const) {
    for (const { finding } of matches) {
      for (const owner of finding.owners) {
        const entry = units.get(owner) ?? { added: new Set(), removed: new Set() };
        entry[kind].add(finding.ruleId);
        units.set(owner, entry);
      }
    }
  }
  return [...units].flatMap(([unit, entry]) => {
    const source = facts.units.find(({ id }) => id === unit);
    return source === undefined ? [] : [{ added: [...entry.added].toSorted(), path: source.path, removed: [...entry.removed].toSorted(), unit }];
  }).toSorted((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

const digestOf = (reviewed: unknown): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(reviewed)).digest("hex")}`;

/**
 * Replace the policy file in one step, so that a reader sees the old file or
 * the new one. The path must stay in the workspace with no link on the way,
 * and the file must still hold the text the preview was made from.
 */
async function writePolicy(
  rootPath: string,
  file: string,
  from: string | undefined,
  text: string,
  hooks: LintDraftTestHooks
): Promise<void> {
  const target = await prepareRepositoryMutationPath(rootPath, file, { createParents: false });
  const mode = await stat(target.path).then(({ mode: bits }) => bits & 0o777, () => undefined);
  await publishAtomicFile(target.path, text, {
    beforeRename: async () => {
      await hooks.beforeWrite?.();
      const now = await readFile(target.path, "utf8").catch((error: unknown) => {
        if (isMissingPathError(error, MISSING_PATH_ENOENT)) return undefined;
        throw error;
      });
      if (now !== from) throw new LintPolicyError(`${file} changed while it was being adopted; nothing was written, so review the preview again`);
    },
    ...(mode === undefined ? {} : { mode }),
  });
}
