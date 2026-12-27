/* eslint-disable func-style, no-use-before-define -- The planner reads top down: endpoints, rewrites, isolated compile, then what a person reads. */
/* eslint-disable unicorn/import-style -- Named path helpers keep plan construction concise. */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { verifySkillsetResult } from "./build";
import { countCharacters, observeWorkspace } from "./lint-facts";
import { compareStrings } from "./path";
import { loadBuildGraph } from "./resolver";
import { stringifyYamlSourceDocument } from "./source-document";
import { refactorAlternatives, refactorEvaluations, refactorRationale, refactorReplay } from "./source-refactor-describe";
import { refactorAlreadyApplied, resolveRefactorEndpoints, type RefactorEndpoints } from "./source-refactor-endpoints";
import { foldedSkillRefusals, planRefactorRewrites, refactorFileTasks, retainedHistoryPath } from "./source-refactor-holds";
import { compileInIsolation } from "./source-refactor-isolation";
import { contextTradeoffs, directEntryLosses, permissionChanges, skillViews, type RouteViews } from "./source-refactor-observe";
import { refactorTasks } from "./source-refactor-tasks";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type {
  SourceRefactorApplyRequest,
  SourceRefactorPlan,
  SourceRefactorRefusal,
  SourceRefactorReport,
  SourceRefactorRequest,
} from "./source-refactor-types";
import { applySourceMutation } from "./source-rename-apply";
import { display, workspaceRoot } from "./source-rename-paths";
import { SourceRenamePlanError } from "./source-rename-types";
import type { SourceMutationOperation, SourceRenameGeneratedOperation } from "./source-rename-types";
import { parseMarkdown } from "./yaml";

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
    () => planSourceRefactor(request),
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
  const entry = endpoints.files.find(({ role }) => role === "entry");
  if (entry === undefined) throw new SourceRefactorPlanError(`${display(rootPath, endpoints.skillDir)} has no SKILL.md`);
  const entrySource = await readFile(entry.from, "utf8");
  const parsed = parseMarkdown(entrySource, entry.from);
  if (endpoints.operation === "extract" && (entrySource.startsWith("---") || Object.keys(parsed.frontmatter).length > 0)) {
    throw new SourceRefactorPlanError(
      `${display(rootPath, entry.from)} has frontmatter of its own, so it is ambiguous which fields the skill should take; remove it first`
    );
  }
  const playbook = endpoints.operation === "fold" ? parsed.body.replace(/^\n+/u, "") : entrySource;
  const entryContent = endpoints.operation === "fold"
    ? playbook
    : `---\n${stringifyYamlSourceDocument({ name: endpoints.skillId, description: description ?? "" })}---\n\n${playbook}`;
  const history = await retainedHistoryPath(rootPath, graph, endpoints.skillSelector);
  if (endpoints.operation === "extract" && history !== undefined) {
    throw new SourceRefactorPlanError(
      `destination selector ${endpoints.skillSelector} retains release history for another source identity (${history}); choose an unused name`
    );
  }

  const rewrites = await planRefactorRewrites(rootPath, graph, endpoints);
  const entryViews = skillViews(graph, before, endpoints.skillSelector);
  const hostBefore = skillViews(graph, before, endpoints.hostSelector);
  const refusals: SourceRefactorRefusal[] = [
    ...rewrites.refusals,
    ...(await foldedSkillRefusals(rootPath, graph, endpoints)),
    ...explicitOnlyRefusals(endpoints, entryViews, hostBefore),
  ];
  const operations: readonly SourceMutationOperation[] = [
    ...endpoints.files.map(({ from, to }) => ({ from: display(rootPath, from), kind: "move" as const, to: display(rootPath, to) })),
    { content: entryContent, kind: "update", path: display(rootPath, entry.to) },
    ...[...rewrites.updates.entries()]
      .toSorted(([left], [right]) => compareStrings(left, right))
      .map(([path, content]) => ({ content, kind: "update" as const, path: display(rootPath, path) })),
  ];

  const current = await verifySkillsetResult(rootPath);
  if (!current.ok) {
    refusals.push({
      code: "generated-output",
      message: `generated output is not current, so the plan cannot tell its own effects from a pending rebuild; run \`skillset build\` first:\n${current.data.failures.join("\n")}`,
    });
  }
  const compiled = await compileInIsolation(rootPath, graph, before.render.value, operations);
  if (compiled.failure !== undefined) refusals.push({ code: "isolated-compile", message: compiled.failure });
  const after = compiled.after;
  const views: RouteViews = {
    entry: endpoints.operation === "fold" ? entryViews : after === undefined ? [] : skillViews(after.graph, after.observation, endpoints.skillSelector),
    hostAfter: after === undefined ? hostBefore : skillViews(after.graph, after.observation, endpoints.hostSelector),
    hostBefore,
    operation: endpoints.operation,
    playbookCharacters: countCharacters(playbook),
  };
  const context = contextTradeoffs(views);
  const permissions = permissionChanges(views);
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
    ...(compiled.isolation === undefined ? {} : { isolation: compiled.isolation }),
    mapping: endpoints.files.map(({ from, role, to }) => ({ from: display(rootPath, from), role, to: display(rootPath, to) })),
    operation: endpoints.operation,
    operations,
    permissions,
    rationale: refactorRationale(rootPath, endpoints),
    refusals,
    removeEmptyParents: true,
    replay: refactorReplay(graph, endpoints, permissions),
    state: refusals.length > 0 ? "refused" : "ready",
    tasks: [
      ...refactorTasks({ description: readString(parsed.frontmatter.description), endpoints, evaluations, history, permissions, rootPath }),
      ...rewrites.tasks,
      ...refactorFileTasks(rootPath, endpoints, playbook),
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

function explicitOnlyRefusals(endpoints: RefactorEndpoints, entry: RouteViews["entry"], host: RouteViews["hostBefore"]): readonly SourceRefactorRefusal[] {
  const widened = endpoints.operation === "fold"
    ? entry.filter(({ explicitOnly, target }) => explicitOnly && host.some((view) => view.target === target && !view.explicitOnly))
    : host.filter(({ explicitOnly }) => explicitOnly);
  if (widened.length === 0) return [];
  const targets = widened.map(({ target }) => target).join(", ");
  return [{
    code: "explicit-only",
    message: endpoints.operation === "fold"
      ? `only a person can invoke ${endpoints.skillSelector} on ${targets}, and ${endpoints.hostSelector} is offered to a model there; the fold would let a model reach text a person held back`
      : `only a person can invoke ${endpoints.hostSelector} on ${targets}, and an extracted skill is offered to a model; the extract would let a model reach text a person held back`,
  }];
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
    mapping: [],
    operation: request.operation,
    operations: [],
    permissions: [],
    rationale: [`${shown(request.from)} is absent and ${shown(request.to)} exists, so there is nothing to do.`],
    refusals: [],
    removeEmptyParents: true,
    replay: { mapping: { from: "before", requests: {}, schema: "catalog-route-mapping@1", skills: {}, to: ["after"] }, permissions: [], references: [] },
    state: "applied",
    tasks: [],
    to: shown(request.to),
  });
}

function finalize(plan: Omit<SourceRefactorPlan, "digest" | "planHash">): SourceRefactorPlan {
  const planHash = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
  return { ...plan, digest: `sha256:${planHash}`, planHash };
}
