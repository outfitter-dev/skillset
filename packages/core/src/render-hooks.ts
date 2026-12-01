import { getProviderHookEvidence } from "@skillset/provider-evidence";
import { readFile, readFileSync } from "./workspace-fs";
import { isAbsolute, join, relative } from "node:path";

import {
  resolveAdaptiveHookAttachmentsForTarget,
  type ResolvedAdaptiveHookAttachment,
} from "./adaptive-hook-attachments";
import type {
  EffectiveAdaptiveHookDefinition,
  EffectiveAdaptiveHookJsonRecord,
  EffectiveAdaptiveHookJsonValue,
} from "./adaptive-hook-effective";
import {
  adaptiveHookUnsupportedRenderReason,
  type AdaptiveHookRenderSurface,
} from "./adaptive-hook-render-support";
import { readRecord, readString, readStringArray } from "./config";
import { nativeHookEventName } from "./hook-capabilities";
import { validateHookDefinition } from "./hooks";
import { compareStrings, isPathInside } from "./path";
import { pluginPackageComponentFile } from "./plugin-component-paths";
import { exists, textFile } from "./render-support";
import { defineRenderResult } from "./render-result";
import { selectorForPluginFeature } from "./source-unit-selector";
import { renderValidatedJson } from "./structured-output";
import { targetDescriptor } from "./targets";
import type {
  BuildGraph,
  JsonRecord,
  JsonValue,
  RenderedFile,
  SourcePlugin,
  SourceSkill,
  TargetName,
} from "./types";
import { isJsonRecord } from "./yaml";

function targetLabel(target: TargetName): string {
  return targetDescriptor(target).displayLabel;
}

export async function renderAdaptivePluginHookFiles(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  basePath: string,
  preprocessCommand?: (command: string, source: string) => Promise<string>
): Promise<readonly RenderedFile[]> {
  const resolved = adaptivePluginHookAttachments(graph, plugin, target);
  if (resolved.length === 0) return [];
  const nativeSource = join(plugin.path, "hooks", "hooks.json");
  if (await exists(nativeSource)) {
    throw new Error(
      `skillset: plugin ${plugin.id} cannot combine adaptive hook attachments with native hooks/hooks.json for ${target}; choose one hook source model`
    );
  }

  const hooks: Record<string, JsonValue[]> = {};
  const scriptFiles = new Map<string, RenderedFile>();
  for (const item of resolved) {
    const event = nativeHookEventName(target, item.event);
    const eventGroups = hooks[event] ?? [];
    eventGroups.push(
      await renderAdaptiveHookGroup(
        graph,
        plugin,
        target,
        item,
        basePath,
        scriptFiles,
        preprocessCommand
      )
    );
    hooks[event] = eventGroups;
  }

  const normalized = normalizePluginHookEnvelope({ hooks }, target, `${plugin.id} adaptive hooks`);
  const outputPath = join(basePath, pluginPackageComponentFile(target, "hooks"));
  validateHookDefinition(normalized, {
    sourcePath: `${plugin.id} adaptive hooks -> ${outputPath}`,
    target,
  });

  // Status is presentation metadata: retain the useful command projection,
  // but make Cursor's weaker presentation visible at the authored source.
  const omittedStatusSources = target === "cursor" ? [...new Set(resolved.flatMap((item) => {
    const source = item.attachment.status !== undefined
      ? item.attachment.sourcePath
      : readString(item.definition.frontmatter, "status") !== undefined
        ? item.definition.sourcePath
        : undefined;
    return source === undefined ? [] : [(isAbsolute(source) ? relative(graph.rootPath, source) : source).replaceAll("\\", "/")];
  }))].sort(compareStrings) : [];
  const renderResults = omittedStatusSources.map((sourcePath) => defineRenderResult({
    destination: "hooks",
    diagnostics: [{ code: "hook-status-omitted", message: "Cursor hook output omits authored status presentation text.", path: sourcePath }],
    featureId: "adaptive-hooks",
    outputs: [{ kind: "adaptive-hook", path: outputPath }],
    reason: "Cursor hook output retains the command but omits authored status presentation text.",
    sourcePath,
    sourceUnit: selectorForPluginFeature(plugin.id, "hooks"),
    status: "degraded",
    target,
  }));

  return [
    {
      ...textFile(
        outputPath,
        renderValidatedJson(normalized, `${plugin.id} ${target} adaptive hooks`),
        relative(graph.rootPath, plugin.configPath)
      ),
      ...(renderResults.length === 0 ? {} : { renderResults }),
    },
    ...[...scriptFiles.values()].sort((left, right) =>
      compareStrings(left.path, right.path)
    ),
  ];
}

async function renderAdaptiveHookGroup(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  item: ResolvedAdaptiveHookAttachment,
  basePath: string,
  scriptFiles: Map<string, RenderedFile>,
  preprocessCommand?: (command: string, source: string) => Promise<string>
): Promise<JsonRecord> {
  validateSupportedAdaptiveHookRenderFields(item, target);
  const effective = effectiveAdaptiveHookDefinition(item, target);
  const matcher =
    item.attachment.match ??
    materializeEffectiveAdaptiveHookValue(effective.match);
  const statusMessage =
    item.attachment.status ?? readString(item.definition.frontmatter, "status");
  const group: JsonRecord = {
    ...(matcher === undefined ? {} : { matcher }),
    ...(target === "cursor" || statusMessage === undefined
      ? {}
      : { statusMessage }),
    hooks: [
      {
        command: await adaptiveHookCommand(
          graph,
          plugin,
          target,
          item,
          basePath,
          scriptFiles,
          preprocessCommand
        ),
        type: "command",
      },
    ],
  };
  return group;
}

function validateSupportedAdaptiveHookRenderFields(
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): void {
  const reason = adaptiveHookUnsupportedRenderReason(item, target, "plugin");
  if (reason !== undefined) {
    throw new Error(`skillset: ${reason}`);
  }
}

async function adaptiveHookCommand(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  item: ResolvedAdaptiveHookAttachment,
  basePath: string,
  scriptFiles: Map<string, RenderedFile>,
  preprocessCommand?: (command: string, source: string) => Promise<string>
): Promise<string> {
  const run = materializeEffectiveAdaptiveHookRecord(
    effectiveAdaptiveHookDefinition(item, target).run
  );
  const command = readString(run, "command");
  if (command !== undefined)
    return withAdaptiveHookContextCommand(
      withAdaptiveHookRunEnv(await (preprocessCommand?.(command, item.definition.sourcePath) ?? command), item, target),
      item,
      target
    );

  const script = readString(run, "script");
  if (script === undefined) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} must define run.command or run.script`
    );
  }
  const reference = item.definition.scriptReferences.find(
    (candidate) => candidate.reference === script
  );
  if (reference === undefined) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} has unresolved run.script ${script}`
    );
  }
  if (!isPathInside(plugin.path, reference.sourcePath, { allowEqual: true })) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} script must stay inside plugin ${plugin.id}`
    );
  }
  const relativeScriptPath = relative(
    plugin.path,
    reference.sourcePath
  ).replaceAll("\\", "/");
  const outputPath = join(basePath, relativeScriptPath);
  if (!scriptFiles.has(outputPath)) {
    scriptFiles.set(outputPath, {
      content: readFileSync(reference.sourcePath),
      mode: reference.mode,
      path: outputPath,
      sourcePath: relative(graph.rootPath, reference.sourcePath),
    });
  }
  const rootVariables =
    getProviderHookEvidence(target).pluginRuntime.rootEnvironment;
  // Claude and Codex share hooks/hooks.json. Use their documented common alias
  // so the same script command remains valid for both package consumers.
  const pluginRoot = rootVariables.includes("CLAUDE_PLUGIN_ROOT")
    ? "CLAUDE_PLUGIN_ROOT"
    : rootVariables[0];
  return withAdaptiveHookContextCommand(
    withAdaptiveHookRunEnv(
      `"$${pluginRoot}"/${shellLiteral(relativeScriptPath)}`,
      item,
      target
    ),
    item,
    target
  );
}

export function hasAdaptivePluginHookOutput(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): boolean {
  return adaptivePluginHookAttachments(graph, plugin, target).length > 0;
}

function adaptivePluginHookAttachments(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): readonly ResolvedAdaptiveHookAttachment[] {
  return resolveAdaptiveHookAttachmentsForTarget(
    graph.adaptiveHooks,
    graph.hookAttachments,
    target
  ).resolved.filter(
    (item) =>
      item.attachment.scope.kind === "plugin" &&
      item.attachment.scope.pluginId === plugin.id &&
      supportsAdaptiveHookTarget(item, target, "plugin")
  );
}

function supportsAdaptiveHookTarget(
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName,
  surface: AdaptiveHookRenderSurface
): boolean {
  return (
    providerListAllows(item.definition.providers, target) &&
    providerListAllows(item.attachment.providers, target) &&
    adaptiveHookUnsupportedRenderReason(item, target, surface) === undefined
  );
}

function providerListAllows(
  providers: readonly TargetName[] | undefined,
  target: TargetName
): boolean {
  return providers === undefined || providers.includes(target);
}

export function hasAdaptivePluginHookSources(plugin: SourcePlugin): boolean {
  return plugin.adaptiveHooks.length > 0 || plugin.hookAttachments.length > 0;
}

export function renderAdaptiveFrontmatterHooks(
  graph: BuildGraph,
  scope: ResolvedAdaptiveHookAttachment["attachment"]["scope"],
  target: TargetName,
  sourceLabel: string
): JsonRecord | undefined {
  const resolved = adaptiveHookAttachmentsForScope(graph, scope, target);
  if (resolved.length === 0) return undefined;

  const hooks: Record<string, JsonValue[]> = {};
  for (const item of resolved) {
    const event = nativeHookEventName(target, item.event);
    const eventGroups = hooks[event] ?? [];
    eventGroups.push(renderAdaptiveFrontmatterHookGroup(item, target));
    hooks[event] = eventGroups;
  }

  validateHookDefinition(
    { hooks },
    { sourcePath: `${sourceLabel} adaptive hooks`, target }
  );
  return hooks;
}

function renderAdaptiveFrontmatterHookGroup(
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): JsonRecord {
  validateSupportedAdaptiveFrontmatterHookFields(item, target);
  const effective = effectiveAdaptiveHookDefinition(item, target);
  const matcher =
    item.attachment.match ??
    materializeEffectiveAdaptiveHookValue(effective.match);
  const statusMessage =
    item.attachment.status ?? readString(item.definition.frontmatter, "status");
  return {
    ...(matcher === undefined ? {} : { matcher }),
    ...(statusMessage === undefined ? {} : { statusMessage }),
    hooks: [
      {
        command: adaptiveFrontmatterHookCommand(item),
        type: "command",
      },
    ],
  };
}

function validateSupportedAdaptiveFrontmatterHookFields(
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): void {
  const reason = adaptiveHookUnsupportedRenderReason(
    item,
    target,
    "frontmatter"
  );
  if (reason !== undefined) {
    throw new Error(`skillset: ${reason}`);
  }
}

function adaptiveFrontmatterHookCommand(
  item: ResolvedAdaptiveHookAttachment
): string {
  const run = materializeEffectiveAdaptiveHookRecord(
    effectiveAdaptiveHookDefinition(item, "claude").run
  );
  const command = readString(run, "command");
  if (command === undefined) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} must define run.command for frontmatter hook rendering`
    );
  }
  return withAdaptiveHookContextCommand(command, item, "claude");
}

function effectiveAdaptiveHookDefinition(
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): EffectiveAdaptiveHookDefinition {
  const effective = item.effectiveDefinition;
  if (effective?.target !== target) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} is missing its ${target} effective definition`
    );
  }
  return effective;
}

function materializeEffectiveAdaptiveHookValue(
  value: EffectiveAdaptiveHookJsonValue | undefined
): JsonValue | undefined {
  // Core freezes effective definitions; rendering emits an independent JSON value
  // through helpers whose legacy record types are mutable.
  return value === undefined
    ? undefined
    : (JSON.parse(JSON.stringify(value)) as JsonValue);
}

function materializeEffectiveAdaptiveHookRecord(
  value: EffectiveAdaptiveHookJsonRecord
): JsonRecord {
  return materializeEffectiveAdaptiveHookValue(value) as JsonRecord;
}

function withAdaptiveHookRunEnv(
  command: string,
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): string {
  const run = materializeEffectiveAdaptiveHookRecord(
    effectiveAdaptiveHookDefinition(item, target).run
  );
  const env = readRecord(run, "env");
  if (env === undefined) return command;
  const assignments = Object.entries(env)
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(
          `skillset: adaptive hook ${item.definition.name} run.env key ${key} is not a valid shell environment variable name`
        );
      }
      if (typeof value !== "string") {
        throw new Error(
          `skillset: adaptive hook ${item.definition.name} run.env key ${key} must be a string`
        );
      }
      return `${key}=${shellLiteral(value)}`;
    });
  if (assignments.length === 0) return command;
  return `env ${assignments.join(" ")} sh -c ${shellLiteral(command)}`;
}

function withAdaptiveHookContextCommand(
  command: string,
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): string {
  const context = effectiveAdaptiveHookDefinition(item, target).context;
  if (context === undefined) return command;
  const materializedContext = materializeEffectiveAdaptiveHookRecord(context);
  const strategy = readString(materializedContext, "strategy") ?? "none";
  if (strategy === "none") return command;
  if (strategy === "toolkit") {
    return withAdaptiveHookToolkitContextCommand(
      command,
      item,
      target,
      readStringArray(materializedContext, "env") ?? []
    );
  }
  if (strategy !== "inline") {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} context.strategy ${strategy} is not supported for rendering yet`
    );
  }
  const fields = readStringArray(materializedContext, "env") ?? [];
  if (fields.length === 0) {
    throw new Error(
      `skillset: adaptive hook ${item.definition.name} context.env must list fields for inline context rendering`
    );
  }
  const assignments = fields.map((field) =>
    adaptiveHookContextAssignment(field, item, target)
  );
  return `${assignments.join(" ")} ${command}`;
}

function withAdaptiveHookToolkitContextCommand(
  command: string,
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName,
  fields: readonly string[]
): string {
  const event = shellLiteral(item.event);
  const provider = `SKILLSET_PROVIDER=${target}`;
  const hookEvent = `SKILLSET_HOOK_EVENT=${event}`;
  const fieldArgs =
    fields.length === 0
      ? ""
      : ` --context-fields ${shellLiteral(fields.join(","))}`;
  const helper = `${provider} ${hookEvent} skillset hooks context --event ${event} --format env${fieldArgs}`;
  if (target === "cursor") {
    return `skillset_hook_payload="$(mktemp)" && trap 'rm -f "$skillset_hook_payload"' 0 && cat > "$skillset_hook_payload" && eval "$(${helper} < "$skillset_hook_payload")" && cat "$skillset_hook_payload" | ( ${command} )`;
  }
  return `eval "$(${helper})" && ${command}`;
}

function adaptiveHookContextAssignment(
  field: string,
  item: ResolvedAdaptiveHookAttachment,
  target: TargetName
): string {
  switch (field) {
    case "provider":
      return `SKILLSET_PROVIDER=${target}`;
    case "hook.event":
      return `SKILLSET_HOOK_EVENT=${shellLiteral(item.event)}`;
    case "session.id":
      return `SKILLSET_SESSION_ID="${targetSessionIdExpression(target)}"`;
    default:
      throw new Error(
        `skillset: adaptive hook ${item.definition.name} context.env field ${field} is not supported`
      );
  }
}

function targetSessionIdExpression(target: TargetName): string {
  return targetDescriptor(target).generatedSessionIdExpression;
}

function shellLiteral(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function adaptiveHookAttachmentsForScope(
  graph: BuildGraph,
  scope: ResolvedAdaptiveHookAttachment["attachment"]["scope"],
  target: TargetName
): readonly ResolvedAdaptiveHookAttachment[] {
  return resolveAdaptiveHookAttachmentsForTarget(
    graph.adaptiveHooks,
    graph.hookAttachments,
    target
  ).resolved.filter(
    (item) =>
      sameAdaptiveHookScope(item.attachment.scope, scope) &&
      supportsAdaptiveHookTarget(item, target, "frontmatter")
  );
}

function sameAdaptiveHookScope(
  left: ResolvedAdaptiveHookAttachment["attachment"]["scope"],
  right: ResolvedAdaptiveHookAttachment["attachment"]["scope"]
): boolean {
  return (
    left.kind === right.kind &&
    left.pluginId === right.pluginId &&
    left.skillId === right.skillId &&
    left.agentId === right.agentId
  );
}

export function skillScope(
  plugin: SourcePlugin | undefined,
  skill: SourceSkill
): ResolvedAdaptiveHookAttachment["attachment"]["scope"] {
  return {
    kind: "skill",
    ...(plugin === undefined ? {} : { pluginId: plugin.id }),
    skillId: skill.id,
  };
}

export async function renderNormalizedPluginHookFile(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  basePath: string,
  preprocessCommand?: (command: string, source: string) => Promise<string>
): Promise<RenderedFile | undefined> {
  const canonicalSource = join(plugin.path, "hooks", "hooks.json");
  if (!(await exists(canonicalSource))) return undefined;

  await validateHookJson(graph, canonicalSource, target);
  const parsed = JSON.parse(
    await readFile(canonicalSource, "utf8")
  ) as JsonValue;
  const normalized =
    isJsonRecord(parsed) && isJsonRecord(parsed.hooks)
      ? parsed
      : { hooks: parsed };
  const providerNative = normalizePluginHookEnvelope(
    normalized,
    target,
    relative(graph.rootPath, canonicalSource)
  );
  if (preprocessCommand !== undefined && isJsonRecord(providerNative.hooks)) {
    for (const entries of Object.values(providerNative.hooks)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!isJsonRecord(entry)) continue;
        const handlers = Array.isArray(entry.hooks) ? entry.hooks : [entry];
        for (const handler of handlers) {
          if (!isJsonRecord(handler) || typeof handler.command !== "string") continue;
          (handler as Record<string, JsonValue>).command = await preprocessCommand(handler.command, canonicalSource);
        }
      }
    }
  }
  const outputPath = join(basePath, pluginPackageComponentFile(target, "hooks"));
  validateHookDefinition(providerNative, {
    sourcePath: `${relative(graph.rootPath, canonicalSource)} -> ${outputPath}`,
    target,
  });
  return textFile(
    outputPath,
    renderValidatedJson(
      providerNative,
      `${relative(graph.rootPath, canonicalSource)} -> ${outputPath}`
    ),
    relative(graph.rootPath, canonicalSource)
  );
}

function normalizePluginHookEnvelope(
  normalized: JsonRecord,
  target: TargetName,
  sourceLabel: string
): JsonRecord {
  if (target !== "cursor" || !isJsonRecord(normalized.hooks)) return normalized;

  const hooks: Record<string, JsonValue> = {};
  let envelope: "flat" | "grouped" | undefined;
  for (const [event, groups] of Object.entries(normalized.hooks)) {
    if (groups === undefined) continue;
    const nativeEvent = nativeHookEventName(target, event);
    if (Object.hasOwn(hooks, nativeEvent)) {
      throw new Error(
        `skillset: Cursor hook file ${sourceLabel} maps multiple events to ${nativeEvent}; keep only one canonical or native spelling.`
      );
    }
    if (!Array.isArray(groups)) {
      hooks[nativeEvent] = groups;
      continue;
    }
    const eventEntries: JsonValue[] = [];
    for (const entry of groups) {
      if (!isJsonRecord(entry)) {
        eventEntries.push(entry);
        continue;
      }
      const entryEnvelope = Array.isArray(entry.hooks) ? "grouped" : "flat";
      if (envelope !== undefined && envelope !== entryEnvelope) {
        throw new Error(
          `skillset: Cursor hook file ${sourceLabel} mixes grouped compatibility hooks with flat native handlers; choose one envelope.`
        );
      }
      envelope = entryEnvelope;
      if (entryEnvelope === "flat") {
        eventEntries.push(entry);
        continue;
      }
      for (const field of Object.keys(entry)) {
        if (field !== "hooks" && field !== "matcher") {
          throw new Error(
            `skillset: Cursor hook file ${sourceLabel} cannot lower compatibility group field ${field} for ${event}; use a flat Cursor-native handler or remove the field.`
          );
        }
      }
      const matcher = entry.matcher;
      for (const handler of entry.hooks as JsonValue[]) {
        if (!isJsonRecord(handler)) {
          eventEntries.push(handler);
          continue;
        }
        if (matcher !== undefined && handler.matcher !== undefined) {
          throw new Error(
            `skillset: Cursor hook file ${sourceLabel} defines matcher on both the compatibility group and handler for ${event}.`
          );
        }
        eventEntries.push({
          ...handler,
          ...(matcher === undefined ? {} : { matcher }),
        });
      }
    }
    hooks[nativeEvent] = eventEntries;
  }

  return { ...normalized, version: normalized.version ?? 1, hooks };
}

export async function validateHookJson(
  graph: BuildGraph,
  sourcePath: string,
  target: TargetName
): Promise<void> {
  if (!(await exists(sourcePath))) return;

  const sourceLabel = relative(graph.rootPath, sourcePath);
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(await readFile(sourcePath, "utf8")) as JsonValue;
  } catch (error) {
    const provider = targetLabel(target);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `skillset: ${provider} hook file ${sourceLabel} is not valid JSON: ${message}`
    );
  }

  validateHookDefinition(parsed, {
    acceptCompatibilityEnvelope: target === "cursor",
    sourcePath: sourceLabel,
    target,
  });
}
