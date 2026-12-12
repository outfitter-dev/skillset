/* eslint-disable complexity, func-style, no-await-in-loop, no-nested-ternary, no-use-before-define -- Ordered source reads and hoisted helpers expose the planner phases. */
/* eslint-disable unicorn/import-style -- Named path helpers keep source-plan construction concise. */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { readAppliedChangeRecords } from "./change-history";
import { compareStrings } from "./path";
import { pendingLedgerEventsDir } from "./pending-ledger-events";
import { loadBuildGraph } from "./resolver";
import { planPendingChangeRewrites } from "./source-move-pending";
import { rewriteSourceMoveConfig } from "./source-move-rewrite";
import { assertSourceReferenceContract } from "./source-reference-contract";
import {
  applySourceRename,
  planSourceRenameGeneratedEffects,
} from "./source-rename-apply";
import {
  assertDestination,
  assertNoSymlinkTraversal,
  assertSourceContained,
  classifyRename,
  display,
  existingContainedPath,
  futureContainedPath,
  isCaseOnlyRename,
  pathExists,
  pathIsDirectory,
  pluginForPath,
  pluginForSkill,
  remapPath,
  sameExistingEntry,
  sourceMarkdownDocuments,
  sourceYamlDocuments,
  workspaceRoot,
  allSkills,
} from "./source-rename-paths";
import {
  reportUnmarkedMention,
  updateMarkdownDocument,
  updateYamlDocument,
} from "./source-rename-rewrite";
import type { SkillIdentityRename } from "./source-rename-rewrite";
import {
  hookIdentityRenameMap,
  updateAdaptiveHookDocument,
  updateSkillEvalDocument,
} from "./source-rename-structured";
import { SourceRenamePlanError } from "./source-rename-types";
import type {
  SourceRenameApplyRequest,
  SourceRenameMoveOperation,
  SourceRenameOperation,
  SourceRenamePlan,
  SourceRenameReport,
  SourceRenameRequest,
  SourceRenameUpdateOperation,
} from "./source-rename-types";
import {
  selectorForPluginSkill,
  selectorForStandaloneSkill,
} from "./source-unit-selector";

export { SourceRenamePlanError } from "./source-rename-types";
export type {
  SourceRenameApplyRequest,
  SourceRenameGeneratedOperation,
  SourceRenameKind,
  SourceRenameMoveOperation,
  SourceRenameOperation,
  SourceRenamePlan,
  SourceRenameReport,
  SourceRenameRequest,
  SourceRenameUpdateOperation,
} from "./source-rename-types";

/**
 * Plans one source-only rename without mutating the workspace.
 *
 * This is intentionally narrower than a generic filesystem move: it accepts a
 * source file or complete source skill root, proves both endpoints stay in the
 * same authoring scope, and produces the exact structural document rewrites a
 * later workspace transaction may apply.
 */
export async function planSourceRename(
  request: SourceRenameRequest
): Promise<SourceRenamePlan> {
  assertSourceReferenceContract();
  const sourcePlan = await planAuthoredSourceRename(request);
  const generatedOperations = await planSourceRenameGeneratedEffects(
    request,
    sourcePlan
  );
  return {
    ...sourcePlan,
    generatedOperations,
    planHash: hashPlan({
      generatedOperations,
      kind: sourcePlan.kind,
      notices: sourcePlan.notices,
      operations: sourcePlan.operations,
      warnings: sourcePlan.warnings,
    }),
  };
}

async function planAuthoredSourceRename(
  request: SourceRenameRequest
): Promise<SourceRenamePlan> {
  const rootPath = await workspaceRoot(request.rootPath);
  const graph = await loadBuildGraph(rootPath);
  const fromPath = await existingContainedPath(rootPath, request.from, "from");
  const toPath = await futureContainedPath(rootPath, request.to, "to");
  assertSourceContained(graph, fromPath, "from");
  assertSourceContained(graph, toPath, "to");
  await assertNoSymlinkTraversal(rootPath, fromPath, "from");
  await assertNoSymlinkTraversal(rootPath, toPath, "to");

  const classification = classifyRename(
    graph,
    fromPath,
    await pathIsDirectory(fromPath)
  );
  assertDestination(graph, classification, fromPath, toPath);
  if (
    (await pathExists(toPath)) &&
    !(
      isCaseOnlyRename(fromPath, toPath) &&
      (await sameExistingEntry(fromPath, toPath))
    )
  ) {
    throw new SourceRenamePlanError(
      `destination already exists: ${display(rootPath, toPath)}`
    );
  }

  const renamedPath = (path: string): string =>
    remapPath(path, fromPath, toPath);
  const oldSkill = classification.skill;
  const plugin =
    oldSkill === undefined ? undefined : pluginForSkill(graph, oldSkill);
  const identityRename: SkillIdentityRename | undefined =
    oldSkill === undefined
      ? undefined
      : {
          from: oldSkill.id,
          ...(plugin === undefined
            ? {}
            : { fromPluginId: plugin.id, toPluginId: plugin.id }),
          sourcePath: oldSkill.sourcePath,
          to: basename(toPath),
        };
  const hookIdentityRenames = hookIdentityRenameMap(graph, fromPath, toPath);
  const fromSelector =
    oldSkill === undefined
      ? undefined
      : plugin === undefined
        ? selectorForStandaloneSkill(oldSkill.id)
        : selectorForPluginSkill(plugin.id, oldSkill.id);
  const toSelector =
    oldSkill === undefined
      ? undefined
      : plugin === undefined
        ? selectorForStandaloneSkill(basename(toPath))
        : selectorForPluginSkill(plugin.id, basename(toPath));
  const notices = new Set<string>();
  const warnings = new Set<string>();
  const updates = new Map<string, string>();

  if (oldSkill !== undefined) {
    const pairedDraft = (
      plugin?.discoveredSkills ?? graph.discoveredSkills ?? []
    ).find(
      (candidate) =>
        candidate.draftOrigin === "_drafts" &&
        candidate.id === oldSkill.id &&
        sameGroup(candidate.groupPath, oldSkill.groupPath) &&
        (plugin !== undefined ||
          pluginForPath(graph, candidate.sourcePath) === undefined)
    );
    if (pairedDraft !== undefined) {
      const pairedDraftPath = dirname(pairedDraft.sourcePath);
      throw new SourceRenamePlanError(
        `paired draft ${display(rootPath, pairedDraftPath)} must be promoted or discarded before renaming its shipped skill`
      );
    }
  }

  if (toSelector !== undefined) {
    const appliedChanges = await readAppliedChangeRecords(rootPath, {
      sourceDir: graph.sourceDir,
    });
    const retainedHistory = appliedChanges.find((record) =>
      record.scopes.includes(toSelector)
    );
    if (retainedHistory !== undefined) {
      throw new SourceRenamePlanError(
        `destination selector ${toSelector} retains release history for another source identity (${retainedHistory.path}); choose an unused name`
      );
    }
  }

  // Native root guidance bypasses preprocessing, so marker-like text is literal.
  // Inspect its whole body for warnings without adding it to rewrite candidates.
  if (graph.nativeRootRuleSource !== undefined) {
    reportUnmarkedMention(
      { documentPath: join(rootPath, "AGENTS.md"), fromPath, graph, warnings },
      graph.nativeRootRuleSource.sourceContent
    );
  }

  for (const documentPath of await sourceMarkdownDocuments(graph)) {
    const source = await readFile(documentPath, "utf-8");
    const updated = await updateMarkdownDocument({
      documentPath,
      fromPath,
      graph,
      hookIdentityRenames,
      ...(identityRename === undefined ? {} : { identityRename }),
      renamedPath,
      source,
      warnings,
    });
    if (updated !== source) {
      updates.set(renamedPath(documentPath), updated);
    }
  }

  for (const documentPath of sourceYamlDocuments(graph)) {
    const source = await readFile(documentPath, "utf-8");
    const generallyUpdated = updateYamlDocument({
      documentPath,
      fromPath,
      graph,
      hookIdentityRenames,
      ...(identityRename === undefined ? {} : { identityRename }),
      renamedPath,
      source,
      warnings,
    });
    const updated =
      fromSelector === undefined || toSelector === undefined
        ? generallyUpdated
        : rewriteSourceMoveConfig(generallyUpdated, documentPath, {
            fromSelector,
            ...(plugin === undefined
              ? {}
              : {
                  internalUsePluginId: plugin.id,
                  internalUseSelectionKinds: ["skills"],
                  internalUseToLeaf: basename(toPath),
                }),
            leaf: basename(fromPath),
            ...(documentPath === graph.rootConfigPath
              ? { rootContract: "workspace-config" as const }
              : documentPath === graph.rootManifestPath
                ? { rootContract: "root-source-manifest" as const }
                : {}),
            sourcePluginDocument: documentPath === plugin?.configPath,
            toSelector,
          }).content;
    if (updated !== source) {
      updates.set(renamedPath(documentPath), updated);
    }
  }

  for (const hook of graph.adaptiveHooks) {
    const source = await readFile(hook.sourcePath, "utf-8");
    const updated = updateAdaptiveHookDocument({
      graph,
      hook,
      renamedPath,
      source,
    });
    if (updated !== source) {
      updates.set(renamedPath(hook.sourcePath), updated);
    }
  }

  for (const skill of allSkills(graph)) {
    const evalPath = join(dirname(skill.sourcePath), "evals", "evals.json");
    if (!(await pathExists(evalPath))) {
      continue;
    }
    const source = await readFile(evalPath, "utf-8");
    const updated = updateSkillEvalDocument({
      ...(oldSkill === skill && identityRename !== undefined
        ? { identityRename }
        : {}),
      renamedPath,
      skill,
      source,
    });
    if (updated !== source) {
      updates.set(renamedPath(evalPath), updated);
    }
  }

  if (fromSelector !== undefined && toSelector !== undefined) {
    await planPendingChangeRewrites(
      {
        fromSelector,
        operation: "rename",
        planError: (message, options) =>
          new SourceRenamePlanError(message, options),
        rootPath,
        sourceDir: graph.sourceDir,
        toSelector,
      },
      updates,
      notices
    );
  }

  const move: SourceRenameMoveOperation = {
    from: display(rootPath, fromPath),
    kind: "move",
    to: display(rootPath, toPath),
  };
  const operations: readonly SourceRenameOperation[] = [
    move,
    ...(fromSelector === undefined || toSelector === undefined
      ? []
      : [
          {
            event: {
              payload: { from: fromSelector, to: toSelector },
              type: "source.moved" as const,
            },
            kind: "append" as const,
            path: display(
              rootPath,
              join(rootPath, pendingLedgerEventsDir(graph.sourceDir))
            ),
          },
        ]),
    ...[...updates.entries()]
      .toSorted(([left], [right]) => compareStrings(left, right))
      .map(([path, content]): SourceRenameUpdateOperation => ({
        content,
        kind: "update",
        path: display(rootPath, path),
      })),
  ];
  const normalizedWarnings = [...warnings].toSorted(compareStrings);
  const normalizedNotices = [...notices].toSorted(compareStrings);
  return {
    from: move.from,
    generatedOperations: [],
    kind: classification.kind,
    notices: normalizedNotices,
    operations,
    planHash: hashPlan({
      kind: classification.kind,
      notices: normalizedNotices,
      operations,
      warnings: normalizedWarnings,
    }),
    to: move.to,
    warnings: normalizedWarnings,
  };
}

function sameGroup(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined
): boolean {
  const leftGroup = left ?? [];
  const rightGroup = right ?? [];
  return (
    leftGroup.length === rightGroup.length &&
    leftGroup.every((segment, index) => segment === rightGroup[index])
  );
}

/**
 * Applies a previously previewable source rename and its regenerated outputs
 * as one rollback-capable workspace transaction.
 */
export function renameSource(
  request: SourceRenameApplyRequest
): Promise<SourceRenameReport> {
  return applySourceRename(request, planSourceRename);
}

function hashPlan(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
