/* eslint-disable func-style, no-use-before-define -- The planner reads top down: endpoints, rewrites, isolated compile, then what a person reads. */
/* eslint-disable unicorn/import-style -- Named path helpers keep plan construction concise. */

import { dirname, resolve } from "node:path";

import { verifySkillsetResult } from "./build";
import { countCharacters, observeWorkspace } from "./lint-facts";
import { loadBuildGraph } from "./resolver";
import { deniedToolRefusals, explicitOnlyRefusals, permissionChanges, permissionTasks, sourceDenialRefusals } from "./source-refactor-access";
import { foldedSkillRefusals, renderedSyntax, skillSyntaxRefusals, skillSyntaxTasks } from "./source-refactor-carried";
import { refactorAlternatives, refactorEvaluations, refactorRationale, refactorReplay } from "./source-refactor-describe";
import { planRefactorDocuments } from "./source-refactor-documents";
import { refactorAlreadyApplied, resolveRefactorEndpoints } from "./source-refactor-endpoints";
import { readRefactorEntry } from "./source-refactor-entry";
import { retainedHistoryPath } from "./source-refactor-holds";
import { compileInIsolation, lintUnder } from "./source-refactor-isolation";
import { compareRefactorLint, loadRefactorLintPolicy } from "./source-refactor-lint";
import { contextTradeoffs, directEntryLosses, skillViews, type RouteViews } from "./source-refactor-observe";
import { disabledPreprocessingRefusals } from "./source-refactor-preprocess";
import { renderedOutputs } from "./source-refactor-outputs";
import { compareRenderedDocuments } from "./source-refactor-rendered";
import { refactorTasks } from "./source-refactor-tasks";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type {
  SourceRefactorApplyRequest,
  SourceRefactorLint,
  SourceRefactorPlan,
  SourceRefactorRefusal,
  SourceRefactorReport,
  SourceRefactorRequest,
} from "./source-refactor-types";
import { sourcePlanHash } from "./source-plan-hash";
import { applySourceMutation } from "./source-rename-apply";
import { display, workspaceRoot } from "./source-rename-paths";
import { SourceRenamePlanError } from "./source-rename-types";
import type { SourceRenameGeneratedOperation } from "./source-rename-types";

export { SourceRefactorPlanError } from "./source-refactor-types";
export type * from "./source-refactor-types";

/**
 * Plan a fold of one skill into a reference playbook of another, or the
 * extract that undoes it. Nothing in the workspace is written: the source
 * change is applied and compiled in a disposable copy, and the plan says what
 * that produced. No model and no network is involved.
 */
export async function planSourceRefactor(request: SourceRefactorRequest): Promise<SourceRefactorPlan> {
  try {
    return await plan(request);
  } catch (error) {
    if (error instanceof SourceRenamePlanError) {
      throw new SourceRefactorPlanError(error.message.replace(/^skillset: source rename /u, ""));
    }
    throw error;
  }
}

/**
 * Write a plan a person reviewed. The plan is made again first and refused
 * when its digest is not the reviewed one, and made once more inside the
 * transaction, so an input that changes between the two is caught as well.
 */
export async function applySourceRefactor(request: SourceRefactorApplyRequest): Promise<SourceRefactorReport> {
  const current = await planSourceRefactor(request);
  if (current.state === "applied") return { ...current, applied: true, writtenPaths: [] };
  if (current.digest !== request.reviewed) {
    throw new SourceRefactorPlanError(
      `plan is stale: ${request.reviewed} was reviewed and the workspace now gives ${current.digest}; nothing was written, so review the plan again`
    );
  }
  if (current.refusals.length > 0) {
    throw new SourceRefactorPlanError(
      `plan is refused and nothing was written:\n${current.refusals.map(({ code, message }) => `${code}: ${message}`).join("\n")}`
    );
  }
  return applySourceMutation(
    { expectedPlanHash: current.planHash, rootPath: request.rootPath, ...(request.transactionOptions === undefined ? {} : { transactionOptions: request.transactionOptions }) },
    async () => {
      await request.beforeReplan?.();
      return planSourceRefactor(request);
    },
    (message) => new SourceRefactorPlanError(message),
    "refactoring"
  );
}

async function plan(request: SourceRefactorRequest): Promise<SourceRefactorPlan> {
  const rootPath = await workspaceRoot(request.rootPath);
  const graph = await loadBuildGraph(rootPath);
  if (await refactorAlreadyApplied(rootPath, graph, request)) return appliedPlan(rootPath, request);
  const description = readDescription(request);
  const before = await observeWorkspace(graph);
  if (before.render.state !== "observed") {
    throw new SourceRefactorPlanError(`cannot compare a workspace that does not render: ${before.render.reason}`);
  }
  const endpoints = await resolveRefactorEndpoints(rootPath, graph, request, new Set(before.render.value.map(({ path }) => path)));
  const entryFile = endpoints.files.find(({ role }) => role === "entry");
  if (entryFile === undefined) throw new SourceRefactorPlanError(`${display(rootPath, endpoints.skillDir)} has no SKILL.md`);
  const entry = await readRefactorEntry(rootPath, entryFile.from, endpoints.operation);
  const history = await retainedHistoryPath(rootPath, graph, endpoints.skillSelector);
  if (endpoints.operation === "extract" && history !== undefined) {
    throw new SourceRefactorPlanError(
      `destination selector ${endpoints.skillSelector} retains release history for another source identity (${history}); choose an unused name`
    );
  }

  const documents = await planRefactorDocuments(rootPath, graph, endpoints, entry, description);
  const { operations } = documents;
  const names = { host: endpoints.hostSelector, operation: endpoints.operation, skill: endpoints.skillSelector };
  const entryBefore = skillViews(graph, before, endpoints.skillSelector);
  const hostBefore = skillViews(graph, before, endpoints.hostSelector);
  const current = await verifySkillsetResult(rootPath);
  const lintPolicy = await loadRefactorLintPolicy(rootPath);
  const lintBefore = await lintUnder(lintPolicy, graph, before);
  const compiled = await compileInIsolation(rootPath, graph, before.render.value, operations, lintPolicy);
  // Numbers and grants are reported only for a changed source that rendered. Nothing stands in for a render that failed.
  const after = compiled.failure === undefined && compiled.after?.observation.render.state === "observed" ? compiled.after : undefined;
  // Lint judges the changed source, so a later step that fails, such as a file in the way of the output, does not hide what it found.
  const lintAfter = compiled.after?.observation.render.state === "observed" ? compiled.after.lint : undefined;
  const lint: SourceRefactorLint = lintPolicy.state === "unavailable"
    ? lintPolicy
    : lintBefore === undefined || lintAfter === undefined
      ? { reason: "the changed source did not render", state: "unavailable" }
      : compareRefactorLint(lintBefore, lintAfter);
  const hostDir = dirname(endpoints.host.sourcePath);
  const [old, home] = endpoints.operation === "fold" ? [endpoints.skillDir, hostDir] : [hostDir, endpoints.skillDir];
  const entryOutputs = {
    after: renderedOutputs(after?.observation, names[endpoints.operation === "fold" ? "host" : "skill"], home, entryFile.to),
    before: renderedOutputs(before, names[endpoints.operation === "fold" ? "skill" : "host"], old, entryFile.from),
  };
  // The playbook is the side a fold makes and an extract takes. A target that does not render it is counted from the other side, then from source.
  const playbooks = endpoints.operation === "fold" ? [...entryOutputs.after, ...entryOutputs.before] : [...entryOutputs.before, ...entryOutputs.after];
  const views: RouteViews = {
    entry: endpoints.operation === "fold" ? entryBefore : after === undefined ? [] : skillViews(after.graph, after.observation, endpoints.skillSelector),
    hostAfter: after === undefined ? [] : skillViews(after.graph, after.observation, endpoints.hostSelector),
    hostBefore,
    operation: endpoints.operation,
    playbookCharacters: (target) =>
      countCharacters(playbooks.find(({ projectUse, readers, text }) => !projectUse && text !== undefined && readers.includes(target))?.text ?? entry.playbook),
  };
  const context = after === undefined ? [] : contextTradeoffs(views);
  const permissions = after === undefined ? [] : permissionChanges(views);
  // Guards on authored text do not see inside a partial, so the entry and each moved file are also read as rendered.
  const expanded = renderedSyntax(rootPath, endpoints, entry, entryOutputs);
  const rendered = compareRenderedDocuments(rootPath, endpoints, { after: after?.observation, before }, documents.linkRewrites);
  const refusals: SourceRefactorRefusal[] = [
    ...documents.refusals,
    ...(await foldedSkillRefusals(rootPath, graph, endpoints)),
    ...skillSyntaxRefusals(rootPath, endpoints, entry),
    ...expanded.refusals,
    ...disabledPreprocessingRefusals(rootPath, endpoints, entry),
    ...explicitOnlyRefusals(names, entryBefore, hostBefore),
    ...deniedToolRefusals(names, permissions),
    ...sourceDenialRefusals(names, endpoints.skill ?? endpoints.host, views),
    ...rendered.refusals,
    ...(current.ok ? [] : [{
      code: "generated-output" as const,
      message: `generated output is not current, so the plan cannot tell its own effects from a pending rebuild; run \`skillset build\` first:\n${current.data.failures.join("\n")}`,
    }]),
    ...(compiled.failure === undefined ? [] : [{ code: "isolated-compile" as const, message: compiled.failure }]),
  ];
  const evaluations = refactorEvaluations(rootPath, endpoints, before);
  const generated = compiled.generatedOperations;
  const pathsOf = (kind: SourceRenameGeneratedOperation["kind"]) => generated.filter((operation) => operation.kind === kind).map(({ path }) => path);
  return finalize({
    alternatives: refactorAlternatives(graph, endpoints, before, context, views.entry, views.playbookCharacters),
    collateral: { added: pathsOf("create"), changed: pathsOf("update"), removed: pathsOf("delete") },
    context,
    directEntryLosses: directEntryLosses(views, endpoints.skillSelector),
    evaluations,
    from: display(rootPath, endpoints.operation === "fold" ? endpoints.skillDir : endpoints.playbookPath),
    generatedOperations: generated,
    inputs: documents.inputs,
    ...(compiled.isolation === undefined ? {} : { isolation: compiled.isolation }),
    linkRewrites: documents.linkRewrites,
    lint,
    mapping: endpoints.files.map(({ from, role, to }) => ({ from: display(rootPath, from), role, to: display(rootPath, to) })),
    observed: after !== undefined,
    operation: endpoints.operation,
    operations,
    permissions,
    rationale: refactorRationale(rootPath, endpoints),
    readOnlyInputs: documents.readOnlyInputs,
    refusals,
    removeEmptyParents: true,
    renderedComparisons: rendered.compared,
    replay: refactorReplay(graph, endpoints, permissions),
    sourceTreeIdentities: documents.sourceTreeIdentities,
    state: refusals.length > 0 ? "refused" : "ready",
    tasks: [
      ...refactorTasks({ description: readString(entry.frontmatter.description), endpoints, evaluations, history, rootPath }),
      ...permissionTasks(names, permissions),
      ...documents.tasks,
      ...skillSyntaxTasks(rootPath, endpoints, entry),
      ...expanded.tasks,
      ...rendered.tasks,
    ],
    to: display(rootPath, endpoints.operation === "fold" ? endpoints.playbookPath : endpoints.skillDir),
  });
}

const readString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function readDescription({ description, operation }: SourceRefactorRequest): string | undefined {
  if (operation === "fold") {
    if (description !== undefined) throw new SourceRefactorPlanError("fold takes no description; the folded skill's menu text is removed, not rewritten");
    return undefined;
  }
  const text = description?.trim() ?? "";
  if (text === "" || /[\n\r]/u.test(text)) {
    throw new SourceRefactorPlanError("extract needs a one-line description for the new skill; menu text is authored, never derived from the playbook");
  }
  return text;
}

function appliedPlan(rootPath: string, request: SourceRefactorRequest): SourceRefactorPlan {
  const shown = (path: string) => display(rootPath, resolve(rootPath, path));
  return finalize({
    alternatives: [],
    collateral: { added: [], changed: [], removed: [] },
    context: [],
    directEntryLosses: [],
    evaluations: [],
    from: shown(request.from),
    generatedOperations: [],
    inputs: [],
    linkRewrites: [],
    lint: { reason: "there is nothing to do", state: "unavailable" },
    mapping: [],
    observed: false,
    operation: request.operation,
    operations: [],
    permissions: [],
    rationale: [`${shown(request.from)} is absent or holds no file, and ${shown(request.to)} exists, so there is nothing to do.`],
    refusals: [],
    removeEmptyParents: true,
    renderedComparisons: [],
    replay: { mapping: { from: "before", requests: {}, schema: "catalog-route-mapping@1", skills: {}, to: ["after"] }, permissions: [], references: [] },
    readOnlyInputs: [],
    sourceTreeIdentities: [],
    state: "applied",
    tasks: [],
    to: shown(request.to),
  });
}

function finalize(plan: Omit<SourceRefactorPlan, "digest" | "planHash">): SourceRefactorPlan {
  const planHash = sourcePlanHash(plan);
  return { ...plan, digest: `sha256:${planHash}`, planHash };
}
