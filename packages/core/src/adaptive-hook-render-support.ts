import { resolveAdaptiveHookAttachmentsForTarget } from "./adaptive-hook-attachments";
import type { ResolvedAdaptiveHookAttachment } from "./adaptive-hook-attachments";
import { adaptiveHookRenderIssue } from "./adaptive-hook-classifier";
import type { AdaptiveHookRenderSurface } from "./adaptive-hook-classifier";
import { isOutputSelected } from "./config";
import { pluginPackageComponentFile } from "./plugin-component-paths";
import { targetNames } from "./targets";
import type { BuildGraph, SourcePlugin, TargetName } from "./types";

export {
  adaptiveHookIntentIsRenderable,
  classifyAdaptiveHookIntent,
  type AdaptiveHookIntentClassification,
  type AdaptiveHookIntentStatus,
  type AdaptiveHookRenderSurface,
} from "./adaptive-hook-classifier";

export const adaptiveHookUnsupportedRenderReason = (
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName,
  surface: AdaptiveHookRenderSurface
): string | undefined => adaptiveHookRenderIssue(item, target, surface)?.reason;

const pluginAttachments = (
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
) =>
  resolveAdaptiveHookAttachmentsForTarget(
    graph.adaptiveHooks,
    graph.hookAttachments,
    target
  ).resolved.filter(
    ({ attachment }) =>
      attachment.scope.kind === "plugin" &&
      attachment.scope.pluginId === plugin.id
  );

export const pluginHookPeers = (
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): readonly TargetName[] => {
  const path = pluginPackageComponentFile(target, "hooks");
  return targetNames().filter(
    (peer) =>
      peer !== target &&
      plugin.targets[peer].enabled &&
      isOutputSelected(graph.root.outputs.targetOutputs[peer].plugins, plugin.id) &&
      pluginPackageComponentFile(peer, "hooks") === path
  );
};

export const adaptivePluginHookAttachments = (
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): readonly ResolvedAdaptiveHookAttachment[] => {
  const candidates = pluginAttachments(graph, plugin, target).map((item) => ({
    issue: adaptiveHookRenderIssue(item, target, "plugin"),
    item,
  }));
  const live = candidates
    .filter(({ issue }) => issue === undefined)
    .map(({ item }) => item);
  if (
    live.length === 0 ||
    !candidates.some(({ issue }) => issue?.kind === "unreachable-matcher")
  ) {
    return live;
  }

  // A shared file may already need this exact attachment for a live peer.
  // Keep its inert matcher in place without creating output or claiming support.
  // Each writer still renders its own overrides and must produce identical bytes.
  const peers = pluginHookPeers(graph, plugin, target)
    .flatMap((peer) =>
      pluginAttachments(graph, plugin, peer).filter(
        (item) => adaptiveHookRenderIssue(item, peer, "plugin") === undefined
      )
    );
  return candidates
    .filter(
      ({ item, issue }) =>
        issue === undefined ||
        (issue.kind === "unreachable-matcher" &&
          peers.some(
            (peer) =>
              peer.attachment === item.attachment &&
              peer.definition === item.definition &&
              peer.event === item.event
          ))
    )
    .map(({ item }) => item);
};
