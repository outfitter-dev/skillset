/* eslint-disable func-style, no-await-in-loop, no-use-before-define, require-await -- Transaction phases are intentionally ordered and helper-first. */
/* eslint-disable unicorn/import-style, unicorn/no-await-expression-member -- Named path helpers keep the transaction paths explicit. */

import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { buildSkillsetResult, verifySkillsetResult } from "./build";
import type { SkillsetOutputStateBlocker } from "./output-state";
import { compareStrings, resolveInside } from "./path";
import { renderBuildGraph } from "./render";
import { withIgnorePolicyOf } from "./render-project-hooks";
import { loadBuildGraph } from "./resolver";
import { assertSourceHookBindingsPreserved } from "./source-hook-bindings";
import { sourceLifecyclePendingAppend } from "./source-lifecycle-ledger";
import { pathExists, toPosix, workspaceRoot } from "./source-rename-paths";
import { SourceRenamePlanError } from "./source-rename-types";
import type {
  SourceLedgerAppendOperation,
  SourceMutationCopyOperation,
  SourceMutationDeleteOperation,
  SourceMutationOperation,
  SourceRenameApplyRequest,
  SourceRenameGeneratedOperation,
  SourceRenameMoveOperation,
  SourceRenamePlan,
  SourceRenameReport,
  SourceRenameRequest,
  SourceRenameUpdateOperation,
} from "./source-rename-types";
import type { BuildGraph, RenderedFile } from "./types";
import { applyWorkspaceTransaction } from "./workspace-transaction";
import type { WorkspaceTransactionPlan } from "./workspace-transaction";

export async function applySourceRename(
  request: SourceRenameApplyRequest,
  planRename: (request: SourceRenameApplyRequest) => Promise<SourceRenamePlan>
): Promise<SourceRenameReport> {
  return applySourceMutation(
    request,
    planRename,
    (message) => new SourceRenamePlanError(message),
    "renaming"
  );
}

export async function applySourceMutation<
  Request extends SourceMutationApplyRequest,
  Plan extends SourceMutationPlan,
>(
  request: Request,
  planMutation: (request: Request) => Promise<Plan>,
  planError: (message: string) => Error,
  action: string
): Promise<
  Plan & { readonly applied: true; readonly writtenPaths: readonly string[] }
> {
  const rootPath = await workspaceRoot(request.rootPath);
  // Bind the authored input before replanning; generated effects alone do not
  // fence a concurrent edit to native guidance during transaction installation.
  const nativeSource = (await loadBuildGraph(rootPath)).nativeRootRuleSource;
  const plan = await planMutation(request);
  if (request.expectedPlanHash !== plan.planHash) {
    throw planError(
      `plan changed since preview: expected ${request.expectedPlanHash}, received ${plan.planHash}`
    );
  }

  const verification = await verifySkillsetResult(rootPath);
  if (!verification.ok) {
    throw planError(
      `generated output is not current; reconcile or rebuild before ${action}:\n${verification.data.failures.join("\n")}`
    );
  }

  const sourceTransaction = sourceTransactionPlan(
    rootPath,
    plan,
    request.assertLedgerOwned
  );
  const generatedTransaction = generatedTransactionPlan(plan);
  const fullPlan: WorkspaceTransactionPlan = {
    ...(nativeSource === undefined && (plan.readOnlyInputs ?? []).length === 0
      ? {}
      : {
          readOnlyInputs: [
            ...(nativeSource === undefined
              ? []
              : [{ content: nativeSource.sourceContent, path: "AGENTS.md" }]),
            ...(plan.readOnlyInputs ?? []),
          ],
        }),
    ...(sourceTransaction.appends === undefined
      ? {}
      : { appends: sourceTransaction.appends }),
    ...(sourceTransaction.copies === undefined
      ? {}
      : { copies: sourceTransaction.copies }),
    deletes: [
      ...(sourceTransaction.deletes ?? []),
      ...(generatedTransaction.deletes ?? []),
    ],
    ...(sourceTransaction.moves === undefined
      ? {}
      : { moves: sourceTransaction.moves }),
    ...(sourceTransaction.expectedSourceTrees === undefined
      ? {}
      : { expectedSourceTrees: sourceTransaction.expectedSourceTrees }),
    ...(sourceTransaction.removeEmptyParents === true
      ? { removeEmptyParents: true }
      : {}),
    writes: [
      ...(sourceTransaction.writes ?? []),
      ...(generatedTransaction.writes ?? []),
    ],
  };
  const report = await applyWorkspaceTransaction(
    rootPath,
    fullPlan,
    request.transactionOptions
  );

  return {
    ...plan,
    applied: true,
    writtenPaths: transactionPaths(fullPlan, report.appendedPaths),
  };
}

export async function planSourceRenameGeneratedEffects(
  request: SourceRenameRequest,
  sourcePlan: SourceRenamePlan
): Promise<readonly SourceRenameGeneratedOperation[]> {
  return planSourceMutationGeneratedEffects(
    request,
    sourcePlan,
    (message) => new SourceRenamePlanError(message),
    "renaming"
  );
}

export async function planSourceMutationGeneratedEffects(
  request: { readonly rootPath: string },
  sourcePlan: SourceMutationPlan,
  planError: (message: string) => Error,
  action: string,
  inspect: ShadowWorkspaceInspection = {}
): Promise<readonly SourceRenameGeneratedOperation[]> {
  const rootPath = await workspaceRoot(request.rootPath);
  const currentGraph = inspect.current?.graph ?? (await loadBuildGraph(rootPath));
  const currentRendered =
    inspect.current?.rendered ?? (await renderBuildGraph(currentGraph));
  const shadowRoot = await createShadowWorkspace(
    rootPath,
    currentGraph.outputRoots
  );
  try {
    await copyExistingRenderedOutputs(rootPath, shadowRoot, currentRendered);
    await applyWorkspaceTransaction(
      shadowRoot,
      sourceTransactionPlan(shadowRoot, sourcePlan)
    );
    await removeCarriedGeneratedOutputs(
      shadowRoot,
      currentRendered,
      sourcePlan.operations
    );
    const shadowGraph = await withIgnorePolicyOf(rootPath, async () => inspect.afterSource?.(shadowRoot));
    if (sourcePlan.operations.some((operation) => operation.kind === "move")) {
      assertSourceHookBindingsPreserved(
        currentGraph,
        shadowGraph ?? (await loadBuildGraph(shadowRoot)),
        sourcePlan.operations,
        planError
      );
    }
    const shadowBuild = await withIgnorePolicyOf(rootPath, async () => buildSkillsetResult(shadowRoot));
    if (!shadowBuild.ok) {
      throw planError(
        `projected generated output is blocked; reconcile it before ${action}:\n${describeBlockers(shadowBuild.outputState.blockers)}`
      );
    }
    const nextRendered = shadowBuild.data;
    await withIgnorePolicyOf(rootPath, async () => inspect.afterBuild?.(shadowRoot));
    await assertNoUnmanagedOutputCollisions(
      rootPath,
      currentRendered,
      nextRendered,
      planError,
      action
    );
    return reconcileGeneratedEffectsWithSourceMoves(
      generatedEffects(currentRendered, nextRendered),
      currentRendered,
      nextRendered,
      sourcePlan.operations
    );
  } finally {
    await rm(shadowRoot, { force: true, recursive: true });
  }
}

/**
 * Apply source operations to a disposable copy of the workspace and read it,
 * without building. `rendered` is what the workspace renders to now, or empty
 * when it does not render. The copy is removed afterwards, and the workspace
 * itself is only read.
 */
export async function inspectSourceMutation<Result>(
  rootPath: string,
  graph: BuildGraph,
  rendered: readonly RenderedFile[],
  operations: readonly SourceMutationOperation[],
  inspect: (shadowRoot: string) => Promise<Result>
): Promise<Result> {
  const shadowRoot = await createShadowWorkspace(rootPath, graph.outputRoots);
  try {
    await copyExistingRenderedOutputs(rootPath, shadowRoot, rendered);
    await applyWorkspaceTransaction(
      shadowRoot,
      sourceTransactionPlan(shadowRoot, {
        generatedOperations: [],
        operations,
        planHash: "",
        removeEmptyParents: true,
      })
    );
    return await withIgnorePolicyOf(rootPath, () => inspect(shadowRoot));
  } finally {
    await rm(shadowRoot, { force: true, recursive: true });
  }
}

/**
 * Reads of the disposable workspace a planner may make before it is removed:
 * once the source mutation is applied there, and once its output is built.
 * `afterSource` returns the graph it loaded, and a planner that has already
 * loaded and rendered the workspace gives that as `current`, so neither is
 * read again.
 */
export interface ShadowWorkspaceInspection {
  readonly afterBuild?: (shadowRoot: string) => Promise<void>;
  readonly afterSource?: (shadowRoot: string) => Promise<BuildGraph>;
  readonly current?: {
    readonly graph: BuildGraph;
    readonly rendered: readonly RenderedFile[];
  };
}

async function removeCarriedGeneratedOutputs(
  shadowRoot: string,
  current: readonly RenderedFile[],
  operations: SourceMutationPlan["operations"]
): Promise<void> {
  const moves = operations.filter(
    (operation): operation is SourceRenameMoveOperation =>
      operation.kind === "move"
  );
  for (const file of current) {
    const move = moves.find((operation) =>
      isAtOrBelow(file.path, operation.from)
    );
    if (move === undefined) {
      continue;
    }
    await rm(
      join(shadowRoot, remapOperationPath(file.path, move.from, move.to)),
      { force: true }
    );
  }
}

interface SourceMutationApplyRequest {
  readonly assertLedgerOwned?: () => Promise<void>;
  readonly expectedPlanHash: string;
  readonly rootPath: string;
  readonly transactionOptions?: SourceRenameApplyRequest["transactionOptions"];
}

interface SourceMutationPlan {
  readonly generatedOperations: readonly SourceRenameGeneratedOperation[];
  readonly operations: readonly SourceMutationOperation[];
  readonly planHash: string;
  /** Source files the plan read and does not write. The write is undone if one of them changed. */
  readonly readOnlyInputs?: readonly {
    readonly content: string;
    readonly path: string;
  }[];
  readonly removeEmptyParents?: boolean;
  readonly sourceTreeIdentities?: readonly {
    readonly hash: string;
    readonly path: string;
  }[];
}

function describeBlockers(
  blockers: readonly SkillsetOutputStateBlocker[]
): string {
  if (blockers.length === 0) {
    return "output derivation was blocked";
  }
  return blockers
    .map((blocker) =>
      blocker.path === undefined
        ? blocker.code
        : `${blocker.code}: ${blocker.path}`
    )
    .join("\n");
}

function sourceTransactionPlan(
  rootPath: string,
  plan: SourceMutationPlan,
  assertLedgerOwned?: () => Promise<void>
): WorkspaceTransactionPlan {
  return {
    appends: plan.operations
      .filter(
        (operation): operation is SourceLedgerAppendOperation =>
          operation.kind === "append"
      )
      .map((operation) =>
        sourceLifecyclePendingAppend(
          rootPath,
          operation.path,
          operation.event,
          assertLedgerOwned
        )
      ),
    copies: plan.operations
      .filter(
        (operation): operation is SourceMutationCopyOperation =>
          operation.kind === "copy"
      )
      .map((operation) => ({ from: operation.from, to: operation.to })),
    deletes: plan.operations
      .filter(
        (operation): operation is SourceMutationDeleteOperation =>
          operation.kind === "delete"
      )
      .map((operation) => operation.path),
    ...(plan.sourceTreeIdentities === undefined
      ? {}
      : {
          expectedSourceTrees: plan.sourceTreeIdentities.map((identity) => ({
            identity: identity.hash,
            path: identity.path,
          })),
        }),
    moves: plan.operations
      .filter(
        (operation): operation is SourceRenameMoveOperation =>
          operation.kind === "move"
      )
      .map((operation) => ({ from: operation.from, to: operation.to })),
    ...(plan.removeEmptyParents === true ? { removeEmptyParents: true } : {}),
    writes: plan.operations
      .filter(
        (operation): operation is SourceRenameUpdateOperation =>
          operation.kind === "update"
      )
      .map((operation) => ({
        content: operation.content,
        ...(operation.expectedContent === undefined
          ? {}
          : { expectedContent: operation.expectedContent }),
        ...(operation.mode === undefined ? {} : { mode: operation.mode }),
        path: operation.path,
      })),
  };
}

function generatedTransactionPlan(
  plan: SourceMutationPlan
): WorkspaceTransactionPlan {
  return {
    deletes: plan.generatedOperations
      .filter((operation) => operation.kind === "delete")
      .map((operation) => operation.path),
    writes: plan.generatedOperations
      .filter(
        (
          operation
        ): operation is Extract<
          SourceRenameGeneratedOperation,
          { readonly kind: "create" | "update" }
        > => operation.kind !== "delete"
      )
      .map((operation) => ({
        content: operation.content,
        ...(operation.kind === "create" ? { expectedAbsent: true } : {}),
        mode: operation.mode,
        path: operation.path,
      })),
  };
}

function generatedEffects(
  current: readonly RenderedFile[],
  next: readonly RenderedFile[]
): readonly SourceRenameGeneratedOperation[] {
  const currentByPath = new Map(current.map((file) => [file.path, file]));
  const nextByPath = new Map(next.map((file) => [file.path, file]));
  const effects: SourceRenameGeneratedOperation[] = [];

  for (const file of next) {
    const previous = currentByPath.get(file.path);
    if (previous === undefined) {
      effects.push({
        content: file.content,
        kind: "create",
        mode: file.mode,
        path: file.path,
      });
    } else if (
      previous.mode !== file.mode ||
      !renderedContentEquals(previous.content, file.content)
    ) {
      effects.push({
        content: file.content,
        kind: "update",
        mode: file.mode,
        path: file.path,
      });
    }
  }
  for (const file of current) {
    if (!nextByPath.has(file.path)) {
      effects.push({ kind: "delete", path: file.path });
    }
  }
  return effects.toSorted((left, right) => {
    const pathOrder = compareStrings(left.path, right.path);
    return pathOrder === 0 ? compareStrings(left.kind, right.kind) : pathOrder;
  });
}

function reconcileGeneratedEffectsWithSourceMoves(
  effects: readonly SourceRenameGeneratedOperation[],
  current: readonly RenderedFile[],
  next: readonly RenderedFile[],
  operations: SourceMutationPlan["operations"]
): readonly SourceRenameGeneratedOperation[] {
  const moves = operations.filter(
    (operation): operation is SourceRenameMoveOperation =>
      operation.kind === "move"
  );
  if (moves.length === 0) {
    return effects;
  }
  const currentByPath = new Map(current.map((file) => [file.path, file]));
  const nextByPath = new Map(next.map((file) => [file.path, file]));
  const reconciled: SourceRenameGeneratedOperation[] = [];

  for (const effect of effects) {
    const sourceMove = moves.find((move) =>
      isAtOrBelow(effect.path, move.from)
    );
    if (effect.kind === "delete" && sourceMove !== undefined) {
      const carriedPath = remapOperationPath(
        effect.path,
        sourceMove.from,
        sourceMove.to
      );
      if (nextByPath.has(carriedPath)) {
        continue;
      }
      reconciled.push({ kind: "delete", path: carriedPath });
      continue;
    }

    const targetMove = moves.find((move) => isAtOrBelow(effect.path, move.to));
    if (effect.kind === "create" && targetMove !== undefined) {
      const carriedFrom = remapOperationPath(
        effect.path,
        targetMove.to,
        targetMove.from
      );
      const previous = currentByPath.get(carriedFrom);
      if (previous !== undefined) {
        const projected = nextByPath.get(effect.path);
        if (
          projected !== undefined &&
          previous.mode === projected.mode &&
          renderedContentEquals(previous.content, projected.content)
        ) {
          continue;
        }
        reconciled.push({
          content: effect.content,
          kind: "update",
          mode: effect.mode,
          path: effect.path,
        });
        continue;
      }
    }
    reconciled.push(effect);
  }
  return reconciled.toSorted((left, right) => {
    const pathOrder = compareStrings(left.path, right.path);
    return pathOrder === 0 ? compareStrings(left.kind, right.kind) : pathOrder;
  });
}

function isAtOrBelow(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function remapOperationPath(path: string, from: string, to: string): string {
  return path === from ? to : `${to}${path.slice(from.length)}`;
}

function renderedContentEquals(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

/**
 * Exported for path-shape regression coverage.
 * @internal
 */
export async function createShadowWorkspace(
  rootPath: string,
  outputRoots: readonly string[]
): Promise<string> {
  const shadowRoot = await mkdtemp(join(tmpdir(), "skillset-source-rename-"));
  const excludedRoots = [
    ...new Set(
      outputRoots
        .map((path) => shadowRelativePath(rootPath, path))
        .filter((path) => path.length > 0)
    ),
  ];
  for (const entry of await readdir(rootPath)) {
    if (
      shadowCopyExcluded(shadowRelativePath(rootPath, entry), excludedRoots)
    ) {
      continue;
    }
    await cp(join(rootPath, entry), join(shadowRoot, entry), {
      filter: (path) =>
        !shadowCopyExcluded(shadowRelativePath(rootPath, path), excludedRoots),
      recursive: true,
    });
  }
  return shadowRoot;
}

function shadowRelativePath(rootPath: string, path: string): string {
  const relativePath = toPosix(relative(rootPath, resolve(rootPath, path)));
  return relativePath === "." ? "" : relativePath.replace(/\/+$/u, "");
}

function shadowCopyExcluded(
  path: string,
  outputRoots: readonly string[]
): boolean {
  const segments = path.split("/");
  const [first = ""] = segments;
  return (
    first === ".git" ||
    segments.includes("node_modules") ||
    path === ".skillset/cache" ||
    path.startsWith(".skillset/cache/") ||
    first.startsWith(".skillset-workspace-transaction-") ||
    isChangeLedgerLock(segments) ||
    outputRoots.some(
      (root) =>
        root.length > 0 && (path === root || path.startsWith(`${root}/`))
    )
  );
}

/**
 * The change-ledger lock (`<source-root>/changes/ledger.jsonl.lock`) is live
 * process state held by the running command, not workspace content.
 */
function isChangeLedgerLock(segments: readonly string[]): boolean {
  return segments.some(
    (segment, index) =>
      segment === "ledger.jsonl.lock" && segments[index - 1] === "changes"
  );
}

async function copyExistingRenderedOutputs(
  rootPath: string,
  shadowRoot: string,
  rendered: readonly RenderedFile[]
): Promise<void> {
  const made = new Set<string>();
  for (const file of rendered) {
    const source = resolveInside(rootPath, file.path);
    if (!(await pathExists(source))) {
      continue;
    }
    const target = resolveInside(shadowRoot, file.path);
    const directory = dirname(target);
    if (!made.has(directory)) {
      await mkdir(directory, { recursive: true });
      made.add(directory);
    }
    // `cp` looks at every parent directory again for each file, which adds up over a thousand outputs.
    // It still copies whatever is not a plain file, such as a symbolic link.
    await ((await lstat(source)).isFile() ? copyFile(source, target) : cp(source, target));
  }
}

async function assertNoUnmanagedOutputCollisions(
  rootPath: string,
  current: readonly RenderedFile[],
  next: readonly RenderedFile[],
  planError: (message: string) => Error,
  action: string
): Promise<void> {
  const managed = new Set(current.map((file) => file.path));
  for (const file of next) {
    if (managed.has(file.path)) {
      continue;
    }
    if (await pathExists(resolveInside(rootPath, file.path))) {
      throw planError(
        `generated destination is unmanaged: ${file.path}; reconcile it before ${action}`
      );
    }
  }
}

function transactionPaths(
  plan: WorkspaceTransactionPlan,
  appendedPaths: readonly string[]
): readonly string[] {
  return [
    ...new Set([
      // A pending-event append names its file only at apply time.
      ...appendedPaths,
      // A copy only reads its source; the report names written paths.
      ...(plan.copies ?? []).map((copy) => copy.to),
      ...(plan.deletes ?? []),
      ...(plan.moves ?? []).flatMap((move) => [move.from, move.to]),
      ...(plan.writes ?? []).map((write) => write.path),
    ]),
  ].toSorted(compareStrings);
}
