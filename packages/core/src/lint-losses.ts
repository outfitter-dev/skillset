import path from "node:path";

import type { LintLoss, LintLossRuleId } from "@skillset/lint";
import type { LintObservation } from "@skillset/schema";

import { isOutputSelected } from "./config";
import { WORKSPACE_UNIT, type WorkspaceObservation } from "./lint-facts";
import { unitAt } from "./lint-selection";
import { claudeMarketplaceSourcePlugins } from "./render-marketplaces";
import type { SkillsetRenderResult } from "./render-result";
import { collectRenderResults } from "./render-result-collector";
import { selectorForPluginFeature } from "./source-unit-selector";
import type { BuildGraph, SourcePlugin, TargetName } from "./types";

export const LOSS_RULES = [
  "workspace/output-degraded",
  "workspace/output-unproven",
  "workspace/output-unsupported",
] as const satisfies readonly LintLossRuleId[];

/**
 * Where a target gets less than the source asks for, from the render results a
 * build records. They come before the unsupported-destination policy, so the
 * list is the same whether that policy stops the build or lets it pass.
 */
export async function collectLosses(
  graph: BuildGraph,
  { facts, render }: WorkspaceObservation
): Promise<LintObservation<readonly LintLoss[]>> {
  if (render.state !== "observed") return { reason: render.reason, state: "unavailable" };
  // The collector reads every lock it is given, and a skill can ship another workspace's lock as an example.
  const files = render.value.filter(({ isGeneratedLock, path: file }) => isGeneratedLock === true || path.posix.basename(file) !== "skillset.lock");
  const results = collectRenderResults(graph, files, {
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(files.map((file) => file.path)),
  });
  return {
    state: "observed",
    value: results.flatMap((result): LintLoss[] => {
      const ruleId = lossRuleFor(result);
      const { featureId, sourcePath, sourceUnit, target } = result;
      if (ruleId === undefined) return [];
      // Hooks in the shared plugin package are graded for every target, also one that doesn't get the plugin.
      const plugin = graph.plugins.find(({ id }) => sourceUnit === selectorForPluginFeature(id, "hooks"));
      if (plugin !== undefined && target !== undefined && !isPluginBuilt(graph, plugin, target)) return [];
      const unit = facts.units.find(({ draft, id }) => !draft && id === sourceUnit) ??
        (sourcePath === undefined ? undefined : unitAt(facts, sourcePath));
      return [{
        featureId,
        path: sourcePath ?? unit?.path ?? graph.rootConfigPath,
        reason: reasonOf(result),
        ruleId,
        ...(target === undefined ? {} : { target }),
        unit: unit?.id ?? WORKSPACE_UNIT,
      }];
    }),
  };
}

const isPluginBuilt = ({ root }: BuildGraph, { id, targets }: SourcePlugin, target: TargetName): boolean =>
  targets[target].enabled && isOutputSelected(root.outputs.targetOutputs[target].plugins, id);

function lossRuleFor({ status, target }: SkillsetRenderResult): LintLossRuleId | undefined {
  switch (status) {
    case "degraded":
      return "workspace/output-degraded";
    case "failed":
    case "lossy":
    case "unsupported":
      return "workspace/output-unsupported";
    case "metadata_only":
      // Without a target it is the compiler's own record, such as a changelog.
      return target === undefined ? undefined : "workspace/output-unproven";
    default:
      return undefined;
  }
}

function reasonOf({ destination, diagnostics = [], featureId, reason }: SkillsetRenderResult): string {
  const details = diagnostics.flatMap(({ message }) => message ?? []);
  return [
    ...(reason === undefined ? [] : [reason]),
    ...details.filter((detail) => detail !== reason),
  ].join("; ").replaceAll(".; ", ". ") || `${featureId} has no full equivalent${destination === undefined ? "" : ` in ${destination}`}`;
}
