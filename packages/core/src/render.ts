import { createProjectCopyPlan, type ProjectCopyPlan } from "./project-copy-plan";
import { createPluginContentPlan } from "./plugin-content-plan";
import { type AuthoredMarkdownSources, planSkillContent, withSkillContent } from "./skill-content-plan";
import type { BuildScope } from "./types";
import { assertRenderedMarkdownLinks } from "./rendered-markdown-links";
import { assertResolvedSourceFrontmatter } from "./unresolved-frontmatter";
import { isOpaquePluginIsland, isTextIslandFile } from "./native-island-preprocess";
import { directoryExists, MISSING_PATH_ENOENT } from "./fs-existence";
import { readdir, readFile, readFileSync, stat, statSync } from "./workspace-fs";
import { createHash } from "node:crypto";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  RENDERED_METADATA_SCHEMA_KEY,
  RENDERED_METADATA_SCHEMA_VERSION,
  RETIRED_RENDERED_SKILL_METADATA_KEYS,
} from "@skillset/schema";
import { lowerTransform, recognizeTransforms } from "@skillset/transforms";

import { resolveAdaptiveHookAttachmentsForTarget } from "./adaptive-hook-attachments";
import {
  isOutputSelected,
  mergeRecords,
  readRecord,
  readString,
  readStringArray,
  stripSourceFrontmatter,
} from "./config";
import {
  pluginDependencies,
  pluginDependencyHashSummaries,
  pluginDependencySummaries,
  renderCodexDependencyNotice,
} from "./dependencies";
import { resolveLicense, type ResolvedLicense } from "./licenses";
import { compareStrings, isPathInside, logicalDiagnosticPath, toLogicalDiagnosticPath } from "./path";
import { SkillsetFeatureDiagnosticError } from "./operation-result";
import { DEFAULT_LOCK_PATHS } from "./managed-lock-location";
import { configuredOutputRoots } from "./resolver";
import { InputValidationError } from "./input-validation-error";
import { getSkillsetFeature } from "./feature-registry";
import {
  type RenderedSkillCopy,
} from "./project-use";
import { withLockProvenance } from "./lock-provenance";
import { lockVersionForItems } from "./generated-lock";
import { assertCasePortableRenderedPaths, planRenderedFiles, sharedProviderTargets } from "./output-plan";
import { normalizeGeneratedFileMode } from "./generated-file-mode";
import {
  isDefaultPluginOutputRoot,
  LEGACY_CHATGPT_BUNDLE_SEGMENT,
  pluginBundleRoot,
  pluginLockRootPath,
  pluginManifestDirectory,
  pluginManifestPath,
} from "./plugin-output";
import { pluginComponentPath, pluginPackageComponentFile } from "./plugin-component-paths";
import {
  rewriteResourceLinks,
} from "./resources";
import {
  readAllowedTools,
  readClaudeNativeToolRules,
  readEffectiveSkillInvocationDisabled,
} from "./skill-policy";
import {
  formatPreprocessDependency,
  isMarkdownSource,
  preprocessText,
  readPreprocessDependencySync,
  renderPromptArgumentsNotice,
} from "./preprocess";
import { preprocessProjectAgentText } from "./project-agent-preprocess";
import { recordReferencesFor } from "./reference-recorder";
import {
  resolveProjectAgentSkills,
  type ResolvedProjectAgentSkill,
} from "./project-agent-skills";
import { renderChangelogProjections, type ChangelogProjection } from "./changelog";
import {
  renderValidatedJson,
  renderValidatedMarkdown,
  renderValidatedToml,
  renderValidatedYaml,
  validateGeneratedStructuredOutput,
} from "./structured-output";
import type {
  AppliedTransform,
  BuildGraph,
  JsonRecord,
  JsonValue,
  RenderedFile,
  SourceIslandFile,
  SourceOrigin,
  SourcePlugin,
  SourcePluginFeature,
  SourceProjectAgent,
  SourceResource,
  SourceSkill,
  StandaloneSkill,
  TargetName,
} from "./types";
import { targetDescriptor, targetNames } from "./targets";
import { pluginVersion, rootVersion, skillVersion, skillVersionLabel } from "./versioning";
import { isJsonRecord, parseMarkdown, stringifyJson } from "./yaml";
import { listProviderSkillFrontmatterFields, SKILL_FILE } from "@skillset/provider-evidence";

export { assertCasePortableRenderedPaths } from "./output-plan";
import {
  collectFiles,
  copyFileFromSource,
  copyPath,
  exists,
  GENERATED_BY,
  lockRootsFor,
  normalizeManagedRelativePath,
  renderedFileModes,
  textFile,
  WORKSPACE_LOCK_ROOT,
  type LockItem,
  type LockRoot,
} from "./render-support";
import { compareRenderedPaths, hashRenderedFiles } from "./rendered-files-hash";
import {
  renderCodexInterface,
  renderPluginManifest,
  withOptionalSurfacePaths,
} from "./render-plugin-manifest";
import {
  renderAgentSkillStandards,
  shouldCoalesceStandaloneCodexSkill,
} from "./render-agent-skills";
import {
  draftSkillDescription,
  renderAgentSkillStandardMarkdown,
} from "./render-agent-skills-standard";
import {
  classifyAgentPluginStandard,
  copyAgentPluginSupportPath,
  renderAgentPluginStandardPackages,
} from "./render-agent-plugins-standard";
import {
  renderAgentPluginsMcp,
  providerMcpSupportPaths,
  renderProviderMcp,
} from "./portable-mcp";
import {
  renderCodexSkillAgentFile,
  renderSkillToolsMetadataFile,
  type RenderedSkillAuxiliaryFile,
} from "./render-codex-skill-sidecars";
import { renderRules } from "./render-rules";
import {
  renderAdaptiveFrontmatterHooks,
  renderAdaptivePluginHookFiles,
  renderNormalizedPluginHookFile,
  skillScope,
} from "./render-hooks";
import {
  renderProjectSessionStartHooks,
  type RenderedProjectHook,
} from "./render-project-hooks";
import { liveRenderDestination, type RenderDestination } from "./build-destination";
import { hashOwnedSettingsEntries } from "./settings-entry";
import {
  marketplaceLockProvenance,
  marketplaceStateFor,
  renderChatGptMarketplace,
  renderClaudeMarketplace,
  renderCursorMarketplace,
} from "./render-marketplaces";

const textDecoder = new TextDecoder();

interface TranslatedBody {
  readonly text: string;
  readonly transforms: readonly AppliedTransform[];
}

/**
 * Lower a Claude-dialect body into Codex surface forms. Every recognized
 * construct with a faithful Codex lowering (bidirectional or to-codex) is
 * replaced in place; replacements apply last-to-first by index so earlier
 * spans stay valid. `lowering: "none"` constructs pass through untouched —
 * lint owns those. Returns the applied intents with occurrence counts,
 * sorted by intent, for lock provenance.
 */
function translateClaudeDialect(body: string): TranslatedBody {
  const matches = recognizeTransforms(body, "claude");
  const counts = new Map<string, number>();
  let text = body;
  for (const match of [...matches].reverse()) {
    const lowered = lowerTransform(match, "codex");
    if (lowered === undefined) continue;
    text = `${text.slice(0, match.index)}${lowered}${text.slice(match.index + match.text.length)}`;
    counts.set(match.intent, (counts.get(match.intent) ?? 0) + 1);
  }
  const transforms = [...counts.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([intent, count]) => ({ count, intent }));
  return { text, transforms };
}

interface RenderedIslandFile {
  readonly file: RenderedFile;
  readonly preprocessDependencies: readonly string[];
  readonly validation: "opaque-copy" | "structured";
}

interface RenderedProjectAgentFile {
  readonly file: RenderedFile;
  readonly preprocessDependencies: readonly string[];
  readonly skillReferences: readonly ResolvedProjectAgentSkill[];
  readonly target: TargetName;
}

export async function renderBuildGraph(
  graph: BuildGraph,
  destination: RenderDestination = liveRenderDestination(graph.rootPath),
  scopes?: readonly BuildScope[],
  projectCopies: ProjectCopyPlan = createProjectCopyPlan(graph)
): Promise<readonly RenderedFile[]> {
  await assertPortableSourceNames(graph);
  await assertResolvedSourceFrontmatter(graph);
  const rendered: RenderedFile[] = [];
  const lockRoots = new Map<string, LockRoot>();
  rendered.push(...renderRepositoryReadmes(graph));
  // Builds own every provider catalog they write, so each one is lock-recorded
  // and `explain`, `check`, and later builds can trace it (SET-693).
  const marketplaceCatalogs: readonly (readonly [TargetName, readonly RenderedFile[]])[] = [
    ["claude", await renderClaudeMarketplace(graph)],
    ["codex", await renderChatGptMarketplace(graph)],
    ["cursor", await renderCursorMarketplace(graph)],
  ];
  for (const [target, files] of marketplaceCatalogs) {
    rendered.push(...files);
    const file = files[0];
    if (file === undefined) continue;
    lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace").items.push({
      consumers: [{ phase: "delta", target }],
      feature: "marketplaces",
      fileModes: renderedFileModes(WORKSPACE_LOCK_ROOT, files),
      files: [file.path],
      kind: "plugin-feature",
      name: target === "codex" ? "chatgpt-marketplace" : `${target}-marketplace`,
      outputHash: hashRenderedFiles(WORKSPACE_LOCK_ROOT, files),
      outputPath: file.path,
      owner: { target },
      role: "bundle",
      sourceHash: await hashMarketplaceSource(graph, target),
      sourcePath: relative(graph.rootPath, graph.rootConfigPath),
      targetState: "generated",
      validation: "structured",
    });
  }
  rendered.push(...labelPackageWriter(
    await renderAgentPluginStandardPackages(graph, lockRoots),
    "agent-plugins-1.0"
  ));
  rendered.push(
    ...(await renderAgentSkillStandards(
      graph,
      lockRoots,
      lockItemForSkill,
      (plugin, skill, baselineContent) =>
        renderCodexSkillMarkdownFromStandard(
          graph,
          plugin,
          skill,
          baselineContent
        )
    ))
  );

  for (const plugin of graph.plugins) {
    rendered.push(...(await renderPluginSharedSkills(graph, plugin, lockRoots)));
  }

  for (const plugin of graph.plugins) {
    for (const target of targetNames()) {
      rendered.push(...labelPackageWriter(
        await renderPluginTarget(graph, plugin, target, lockRoots),
        target
      ));
    }
  }

  for (const skill of graph.standaloneSkills) {
    for (const target of targetNames()) {
      rendered.push(...(await renderStandaloneSkill(graph, skill, target, lockRoots)));
    }
  }

  for (const copy of projectCopies.copies) {
    for (const target of targetNames()) {
      rendered.push(...(await renderProjectSkillCopy(graph, copy, target, lockRoots, projectCopies)));
    }
  }

  rendered.push(...(await renderProjectAgents(graph, lockRoots)));
  rendered.push(...(await renderRules(graph, lockRoots)));
  const projectIslands = await renderProjectIslands(graph, lockRoots);
  const workspaceLock = lockRoots.get(WORKSPACE_LOCK_ROOT);
  const projectIslandItems = new Map(
    workspaceLock?.items.filter((item) => item.kind === "island").map((item) => [item.outputPath, item]) ?? []
  );
  const projectHooks = await renderProjectSessionStartHooks(
    graph,
    new Map(projectIslands.map((file) => {
      const item = projectIslandItems.get(file.path);
      if (item === undefined) throw new Error(`skillset: missing island lock item for ${file.path}`);
      return [file.path, { file, sourceHash: item.sourceHash }];
    })),
    destination
  );
  const composedSettingsPaths = new Set(projectHooks.map((hook) => hook.file.path));
  const managedSettingsPaths = new Set(projectHooks.filter((hook) => hook.managed).map((hook) => hook.file.path));
  rendered.push(...projectIslands.filter((file) => !composedSettingsPaths.has(file.path)));
  if (workspaceLock !== undefined) {
    for (let index = workspaceLock.items.length - 1; index >= 0; index--) {
      const item = workspaceLock.items[index];
      if (item?.kind === "island" && managedSettingsPaths.has(item.outputPath)) {
        workspaceLock.items.splice(index, 1);
      } else if (item?.kind === "island") {
        const handback = projectHooks.find((hook) => !hook.managed && hook.file.path === item.outputPath);
        if (handback !== undefined) {
          // After off, the island owns the file; retain accepted foreign bytes as its baseline.
          workspaceLock.items[index] = {
            ...item,
            fileModes: renderedFileModes(WORKSPACE_LOCK_ROOT, [handback.file]),
            outputHash: hashRenderedFiles(WORKSPACE_LOCK_ROOT, [handback.file]),
            ...(handback.renderInputsHash === undefined ? {} : { renderInputsHash: handback.renderInputsHash }),
          };
        }
      }
    }
  }
  // A retired entry is a one-time cleanup write. Only the current spelling is
  // a destination, so normal output and prefix collisions remain errors.
  const cleanup = projectHooks.filter((hook) => hook.file.settingsCaseRole === "retired");
  rendered.push(...projectHooks.filter((hook) => hook.file.settingsCaseRole !== "retired").map((hook) => hook.file));
  const managedProjectHooks = projectHooks.filter((item) => item.managed);
  if (managedProjectHooks.length > 0) {
    const projectHookLock = lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace");
    for (const hook of managedProjectHooks) {
      projectHookLock.items.push(lockItemForProjectHook(graph, hook));
    }
  }
  rendered.push(...(await renderChangelogs(graph, lockRoots)));
  if (Object.keys(graph.root.marketplaces).length > 0 || graph.nativeRootRuleSource !== undefined) {
    lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace");
  }
  assertPluginPackagePathCompatibility(graph, rendered);
  assertPortableOutputNames(rendered);
  assertNoLockLocationTaken(graph, rendered);
  rendered.push(...(await renderLockFiles(graph, lockRoots)));
  const planned = [...planRenderedFiles(rendered), ...cleanup.map((hook) => hook.file)]
    .sort((left, right) => compareStrings(left.path, right.path))
    .map((file) => validateRenderedFile(file));
  assertRenderedMarkdownLinks(graph, planned, lockRoots, scopes);
  return planned;
}


/** @internal Render selected standard artifacts without production lock claims. */
export async function renderStandardProjectionBuildGraph(
  graph: BuildGraph
): Promise<readonly RenderedFile[]> {
  await assertPortableSourceNames(graph);
  await assertResolvedSourceFrontmatter(graph);
  const lockRoots = new Map<string, LockRoot>();
  const rendered = await renderStandardProjectionArtifacts(graph, lockRoots);
  assertPortableOutputNames(rendered);
  const planned = [...planRenderedFiles(rendered)]
    .sort((left, right) => compareStrings(left.path, right.path))
    .map((file) => validateRenderedFile(file));
  assertRenderedMarkdownLinks(graph, planned, lockRoots);
  return planned;
}

async function renderStandardProjectionArtifacts(
  graph: BuildGraph,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const pluginSkills = (
    await Promise.all(
      graph.plugins.map((plugin) =>
        renderPluginSharedSkills(graph, plugin, lockRoots)
      )
    )
  ).flat();
  return [
    ...(await renderAgentPluginStandardPackages(graph, lockRoots, false)),
    ...pluginSkills,
    ...(await renderAgentSkillStandards(
      graph,
      lockRoots,
      lockItemForSkill,
      (plugin, skill, baselineContent) =>
        renderCodexSkillMarkdownFromStandard(
          graph,
          plugin,
          skill,
          baselineContent
        )
    )),
    ...(await renderRules(graph, lockRoots)),
  ];
}

function shouldRenderPlugin(graph: BuildGraph, plugin: SourcePlugin, target: TargetName): boolean {
  return (
    plugin.targets[target].enabled &&
    isOutputSelected(graph.root.outputs.targetOutputs[target].plugins, plugin.id)
  );
}

function shouldRenderStandaloneSkill(
  graph: BuildGraph,
  skill: StandaloneSkill,
  target: TargetName
): boolean {
  return (
    skill.targets[target].enabled &&
    isOutputSelected(graph.root.outputs.targetOutputs[target].skills, skill.id)
  );
}

function renderRepositoryReadmes(graph: BuildGraph): readonly RenderedFile[] {
  const rendered: RenderedFile[] = [];
  const renderAgentPlugins =
    graph.standardProjections.adopted.includes("agent-plugins-1.0") &&
    graph.plugins.some(
      (plugin) => classifyAgentPluginStandard(plugin).status === "supported"
    );
  const activeTargets = targetNames().filter((target) =>
    graph.plugins.some((plugin) => shouldRenderPlugin(graph, plugin, target))
  );
  const outputRoots = new Set(activeTargets.map((target) => graph.root.outputs.plugins[target]));
  if (renderAgentPlugins) outputRoots.add("plugins");
  if (outputRoots.size === 1 && (activeTargets.length > 0 || renderAgentPlugins)) {
    const [outputRoot] = outputRoots;
    if (outputRoot !== undefined && isDefaultPluginOutputRoot(outputRoot)) {
      const bundleLines = activeTargets.length === 0
        ? []
        : ["- `<plugin-id>/` contains one package shared by all enabled targets."];
      rendered.push(
        textFile(
          join(outputRoot, "README.md").replaceAll("\\", "/"),
          [
            "# Skillset Plugins",
            "",
            "Generated Skillset plugin repository.",
            "",
            ...(renderAgentPlugins && activeTargets.length === 0
              ? [
                  "- `<plugin-id>/` contains each Agent Plugins 1.0 package.",
                ]
              : []),
            ...bundleLines,
            "- `skillset.lock` records deterministic generated-state provenance.",
            "",
          ].join("\n")
        )
      );
      return rendered;
    }
  }
  for (const target of activeTargets) {
    const outputRoot = graph.root.outputs.plugins[target];
    rendered.push(
      textFile(
        join(outputRoot, "README.md").replaceAll("\\", "/"),
        [
          isDefaultPluginOutputRoot(outputRoot) ? "# Skillset Plugins" : `# ${targetLabel(target)} Plugins`,
          "",
          isDefaultPluginOutputRoot(outputRoot) ? "Generated Skillset plugin repository." : `Generated ${targetLabel(target)} plugin repository.`,
          "",
          ...(renderAgentPlugins && isDefaultPluginOutputRoot(outputRoot)
            ? [
                "- `<plugin-id>/` contains each Agent Plugins 1.0 package.",
              ]
            : []),
          ...marketplaceReadmeLines(outputRoot, target),
          "- `skillset.lock` records deterministic generated-state provenance.",
          "",
        ].join("\n")
      )
    );
  }
  if (
    renderAgentPlugins &&
    !activeTargets.some((target) =>
      isDefaultPluginOutputRoot(graph.root.outputs.plugins[target])
    )
  ) {
    rendered.push(
      textFile(
        "plugins/README.md",
        [
          "# Skillset Plugins",
          "",
          "Generated Skillset plugin repository.",
          "",
          "- `<plugin-id>/` contains each Agent Plugins 1.0 package.",
          "- `skillset.lock` records deterministic generated-state provenance.",
          "",
        ].join("\n")
      )
    );
  }
  return rendered;
}

function targetLabel(target: TargetName): string {
  return targetDescriptor(target).displayLabel;
}

function marketplaceReadmeLines(outputRoot: string, target: TargetName): readonly string[] {
  const packages = "- `plugins/<plugin-id>/` contains each shared plugin package.";
  const directory = pluginManifestDirectory(target);
  if (directory === "") return [packages];
  const catalog = `${directory}/marketplace.json`;
  return [
    isDefaultPluginOutputRoot(outputRoot)
      ? `- \`../${catalog}\` indexes generated ${targetLabel(target)} plugins.`
      : `- \`${catalog}\` indexes the generated plugins.`,
    packages,
  ];
}

async function renderPluginTarget(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  if (!shouldRenderPlugin(graph, plugin, target)) return [];
  validateInternalPluginDependenciesForTarget(graph, plugin, target);

  const rendered: RenderedFile[] = [];
  const configuredOutputRoot = "plugins";
  const basePath = pluginBundleRoot(configuredOutputRoot, target, plugin);
  const outputRoot = pluginLockRootPath(configuredOutputRoot, target, plugin);
  const enabledSkills = plugin.skills.filter((skill) => skill.targets[target].enabled);
  const dependencySummaries = pluginDependencySummaries(graph, plugin);
  const rootLicense = await resolveRootLicense(graph);
  const pluginLicense = await resolvePluginLicense(graph, plugin, rootLicense);
  const pluginManifest = renderPluginManifest(
    graph,
    plugin,
    target,
    enabledSkills,
    pluginLicense
  );
  const manifestFile = textFile(
    pluginManifestPath(outputRoot, target, plugin),
    renderValidatedJson(
      pluginManifest,
      `${plugin.id} ${target} plugin manifest`
    ),
    relative(graph.rootPath, plugin.configPath)
  );

  rendered.push(manifestFile);
  const pluginRootFiles = [manifestFile];
  const standardOwner =
    graph.standardProjections.adopted.includes("agent-plugins-1.0") &&
    classifyAgentPluginStandard(plugin).status === "supported";
  if (pluginLicense !== undefined && (!standardOwner || target === "codex")) {
    const licenseFile = licenseFileFor(join(basePath, "LICENSE.txt"), pluginLicense);
    rendered.push(licenseFile);
    pluginRootFiles.push(licenseFile);
  }
  // The standard package owns root support files; Codex coalesces into it.
  // Without it, each target keeps only the companions its registry support
  // proves, as with LICENSE above.
  const supportPaths = standardOwner
    ? target === "codex" ? ["README.md", "CHANGELOG.md", "assets", "scripts", "src", "shared"] as const : []
    : fallbackSupportPaths(target);
  const supportFiles: RenderedFile[] = [];
  for (const supportPath of supportPaths) {
    supportFiles.push(...(await copyAgentPluginSupportPath(
      graph,
      plugin,
      basePath,
      supportPath
    )));
  }
  rendered.push(...(await renderPluginFeatureFiles(graph, plugin, target, basePath, outputRoot, lockRoots)));
  const contentPlanner = createPluginContentPlan(graph, plugin, basePath, target);
  const adaptiveHookFiles = await renderAdaptivePluginHookFiles(graph, plugin, target, basePath, contentPlanner.processHookCommand);
  const companionFiles = await copyPluginCompanionFiles(
    graph,
    plugin,
    target,
    basePath,
    pluginManifest,
    contentPlanner.processHookCommand
  );
  const contentPlan = await contentPlanner.finish([...supportFiles, ...adaptiveHookFiles, ...companionFiles]);
  rendered.push(...contentPlan.files);
  pluginRootFiles.push(...contentPlan.files);
  rendered.push(...(await renderPluginIslands(graph, plugin, target, basePath, outputRoot, lockRoots)));
  assertPluginPackagePathCompatibility(graph, labelPackageWriter(pluginRootFiles, target));
  const pluginOwnedFiles = planRenderedFiles(pluginRootFiles);
  const pluginItem = lockItemForPlugin({
      files: pluginOwnedFiles,
      graph,
      license: pluginLicense,
      outputRoot,
      plugin,
      // This item owns coalesced standard support as well as native companions.
      // Adaptive hook files retain their separate source-hash ownership.
      sourceFiles: contentPlan.files.filter(file =>
        !adaptiveHookFiles.some(hook => hook.path === file.path)
      ),
      preprocessDependencies: contentPlan.preprocessDependencies,
      target,
    });
  lockRootsFor(lockRoots, outputRoot, pluginLockRootTarget(graph, plugin, target)).items.push(
    standardOwner && target === "codex"
      ? {
          ...pluginItem,
          consumers: [
            { phase: "baseline", standardProfile: "agent-plugins-1.0" },
            { phase: "delta", target: "codex" },
          ],
          owner: { standardProfile: "agent-plugins-1.0" },
          role: "standard",
        }
      : {
          ...pluginItem,
          consumers: [{ phase: "delta", target }],
          owner: { target },
        }
  );
  return rendered;
}

const FALLBACK_SUPPORT_FEATURES = [
  { featureId: "plugin-readme", path: "README.md" },
  { featureId: "plugin-assets", path: "assets" },
  { featureId: "plugin-scripts", path: "scripts" },
  { featureId: "plugin-src", path: "src" },
] as const;

/** Support paths a target copies without the standard package: only registry-proven pass-through or native support. */
function fallbackSupportPaths(target: TargetName): readonly string[] {
  return FALLBACK_SUPPORT_FEATURES.filter(({ featureId }) => {
    const status = getSkillsetFeature(featureId)?.targetSupport[target].status;
    return status === "pass_through" || status === "native";
  }).map(({ path }) => path);
}

/** Which projection produced a package file, so path conflicts can name both writers. */
const packageWriters = new WeakMap<RenderedFile, string>();

function labelPackageWriter(
  files: readonly RenderedFile[],
  writer: string
): readonly RenderedFile[] {
  for (const file of files) {
    if (!packageWriters.has(file)) packageWriters.set(file, writer);
  }
  return files;
}

function describePackageWriter(file: RenderedFile): string {
  const source = file.sourcePath ?? "generated output";
  const writer = packageWriters.get(file);
  return writer === undefined ? source : `${writer} (from ${source})`;
}

function assertPluginPackagePathCompatibility(
  graph: BuildGraph,
  files: readonly RenderedFile[]
): void {
  const byPath = new Map<string, RenderedFile[]>();
  for (const file of files) {
    if (!file.path.startsWith("plugins/")) continue;
    byPath.set(file.path, [...(byPath.get(file.path) ?? []), file]);
  }
  for (const [outputPath, candidates] of byPath) {
    const [first] = candidates;
    if (first === undefined || candidates.length < 2) continue;
    const conflict = candidates.slice(1).find(
      (candidate) =>
        candidate.mode !== first.mode ||
        !Buffer.from(candidate.content).equals(Buffer.from(first.content))
    );
    if (conflict === undefined) continue;
    const parts = outputPath.split("/");
    const pluginId = parts[1] ?? "unknown";
    throw new SkillsetFeatureDiagnosticError({
      code: "plugin-package-path-conflict",
      featureId: "plugin-packages",
      message:
        `skillset: plugin ${pluginId} package path ${outputPath} has conflicting writers ` +
        `${describePackageWriter(first)} and ${describePackageWriter(conflict)}`,
      path: outputPath,
    });
  }
}

function validateInternalPluginDependenciesForTarget(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): void {
  for (const dependency of pluginDependencies(graph, plugin)) {
    if (dependency.kind !== "internal") continue;
    const dependencyPlugin = graph.plugins.find((candidate) => candidate.id === dependency.name);
    if (dependencyPlugin === undefined) continue;
    if (shouldRenderPlugin(graph, dependencyPlugin, target)) continue;
    throw new Error(
      `skillset: plugin ${plugin.id} depends on ${dependency.name}, but ${dependency.name} is not emitted for ${target}`
    );
  }
}

interface ProviderSkillRendering {
  readonly markdown: RenderedSkillMarkdown;
  readonly provider: TargetName | "agent-plugins-1.0";
}

async function renderPluginSharedSkills(
  graph: BuildGraph,
  plugin: SourcePlugin,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  const skillByName = new Map<string, SourceSkill>();
  for (const skill of plugin.skills) {
    const existing = skillByName.get(skill.id);
    if (existing !== undefined) {
      throw new SkillsetFeatureDiagnosticError({
        code: "plugin-skill-flattening-conflict",
        featureId: "plugin-skills",
        message:
          `skillset: plugin ${plugin.id} skills flatten to duplicate name ${skill.id}: ` +
          `${logicalDiagnosticPath(graph.rootPath, existing.sourcePath)} and ${logicalDiagnosticPath(graph.rootPath, skill.sourcePath)}`,
        path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
      });
    }
    skillByName.set(skill.id, skill);
  }
  const rootLicense = await resolveRootLicense(graph);
  const pluginLicense = await resolvePluginLicense(graph, plugin, rootLicense);
  const packageRoot = pluginBundleRoot("plugins", "codex", plugin);
  for (const skill of plugin.skills) {
    rendered.push(
      ...(await renderPluginSharedSkillFiles(
        graph,
        plugin,
        skill,
        packageRoot,
        lockRoots,
        pluginLicense
      ))
    );
  }
  return rendered;
}

async function renderPluginSharedSkillFiles(
  graph: BuildGraph,
  plugin: SourcePlugin,
  skill: SourceSkill,
  packageRoot: string,
  lockRoots: Map<string, LockRoot>,
  inheritedLicense: ResolvedLicense | undefined
): Promise<readonly RenderedFile[]> {
  const targets = targetNames().filter(
    (target) =>
      shouldRenderPlugin(graph, plugin, target) && skill.targets[target].enabled
  );
  const standardConsumer =
    graph.standardProjections.adopted.includes("agent-plugins-1.0") &&
    classifyAgentPluginStandard(plugin).status === "supported";
  if (!standardConsumer && targets.length === 0) return [];

  const sourceDir = dirname(skill.sourcePath);
  const targetSkillDir = join(packageRoot, "skills", skill.id);
  const targetSkillFile = join(targetSkillDir, SKILL_FILE);
  const skillLicense = await resolveLicense({
    graph,
    label: relative(graph.rootPath, skill.sourcePath),
    metadata: skill.metadata,
    ...(inheritedLicense === undefined ? {} : { parent: inheritedLicense }),
    scopePath: sourceDir,
    sourcePath: skill.sourcePath,
  });
  const sourceFiles: string[] = [];
  for (const file of await collectFiles(sourceDir)) {
    const relativeFile = relative(sourceDir, file);
    if (
      relativeFile === SKILL_FILE ||
      relativeFile === "CHANGELOG.md" ||
      relativeFile === "LICENSE.txt" ||
      relativeFile === ".skillset.tools.yaml" ||
      relativeFile.startsWith(`agents${sep}`)
    ) {
      continue;
    }
    sourceFiles.push(file);
  }
  const standardMarkdown = standardConsumer
    ? await renderAgentSkillStandardMarkdown(
        graph,
        plugin,
        skill,
        targetSkillDir,
        skillLicense?.manifestValue,
        "agent-plugins-1.0",
        { sourceFiles }
      )
    : undefined;
  const providerRenderings: ProviderSkillRendering[] = [];
  if (standardMarkdown !== undefined && "content" in standardMarkdown) {
    providerRenderings.push({
      markdown: {
        content: standardMarkdown.content,
        preprocessDependencies: standardMarkdown.preprocessDependencies,
        resources: standardMarkdown.resources,
        nestedFiles: standardMarkdown.nestedFiles,
        authoredMarkdownSources: standardMarkdown.authoredMarkdownSources,
        transforms: [],
      },
      provider: "agent-plugins-1.0",
    });
  }

  for (const target of targets) {
    if (target === "codex" && standardMarkdown !== undefined) {
      if (!("content" in standardMarkdown)) {
        throw new SkillsetFeatureDiagnosticError({
          code: "plugin-skill-provider-incompatible",
          featureId: "plugin-skills",
          message: `skillset: plugin ${plugin.id} skill ${skill.id} provider codex is incompatible at ${standardMarkdown.path}: ${standardMarkdown.message}`,
          path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
        });
      }
      providerRenderings.push({
        markdown: {
          content: standardMarkdown.content,
          preprocessDependencies: standardMarkdown.preprocessDependencies,
          resources: standardMarkdown.resources,
          nestedFiles: standardMarkdown.nestedFiles,
          authoredMarkdownSources: standardMarkdown.authoredMarkdownSources,
          transforms: [],
        },
        provider: target,
      });
      continue;
    }
    providerRenderings.push({
      markdown: await renderSkillMarkdown(graph, plugin, skill, target, { sourceFiles }),
      provider: target,
    });
  }

  if (providerRenderings.length === 0) return [];

  const mergedMarkdown = mergePluginSkillRenderings(
    graph,
    plugin,
    skill,
    providerRenderings
  );
  const rendered: RenderedFile[] = [];
  const renderedRelativeFiles = new Set<string>();
  pushSkillRenderedFile(
    rendered,
    textFile(
      targetSkillFile,
      mergedMarkdown.content,
      relative(graph.rootPath, skill.sourcePath)
    ),
    targetSkillDir,
    renderedRelativeFiles,
    `${skill.sourcePath}.SKILL.md`
  );

  const codexConsumer = targets.includes("codex");
  const generatedCodexAgentFile = codexConsumer
    ? await renderCodexSkillAgentFile(
        graph,
        plugin,
        skill,
        "codex",
        sourceDir,
        targetSkillDir
      )
    : undefined;
  const generatedToolsMetadataFile = codexConsumer
    ? renderSkillToolsMetadataFile(graph, skill, "codex", targetSkillDir)
    : undefined;
  if (generatedCodexAgentFile !== undefined) {
    pushSkillRenderedFile(
      rendered,
      generatedCodexAgentFile.file,
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.agents/openai.yaml`
    );
  }
  if (generatedToolsMetadataFile !== undefined) {
    pushSkillRenderedFile(
      rendered,
      generatedToolsMetadataFile,
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.tools`
    );
  }
  if (skillLicense !== undefined) {
    pushSkillRenderedFile(
      rendered,
      licenseFileFor(join(targetSkillDir, "LICENSE.txt"), skillLicense),
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.LICENSE.txt`
    );
  }

  for (const file of sourceFiles) {
    const relativeFile = relative(sourceDir, file);
    pushSkillRenderedFile(
      rendered,
      withSkillContent(await copyFileFromSource(file, join(targetSkillDir, relativeFile)), targetSkillDir, mergedMarkdown.nestedFiles, mergedMarkdown.authoredMarkdownSources),
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.${relativeFile}`
    );
  }
  rendered.push(
    ...(await renderSkillResources(
      mergedMarkdown.resources,
      skill,
      targetSkillDir,
      renderedRelativeFiles,
      mergedMarkdown.nestedFiles
    ))
  );

  const consumers = [
    ...(standardMarkdown !== undefined && "content" in standardMarkdown
      ? [{ phase: "baseline" as const, standardProfile: "agent-plugins-1.0" as const }]
      : []),
    ...targets.map((target) => ({ phase: "delta" as const, target })),
  ];
  const item = await lockItemForSkill({
    files: rendered,
    graph,
    kind: "plugin-skill",
    license: skillLicense,
    outputAnchorPath: targetSkillFile,
    outputRoot: "plugins",
    plugin,
    preprocessDependencies: skillPreprocessDependencies(
      mergedMarkdown,
      generatedCodexAgentFile
    ),
    resources: mergedMarkdown.resources,
    skill,
    sourceDir,
    transforms: mergedMarkdown.transforms,
  });
  const [first] = consumers;
  if (!first) throw new Error("skillset: a rendered plugin skill requires a consumer");
  lockRootsFor(lockRoots, "plugins", "workspace").items.push({
    ...item,
    consumers,
    owner: first.phase === "baseline"
      ? { standardProfile: first.standardProfile }
      : { target: first.target },
    role: first.phase === "baseline" ? "standard" : "bundle",
  });
  return rendered;
}

function mergePluginSkillRenderings(
  graph: BuildGraph,
  plugin: SourcePlugin,
  skill: SourceSkill,
  renderings: readonly ProviderSkillRendering[]
): RenderedSkillMarkdown {
  const frontmatter: Record<string, JsonValue> = {};
  let body: string | undefined;
  const preprocessDependencies = new Set<string>();
  const resources = new Map<string, SourceResource>();
  const transforms: AppliedTransform[] = [];
  const nestedFiles = renderings[0]?.markdown.nestedFiles ?? new Map<string, Uint8Array>();
  const authoredMarkdownSources: AuthoredMarkdownSources = renderings[0]?.markdown.authoredMarkdownSources ?? new Map();
  const standardRendering = renderings.find(
    (rendering) => rendering.provider === "agent-plugins-1.0"
  );
  const standardFrontmatter = standardRendering === undefined
    ? undefined
    : parseMarkdown(standardRendering.markdown.content, skill.sourcePath).frontmatter;

  let sharedInvocationPolicy: JsonValue | undefined;
  for (const rendering of renderings) {
    if (!isDeepStrictEqual(nestedFiles, rendering.markdown.nestedFiles ?? new Map())) {
      throwPluginSkillProviderIncompatible(graph, plugin, skill, rendering.provider, "nested Markdown");
    }
    if (!isDeepStrictEqual(authoredMarkdownSources, rendering.markdown.authoredMarkdownSources ?? new Map())) {
      throwPluginSkillProviderIncompatible(graph, plugin, skill, rendering.provider, "nested Markdown provenance");
    }
    const parsed = parseMarkdown(
      rendering.markdown.content,
      `${relative(graph.rootPath, skill.sourcePath)} -> ${rendering.provider}`
    );
    const provider = targetNames().find((target) => target === rendering.provider);
    if (provider !== undefined && listProviderSkillFrontmatterFields(provider).includes("disable-model-invocation")) {
      // Supported consumers default to automatic invocation when this field is
      // absent. Unioning another consumer's true value would change that policy.
      const value = parsed.frontmatter["disable-model-invocation"];
      const effective = value === undefined ? false : value;
      if (sharedInvocationPolicy !== undefined && !isDeepStrictEqual(sharedInvocationPolicy, effective)) {
        throwPluginSkillProviderIncompatible(graph, plugin, skill, provider, "disable-model-invocation");
      }
      sharedInvocationPolicy = effective;
    }
    // allowed-tools is a standard policy field, not a provider-only extension.
    // A native delta may not introduce policy absent from the shared baseline.
    // An explicitly authored baseline policy remains owned by that baseline;
    // conflicting provider values are rejected by the ordinary merge below.
    if (standardFrontmatter !== undefined &&
      standardFrontmatter["allowed-tools"] === undefined &&
      parsed.frontmatter["allowed-tools"] !== undefined) {
      throwPluginSkillProviderIncompatible(
        graph, plugin, skill, rendering.provider, "allowed-tools"
      );
    }
    const normalizedBody = `${parsed.body.trimEnd()}\n`;
    if (body !== undefined && body !== normalizedBody) {
      throwPluginSkillProviderIncompatible(
        graph,
        plugin,
        skill,
        rendering.provider,
        "body"
      );
    }
    body = normalizedBody;
    for (const key of Object.keys(parsed.frontmatter).sort(compareStrings)) {
      const value = parsed.frontmatter[key];
      const existing = Object.hasOwn(frontmatter, key) ? frontmatter[key] : undefined;
      if (value !== undefined) {
        const mergedValue = existing === undefined
          ? value
          : mergePluginSkillFrontmatterValue(
              graph,
              plugin,
              skill,
              rendering.provider,
              key,
              existing,
              value
            );
        Object.defineProperty(frontmatter, key, { value: mergedValue, enumerable: true, writable: true, configurable: true });
      }
    }
    for (const dependency of rendering.markdown.preprocessDependencies) {
      preprocessDependencies.add(dependency);
    }
    for (const resource of rendering.markdown.resources) {
      const existing = resources.get(resource.targetPath);
      if (existing !== undefined && !isDeepStrictEqual(existing, resource)) {
        throwPluginSkillProviderIncompatible(
          graph,
          plugin,
          skill,
          rendering.provider,
          `resources.${resource.targetPath}`
        );
      }
      resources.set(resource.targetPath, resource);
    }
    transforms.push(...rendering.markdown.transforms);
  }

  // A shared artifact cannot union an attributed native value into a consumer
  // whose own projection omitted it. Standard metadata remains the baseline;
  // this check concerns the selected provider consumers of the shared file.
  const providerRenderings = renderings.filter((rendering) => targetNames().some((target) => target === rendering.provider));
  for (const target of targetNames()) {
    if (!providerRenderings.some((rendering) => rendering.provider === target)) continue;
    const native = readRecord(skill.targets[target].options, "frontmatter") ?? {};
    for (const field of Object.keys(native)) {
      // Agent Skills metadata is an extensible annotation map, not native runtime policy.
      if (field === "metadata") {
        const portableMetadata = providerRenderings.every((rendering) => {
          const metadata = parseMarkdown(rendering.markdown.content, skill.sourcePath).frontmatter.metadata;
          return metadata === undefined || (isJsonRecord(metadata) && Object.values(metadata).every((value) => typeof value === "string"));
        });
        if (portableMetadata) continue;
        throwPluginSkillProviderIncompatible(graph, plugin, skill, target, field);
      }
      const owner = providerRenderings.find((rendering) => rendering.provider === target)!;
      const expected = parseMarkdown(owner.markdown.content, skill.sourcePath).frontmatter[field];
      for (const consumer of providerRenderings) {
        const actual = parseMarkdown(consumer.markdown.content, skill.sourcePath).frontmatter[field];
        const nativeInvocationDefault = field === "disable-model-invocation" &&
          listProviderSkillFrontmatterFields(target).includes(field) &&
          listProviderSkillFrontmatterFields(consumer.provider as TargetName).includes(field);
        if (!isDeepStrictEqual(nativeInvocationDefault && actual === undefined ? false : actual, nativeInvocationDefault && expected === undefined ? false : expected)) {
          throwPluginSkillProviderIncompatible(graph, plugin, skill, target, field);
        }
      }
    }
  }

  return {
    content: renderValidatedMarkdown(
      frontmatter,
      body ?? "\n",
      `${relative(graph.rootPath, skill.sourcePath)} -> shared plugin skill`
    ),
    preprocessDependencies: [...preprocessDependencies].sort(compareStrings),
    resources: [...resources.values()].sort((left, right) =>
      compareStrings(left.targetPath, right.targetPath)
    ),
    transforms,
    nestedFiles,
    authoredMarkdownSources,
  };
}

function mergePluginSkillFrontmatterValue(
  graph: BuildGraph,
  plugin: SourcePlugin,
  skill: SourceSkill,
  provider: ProviderSkillRendering["provider"],
  field: string,
  existing: JsonValue,
  incoming: JsonValue
): JsonValue {
  if (isDeepStrictEqual(existing, incoming)) return existing;
  if (isJsonObject(existing) && isJsonObject(incoming)) {
    const merged: Record<string, JsonValue | undefined> = { ...existing };
    for (const key of Object.keys(incoming).sort(compareStrings)) {
      const incomingValue = incoming[key];
      const existingValue = Object.hasOwn(merged, key) ? merged[key] : undefined;
      if (incomingValue === undefined) continue;
      const mergedValue = existingValue === undefined
        ? incomingValue
        : mergePluginSkillFrontmatterValue(
            graph,
            plugin,
            skill,
            provider,
            `${field}.${key}`,
            existingValue,
            incomingValue
          );
      Object.defineProperty(merged, key, { value: mergedValue, enumerable: true, writable: true, configurable: true });
    }
    return merged;
  }
  throwPluginSkillProviderIncompatible(
    graph,
    plugin,
    skill,
    provider,
    field
  );
}

function isJsonObject(value: JsonValue): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function throwPluginSkillProviderIncompatible(
  graph: BuildGraph,
  plugin: SourcePlugin,
  skill: SourceSkill,
  provider: ProviderSkillRendering["provider"],
  field: string
): never {
  throw new SkillsetFeatureDiagnosticError({
    code: "plugin-skill-provider-incompatible",
    featureId: "plugin-skills",
    message: `skillset: plugin ${plugin.id} skill ${skill.id} provider ${provider} conflicts at ${field}`,
    path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
  });
}

async function renderProjectAgents(
  graph: BuildGraph,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  for (const agent of graph.projectAgents) {
    const results: RenderedProjectAgentFile[] = [];
    if (agent.targets.claude.enabled) {
      results.push(await renderClaudeProjectAgent(graph, agent));
    }
    if (agent.targets.codex.enabled) {
      results.push(await renderCodexProjectAgent(graph, agent));
    }
    if (agent.targets.cursor.enabled) {
      results.push(await renderCursorProjectAgent(graph, agent));
    }
    if (results.length === 0) continue;
    const files = results.map((result) => result.file);
    rendered.push(...files);
    const lockRoot = lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace");
    for (const result of results) {
      lockRoot.items.push(
        lockItemForProjectAgent({ agent, files: [result.file], graph, outputRoot: WORKSPACE_LOCK_ROOT, result })
      );
    }
  }
  return rendered;
}

async function renderProjectAgentText(
  graph: BuildGraph,
  agent: SourceProjectAgent,
  target: TargetName
) {
  const targetPath = join(
    targetProjectRoot(graph, target),
    "agents",
    `${agent.outputName}.${targetDescriptor(target).projectAgentExtension}`
  );
  const dependencies = new Set<string>();
  const text = await preprocessProjectAgentText(agent, target, {
    preprocessDependencies: dependencies,
    ...recordReferencesFor(graph, agent.sourcePath),
    rootPath: graph.rootPath,
    sourceRoot: graph.sourceRoot,
    renderPathReference: ({ resolvedPath }) =>
      relative(dirname(resolve(graph.rootPath, targetPath)), resolvedPath).replaceAll("\\", "/"),
  });
  return {
    ...text,
    preprocessDependencies: formattedPreprocessDependencies(graph, dependencies),
    targetPath,
  };
}

async function renderCursorProjectAgent(
  graph: BuildGraph,
  agent: SourceProjectAgent
): Promise<RenderedProjectAgentFile> {
  const targetOptions = agent.targets.cursor.options;
  const { body, initialPrompt, preprocessDependencies, targetPath } = await renderProjectAgentText(graph, agent, "cursor");
  const skillReferences = resolveProjectAgentSkills(graph, agent, "cursor");
  const skills = skillReferences?.map((skill) => skill.rendered);
  const frontmatter = mergeRecords(
    mergeRecords(
      stripAgentTargetOptions(stripSourceFrontmatter(agent.frontmatter, agent.sourcePath)),
      stripAgentTargetOptions(targetOptions)
    ),
    {
      name: readString(targetOptions, "name") ?? agent.name,
      description: readString(targetOptions, "description") ?? readString(agent.frontmatter, "description") ?? agent.name,
      ...(skills === undefined ? {} : { skills: [...skills] }),
      ...(initialPrompt === undefined ? {} : { initialPrompt }),
    }
  );
  return {
    file: textFile(
      targetPath,
      renderValidatedMarkdown(frontmatter, body, `${relative(graph.rootPath, agent.sourcePath)} -> ${targetPath}`),
      relative(graph.rootPath, agent.sourcePath)
    ),
    preprocessDependencies,
    skillReferences: skillReferences ?? [],
    target: "cursor",
  };
}

async function renderClaudeProjectAgent(
  graph: BuildGraph,
  agent: SourceProjectAgent
): Promise<RenderedProjectAgentFile> {
  const targetOptions = agent.targets.claude.options;
  const { body, initialPrompt, preprocessDependencies, targetPath } = await renderProjectAgentText(graph, agent, "claude");
  const skillReferences = resolveProjectAgentSkills(graph, agent, "claude");
  const skills = skillReferences?.map((skill) => skill.rendered);
  const adaptiveHooks = renderAdaptiveFrontmatterHooks(
    graph,
    { agentId: agent.outputName, kind: "agent" },
    "claude",
    relative(graph.rootPath, agent.sourcePath)
  );
  if (adaptiveHooks !== undefined && targetOptions.hooks !== undefined) {
    throw new Error(
      `skillset: ${relative(graph.rootPath, agent.sourcePath)} cannot combine adaptive hook attachments with claude.hooks`
    );
  }
  const frontmatter = mergeRecords(
    mergeRecords(stripAgentTargetOptions(stripSourceFrontmatter(agent.frontmatter, agent.sourcePath)), {
      name: readString(targetOptions, "name") ?? agent.name,
      description: readString(targetOptions, "description") ?? readString(agent.frontmatter, "description") ?? agent.name,
      ...(skills === undefined ? {} : { skills: [...skills] }),
      ...(initialPrompt === undefined ? {} : { initialPrompt }),
      ...(adaptiveHooks === undefined ? {} : { hooks: adaptiveHooks }),
    }),
    stripAgentTargetOptions(targetOptions)
  );
  return {
    file: textFile(
      targetPath,
      renderValidatedMarkdown(frontmatter, body, `${relative(graph.rootPath, agent.sourcePath)} -> ${targetPath}`),
      relative(graph.rootPath, agent.sourcePath)
    ),
    preprocessDependencies,
    skillReferences: skillReferences ?? [],
    target: "claude",
  };
}

async function renderCodexProjectAgent(
  graph: BuildGraph,
  agent: SourceProjectAgent
): Promise<RenderedProjectAgentFile> {
  const targetOptions = agent.targets.codex.options;
  const { body, initialPrompt, preprocessDependencies, targetPath } = await renderProjectAgentText(graph, agent, "codex");
  const skillReferences = resolveProjectAgentSkills(graph, agent, "codex");
  const skills = skillReferences?.map((skill) => skill.rendered);
  const instructions = renderCodexProjectAgentInstructions(targetOptions, skills, body, initialPrompt);
  const value = mergeRecords(stripAgentTargetOptions(targetOptions), {
    name: readString(targetOptions, "name") ?? agent.name,
    description: readString(targetOptions, "description") ?? readString(agent.frontmatter, "description") ?? agent.name,
    developer_instructions: instructions,
  });
  return {
    file: textFile(
      targetPath,
      renderValidatedToml(value, `${relative(graph.rootPath, agent.sourcePath)} -> ${targetPath}`),
      relative(graph.rootPath, agent.sourcePath)
    ),
    preprocessDependencies,
    skillReferences: skillReferences ?? [],
    target: "codex",
  };
}

function renderCodexProjectAgentInstructions(
  targetOptions: JsonRecord,
  skills: readonly string[] | undefined,
  body: string,
  initialPrompt: string | undefined
): string {
  const sections: string[] = [];
  if (skills !== undefined && skills.length > 0) {
    sections.push(renderCodexSkillsPreface(targetOptions, skills));
  }
  sections.push(body.trimEnd());
  if (initialPrompt !== undefined) {
    sections.push(`<initial_prompt>\n${initialPrompt.trimEnd()}\n</initial_prompt>`);
  }
  return `${sections.filter((section) => section.trim().length > 0).join("\n\n")}\n`;
}

function renderCodexSkillsPreface(targetOptions: JsonRecord, skills: readonly string[]): string {
  const bullets = skills.map((skill) => `- ${skill}`).join("\n");
  const template = readString(targetOptions, "skillsPrefaceTemplate") ?? "Load the following skills first, if available:\n\n{{skills}}";
  return template.includes("{{skills}}") ? template.replaceAll("{{skills}}", bullets) : `${template.trimEnd()}\n\n${bullets}`;
}

function stripAgentTargetOptions(options: JsonRecord): JsonRecord {
  const stripped: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(options)) {
    if (
      value === undefined ||
      key === "defaults" ||
      key === "developer_instructions" ||
      key === "frontmatter" ||
      key === "initialPrompt" ||
      key === "plugins" ||
      key === "projectRoot" ||
      key === "skills" ||
      key === "skillsPrefaceTemplate" ||
      key === "userRoot"
    ) {
      continue;
    }
    stripped[key] = value;
  }
  return stripped;
}

async function renderProjectIslands(
  graph: BuildGraph,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  for (const island of graph.projectIslands.filter((item) => item.plugin === undefined)) {
    if (!graph.root.targets[island.target].enabled) continue;
    const targetRoot = targetProjectRoot(graph, island.target);
    // Project hook composition looks up the island by its lock path before
    // the rest of the rendered files enter the output planner.
    const targetPath = toLogicalDiagnosticPath(join(targetRoot, island.relativePath));
    const result = await renderIslandFile(graph, island, targetPath);
    rendered.push(result.file);
    lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace").items.push(
      lockItemForIsland({ graph, island, outputRoot: WORKSPACE_LOCK_ROOT, outputPath: targetPath, result })
    );
  }
  return rendered;
}

async function renderPluginIslands(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  basePath: string,
  outputRoot: string,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  for (const island of graph.projectIslands.filter((item) => item.plugin === plugin.id && item.target === target)) {
    if (!plugin.targets[target].enabled) continue;
    const targetPath = join(basePath, island.relativePath);
    const result = await renderIslandFile(graph, island, targetPath);
    rendered.push(result.file);
    lockRootsFor(lockRoots, outputRoot, pluginLockRootTarget(graph, plugin, target)).items.push(
      lockItemForIsland({ graph, island, outputRoot, outputPath: targetPath, result })
    );
  }
  return rendered;
}

async function renderIslandFile(
  graph: BuildGraph,
  island: SourceIslandFile,
  targetPath: string
): Promise<RenderedIslandFile> {
  if (isTextIslandFile(island.relativePath) && !isOpaquePluginIsland(graph, island)) {
    const preprocessDependencies = new Set<string>();
    const content = await renderTextIslandFile(graph, island, targetPath, preprocessDependencies);
    return {
      file: textFile(targetPath, content, relative(graph.rootPath, island.sourcePath)),
      preprocessDependencies: formattedPreprocessDependencies(graph, preprocessDependencies),
      validation: "structured",
    };
  }
  return {
    file: await copyFileFromSource(island.sourcePath, targetPath),
    preprocessDependencies: [],
    validation: "opaque-copy",
  };
}

async function renderTextIslandFile(
  graph: BuildGraph,
  island: SourceIslandFile,
  targetPath: string,
  preprocessDependencies: Set<string>
): Promise<string> {
  const source = await readFile(island.sourcePath, "utf8");
  if (isMarkdownSource(island.relativePath)) {
    const parsed = parseMarkdown(source, island.sourcePath);
    rejectIslandTargetEscape(parsed.frontmatter, island);
    const body = await preprocessText(parsed.body, {
      frontmatter: parsed.frontmatter,
      preprocessDependencies,
      ...recordReferencesFor(graph, island.sourcePath),
      rootPath: graph.rootPath,
      sourcePath: island.sourcePath,
      sourceRoot: graph.sourceRoot,
    });
    return renderValidatedMarkdown(
      stripSourceFrontmatter(parsed.frontmatter, island.sourcePath),
      body,
      `${relative(graph.rootPath, island.sourcePath)} -> ${targetPath}`
    );
  }

  return preprocessText(source, {
    frontmatter: {},
    preprocessDependencies,
    ...recordReferencesFor(graph, island.sourcePath),
    rootPath: graph.rootPath,
    sourcePath: island.sourcePath,
    sourceRoot: graph.sourceRoot,
  });
}

function rejectIslandTargetEscape(frontmatter: JsonRecord, island: SourceIslandFile): void {
  if (frontmatter.claude !== undefined || frontmatter.codex !== undefined || frontmatter.cursor !== undefined || frontmatter.targets !== undefined) {
    throw new Error(
      `skillset: ${island.sourcePath} is already target-native for ${island.target}; remove target override frontmatter`
    );
  }
}

function targetProjectRoot(graph: BuildGraph, target: TargetName): string {
  const configured = readString(graph.root.targets[target].options, "projectRoot");
  if (configured !== undefined) return configured;
  return targetDescriptor(target).projectRoot;
}

async function renderStandaloneSkill(
  graph: BuildGraph,
  skill: StandaloneSkill,
  target: TargetName,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  if (!shouldRenderStandaloneSkill(graph, skill, target)) return [];
  if (target === "codex" && shouldCoalesceStandaloneCodexSkill(graph, skill)) {
    return [];
  }

  const outputRoot = graph.root.outputs.skills[target];
  const sourceDir = dirname(skill.sourcePath);
  const targetSkillDir = join(outputRoot, skill.id);
  const targetSkillFile = join(targetSkillDir, SKILL_FILE);
  const generatedCodexAgentFile = await renderCodexSkillAgentFile(
    graph,
    undefined,
    skill,
    target,
    sourceDir,
    targetSkillDir
  );
  const generatedToolsMetadataFile = renderSkillToolsMetadataFile(
    graph,
    skill,
    target,
    targetSkillDir
  );
  const generatedCodexRelativeFiles = new Set(
    [generatedCodexAgentFile?.file, generatedToolsMetadataFile]
      .filter((file): file is RenderedFile => file !== undefined)
      .map((file) => relative(targetSkillDir, file.path))
  );
  const rendered: RenderedFile[] = [];
  const renderedRelativeFiles = new Set<string>();
  const sourceFiles: string[] = [];
  for (const file of await collectFiles(sourceDir)) {
    const relativeFile = relative(sourceDir, file);
    if (relativeFile === SKILL_FILE) continue;
    if (relativeFile === "CHANGELOG.md") continue;
    if (relativeFile === "LICENSE.txt") continue;
    if (generatedCodexRelativeFiles.has(relativeFile)) continue;
    sourceFiles.push(file);
  }
  const skillMarkdown = await renderSkillMarkdown(graph, undefined, skill, target, { sourceFiles });
  pushSkillRenderedFile(
    rendered,
    textFile(
      targetSkillFile,
      skillMarkdown.content,
      relative(graph.rootPath, skill.sourcePath)
    ),
    targetSkillDir,
    renderedRelativeFiles,
    `${skill.sourcePath}.SKILL.md`
  );
  if (generatedCodexAgentFile !== undefined) {
    pushSkillRenderedFile(
      rendered,
      generatedCodexAgentFile.file,
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.agents/openai.yaml`
    );
  }
  if (generatedToolsMetadataFile !== undefined) {
    pushSkillRenderedFile(
      rendered,
      generatedToolsMetadataFile,
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.tools`
    );
  }
  const rootLicense = await resolveRootLicense(graph);
  const skillLicense = await resolveLicense({
    graph,
    label: relative(graph.rootPath, skill.sourcePath),
    metadata: skill.metadata,
    ...(rootLicense === undefined ? {} : { parent: rootLicense }),
    scopePath: sourceDir,
    sourcePath: skill.sourcePath,
  });
  if (skillLicense !== undefined) {
    pushSkillRenderedFile(
      rendered,
      licenseFileFor(join(targetSkillDir, "LICENSE.txt"), skillLicense),
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.LICENSE.txt`
    );
  }

  for (const file of sourceFiles) {
    const relativeFile = relative(sourceDir, file);
    pushSkillRenderedFile(
      rendered,
      withSkillContent(await copyFileFromSource(file, join(targetSkillDir, relativeFile)), targetSkillDir, skillMarkdown.nestedFiles, skillMarkdown.authoredMarkdownSources),
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.${relativeFile}`
    );
  }
  rendered.push(
    ...(await renderSkillResources(
      skillMarkdown.resources,
      skill,
      targetSkillDir,
      renderedRelativeFiles,
      skillMarkdown.nestedFiles
    ))
  );

  lockRootsFor(lockRoots, outputRoot, pluginLockTarget(graph, target)).items.push(
    await lockItemForSkill({
      files: rendered,
      graph,
      kind: "standalone-skill",
      license: skillLicense,
      outputAnchorPath: targetSkillFile,
      outputRoot,
      preprocessDependencies: skillPreprocessDependencies(skillMarkdown, generatedCodexAgentFile),
      resources: skillMarkdown.resources,
      skill,
      sourceDir,
      transforms: skillMarkdown.transforms,
    })
  );

  return rendered;
}

async function renderProjectSkillCopy(
  graph: BuildGraph,
  copy: RenderedSkillCopy,
  target: TargetName,
  lockRoots: Map<string, LockRoot>,
  projectCopies: ProjectCopyPlan
): Promise<readonly RenderedFile[]> {
  const plugin = "plugin" in copy ? copy.plugin : undefined;
  const { skill } = copy;
  if (!projectCopies.isSelected(copy, target)) return [];
  // Resolve against this draft's definitions, not a same-name live sibling's
  // skill scope. Only hooks eligible for this target block the project copy.
  const eligibleDraftAttachments = copy.draftOrigin === undefined
    ? []
    : skill.hookAttachments.filter((attachment) =>
        attachment.providers === undefined || attachment.providers.includes(target)
      );
  const draftHookResolution = resolveAdaptiveHookAttachmentsForTarget(
    [...graph.adaptiveHooks.filter((hook) => hook.scope.kind !== "skill"), ...skill.adaptiveHooks],
    eligibleDraftAttachments,
    target
  );
  if (
    draftHookResolution.resolved.some(({ definition }) =>
      definition.providers === undefined || definition.providers.includes(target)
    ) ||
    draftHookResolution.issues.some((issue) =>
      eligibleDraftAttachments.some((attachment) => issue.paths.includes(attachment.sourcePath))
    )
  ) {
    throw new SkillsetFeatureDiagnosticError({
      code: "project-draft-hooks-unsupported",
      featureId: "draft-skills",
      message: `skillset: project draft ${skill.id} has adaptive hooks that cannot be rendered in its project copy`,
      path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
    });
  }

  const outputRoot = graph.root.outputs.skills[target];
  const sourceDir = dirname(skill.sourcePath);
  const targetSkillDir = join(outputRoot, copy.effectiveName);
  const rootLicense = await resolveRootLicense(graph);
  const pluginLicense = plugin === undefined
    ? undefined
    : await resolvePluginLicense(graph, plugin, rootLicense);
  const parentLicense = pluginLicense ?? rootLicense;
  const skillLicense = await resolveLicense({
    graph,
    label: relative(graph.rootPath, skill.sourcePath),
    metadata: skill.metadata,
    ...(parentLicense === undefined ? {} : { parent: parentLicense }),
    scopePath: sourceDir,
    sourcePath: skill.sourcePath,
  });
  const generatedCodexAgentFile = await renderCodexSkillAgentFile(
    graph, plugin, skill, target, sourceDir, targetSkillDir
  );
  const generatedToolsMetadataFile = renderSkillToolsMetadataFile(
    graph, skill, target, targetSkillDir
  );
  const generatedRelativeFiles = new Set(
    [generatedCodexAgentFile?.file, generatedToolsMetadataFile]
      .filter((file): file is RenderedFile => file !== undefined)
      .map((file) => relative(targetSkillDir, file.path))
  );
  const sourceFiles: string[] = [];
  for (const file of await collectFiles(sourceDir)) {
    const relativeFile = relative(sourceDir, file);
    if ([SKILL_FILE, "CHANGELOG.md", "LICENSE.txt"].includes(relativeFile)) continue;
    // Skill-local hook definitions are not hydrated into project-use copies.
    // Explicit resources are still copied by renderSkillResources below.
    if (relativeFile.startsWith(`hooks${sep}`)) continue;
    if (generatedRelativeFiles.has(relativeFile)) continue;
    sourceFiles.push(file);
  }
  const standard = target === "codex"
    ? await renderAgentSkillStandardMarkdown(
        graph,
        plugin,
        skill,
        targetSkillDir,
        skillLicense?.manifestValue,
        "agent-skills",
        {
          classification: projectCopies.codexClassification(copy),
          sourceFiles,
          draft: copy.draftOrigin !== undefined,
          effectiveName: copy.effectiveName,
          internal: copy.draftOrigin !== undefined
            ? true
            : graph.root.internalMarker,
        }
      )
    : undefined;
  if (standard !== undefined && "code" in standard) {
    // The collector reports this copy through compile.unsupportedDestination
    // and routes that result here, so the root's lock must exist to carry it.
    lockRootsFor(lockRoots, outputRoot, pluginLockTarget(graph, target));
    return [];
  }
  const skillMarkdown = standard === undefined
    ? await renderSkillMarkdown(graph, plugin, skill, target, {
        sourceFiles,
        effectiveName: copy.effectiveName,
        // A project copy's own eligible hooks are rejected above; hydrating
        // here would resolve the shared skill scope and pick up a same-id
        // live sibling's hooks.
        includeAdaptiveHooks: false,
        internal: copy.draftOrigin !== undefined
          ? true
          : graph.root.internalMarker,
        draft: copy.draftOrigin !== undefined,
      })
    : await renderCodexSkillMarkdownFromStandard(
        graph,
        plugin,
        skill,
        standard.content,
        standard.preprocessDependencies,
        copy.draftOrigin !== undefined ? true : graph.root.internalMarker,
        copy.draftOrigin === undefined ? undefined : copy.effectiveName
      );
  const resources = standard?.resources ?? skillMarkdown.resources;
  const rendered: RenderedFile[] = [];
  const renderedRelativeFiles = new Set<string>();
  pushSkillRenderedFile(rendered, textFile(
    join(targetSkillDir, SKILL_FILE),
    skillMarkdown.content,
    relative(graph.rootPath, skill.sourcePath)
  ), targetSkillDir, renderedRelativeFiles, `${skill.sourcePath}.SKILL.md`);
  for (const file of [generatedCodexAgentFile?.file, generatedToolsMetadataFile]) {
    if (file !== undefined) pushSkillRenderedFile(
      rendered, file, targetSkillDir, renderedRelativeFiles, `${skill.sourcePath}.${relative(targetSkillDir, file.path)}`
    );
  }
  if (skillLicense !== undefined) pushSkillRenderedFile(
    rendered,
    licenseFileFor(join(targetSkillDir, "LICENSE.txt"), skillLicense),
    targetSkillDir,
    renderedRelativeFiles,
    `${skill.sourcePath}.LICENSE.txt`
  );
  for (const file of sourceFiles) {
    const relativeFile = relative(sourceDir, file);
    pushSkillRenderedFile(
      rendered,
      withSkillContent(await copyFileFromSource(file, join(targetSkillDir, relativeFile)), targetSkillDir, standard?.nestedFiles ?? skillMarkdown.nestedFiles, standard?.authoredMarkdownSources ?? skillMarkdown.authoredMarkdownSources),
      targetSkillDir,
      renderedRelativeFiles,
      `${skill.sourcePath}.${relativeFile}`
    );
  }
  rendered.push(...(await renderSkillResources(
    resources,
    skill,
    targetSkillDir,
    renderedRelativeFiles,
      standard?.nestedFiles ?? skillMarkdown.nestedFiles
  )));
  const lock = await lockItemForSkill({
    files: rendered,
    graph,
    kind: plugin === undefined ? "standalone-skill" : "plugin-skill",
    license: skillLicense,
    outputAnchorPath: join(targetSkillDir, SKILL_FILE),
    outputRoot,
    ...(plugin === undefined ? {} : { plugin }),
    preprocessDependencies: skillPreprocessDependencies(skillMarkdown, generatedCodexAgentFile),
    resources,
    skill,
    sourceDir,
    transforms: skillMarkdown.transforms,
  });
  const targetLock = {
    ...lock,
    consumers: [{ phase: "delta" as const, target }],
    ...(copy.draftOrigin === undefined
      ? {}
      : {
          draftOrigin: copy.draftOrigin,
          sourceHash: hashDraftProjectionSource(
            lock.sourceHash,
            copy.draftOrigin,
            copy.effectiveName,
            copy.shippedSibling,
            "draftPolicy" in copy ? copy.draftPolicy : undefined
          ),
        }),
    ...("draftPolicy" in copy && copy.draftPolicy !== undefined
      ? { draftPolicy: copy.draftPolicy }
      : {}),
    effectiveName: copy.effectiveName,
    owner: { target },
    role: plugin === undefined ? "bundle" as const : "project-use" as const,
    selectionRule: copy.selectionRule,
    ...(copy.shippedSibling === undefined
      ? {}
      : { shippedSibling: copy.shippedSibling }),
    sourceUnit: copy.sourceUnit,
  };
  lockRootsFor(lockRoots, outputRoot, pluginLockTarget(graph, target)).items.push(
    targetLock
  );
  return rendered;
}

function hashDraftProjectionSource(
  sourceHash: string,
  draftOrigin: NonNullable<SourceSkill["draftOrigin"]>,
  effectiveName: string,
  shippedSibling: string | undefined,
  draftPolicy: "only" | "override" | undefined
): string {
  const hash = createHash("sha256");
  hash.update("skillset-draft-projection-v1\0");
  hash.update(sourceHash);
  hash.update("\0");
  hash.update(draftOrigin);
  hash.update("\0");
  hash.update(effectiveName);
  hash.update("\0");
  hash.update(shippedSibling ?? "");
  if (draftPolicy !== undefined) {
    hash.update("\0");
    hash.update(draftPolicy);
  }
  return `sha256:${hash.digest("hex")}`;
}

async function renderSkillResources(
  resources: readonly SourceResource[],
  skill: SourceSkill,
  targetSkillDir: string,
  renderedRelativeFiles: Set<string>,
  nestedFiles?: ReadonlyMap<string, Uint8Array>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];

  for (const resource of resources) {
    for (const file of await copyPath(resource.sourcePath, join(targetSkillDir, resource.targetPath))) {
      if (file.path.endsWith(".gitkeep")) continue;
      pushSkillRenderedFile(
        rendered,
        withSkillContent(file, targetSkillDir, nestedFiles),
        targetSkillDir,
        renderedRelativeFiles,
        `${skill.sourcePath}.resources.${resource.from}`
      );
    }
  }

  return rendered;
}

function pushSkillRenderedFile(
  rendered: RenderedFile[],
  file: RenderedFile,
  targetSkillDir: string,
  renderedRelativeFiles: Set<string>,
  label: string
): void {
  if (!isPathInside(targetSkillDir, file.path)) {
    throw new Error(`skillset: ${label} would write outside generated skill directory`);
  }
  const relativeFile = normalizeRenderedRelativePath(relative(targetSkillDir, file.path));
  if (renderedRelativeFiles.has(relativeFile)) {
    throw new Error(
      `skillset: ${label} would overwrite generated skill file ${relativeFile}`
    );
  }
  renderedRelativeFiles.add(relativeFile);
  rendered.push(file);
}

function normalizeRenderedRelativePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function formattedPreprocessDependencies(
  graph: BuildGraph,
  dependencies: ReadonlySet<string>
): readonly string[] {
  return [...dependencies]
    .map((dependency) => formatPreprocessDependency(graph.rootPath, dependency))
    .sort(compareStrings);
}

interface RenderedSkillMarkdown {
  readonly authoredMarkdownSources?: AuthoredMarkdownSources;
  readonly nestedFiles?: ReadonlyMap<string, Uint8Array>;
  readonly content: string;
  readonly preprocessDependencies: readonly string[];
  readonly resources: readonly SourceResource[];
  /** Dialect transforms applied to the body (codex projections only). */
  readonly transforms: readonly AppliedTransform[];
}

function skillPreprocessDependencies(
  markdown: RenderedSkillMarkdown,
  auxiliary: RenderedSkillAuxiliaryFile | undefined
): readonly string[] {
  return [...new Set([
    ...markdown.preprocessDependencies,
    ...(auxiliary?.preprocessDependencies ?? []),
  ])].sort(compareStrings);
}

async function renderSkillMarkdown(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  target: TargetName,
  options: {
    readonly sourceFiles?: readonly string[];
    readonly draft?: boolean;
    readonly effectiveName?: string;
    readonly includeAdaptiveHooks?: boolean;
    readonly internal?: boolean;
  } = {}
): Promise<RenderedSkillMarkdown> {
  const metadata = skill.metadata;
  const targetOptions = skill.targets[target].options;
  if (target === "cursor") {
    rejectCursorAllowedTools(skill, relative(graph.rootPath, skill.sourcePath));
  }
  const sourceDescription =
    readString(skill.frontmatter, "description") ??
    readString(metadata, "description") ??
    readString(skill.frontmatter, "summary") ??
    readString(metadata, "summary") ??
    readString(skill.frontmatter, "title") ??
    readString(metadata, "title") ??
    skill.id;
  const base = mergeRecords(stripSourceFrontmatter(skill.frontmatter, skill.sourcePath), {
    name: options.effectiveName ??
      readString(metadata, "name") ??
      readString(metadata, "id") ??
      readString(skill.frontmatter, "name") ??
      skill.id,
    description: options.draft === true
      ? draftSkillDescription(sourceDescription)
      : sourceDescription,
  });
  const references = metadata.references;
  const version = skillVersion(graph, plugin, skill);
  const withReferences = references === undefined ? base : mergeRecords(base, { references });
  const withClaudePolicy =
    target === "claude" ? mergeRecords(withReferences, renderClaudeSkillPolicy(skill, targetOptions)) : withReferences;
  const withProviderPolicy =
    target === "cursor"
      ? mergeRecords(withClaudePolicy, renderNativeSkillInvocationPolicy(skill, target))
      : withClaudePolicy;
  const adaptiveHooks = target === "claude" && options.includeAdaptiveHooks !== false
    ? renderAdaptiveFrontmatterHooks(graph, skillScope(plugin, skill), target, relative(graph.rootPath, skill.sourcePath))
    : undefined;
  const withAdaptiveHooks = adaptiveHooks === undefined
    ? withProviderPolicy
    : mergeRecords(withProviderPolicy, { hooks: adaptiveHooks });
  const targetFrontmatter = readRecord(targetOptions, "frontmatter") ?? {};
  if (adaptiveHooks !== undefined && targetFrontmatter.hooks !== undefined) {
    throw new Error(
      `skillset: ${relative(graph.rootPath, skill.sourcePath)} cannot combine adaptive hook attachments with ${target}.frontmatter.hooks`
    );
  }
  const withTargetFrontmatter = mergeRecords(
    withAdaptiveHooks,
    targetFrontmatter
  );
  const renderedFrontmatter = renderSkillMetadata(
    withTargetFrontmatter,
    version,
    graph.root.compile.skillset.metadata
  );
  const withDraftPresentation = options.draft === true
    ? withProjectDraftPresentation(
        renderedFrontmatter,
        options.effectiveName ?? skill.id,
        draftSkillDescription(sourceDescription),
        readString(targetFrontmatter, "description")
      )
    : renderedFrontmatter;
  const frontmatter = options.internal === undefined
    ? withDraftPresentation
    : withProjectUseInternalMarker(withDraftPresentation, options.internal);

  const { authoredMarkdownSources, body: preprocessedBody, nestedFiles, preprocessDependencies, resources } = await planSkillContent(
    graph, plugin, skill, options.sourceFiles, target
  );
  const linkedBody = rewriteResourceLinks(preprocessedBody, resources, skill.sourcePath);
  const translated =
    target === "codex"
      ? renderCodexSkillBodyDelta(
          graph,
          plugin,
          skill,
          linkedBody,
          preprocessedBody
        )
      : { text: linkedBody, transforms: [] };
  return {
    content: renderValidatedMarkdown(
      frontmatter,
      translated.text,
      `${relative(graph.rootPath, skill.sourcePath)} -> ${target}`
    ),
    preprocessDependencies: formattedPreprocessDependencies(graph, preprocessDependencies),
    authoredMarkdownSources,
    nestedFiles,
    resources,
    transforms: translated.transforms,
  };
}

async function renderCodexSkillMarkdownFromStandard(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  baselineContent: string,
  baselinePreprocessDependencies: readonly string[] = [],
  projectUseInternal?: boolean,
  draftEffectiveName?: string
): Promise<RenderedSkillMarkdown> {
  const baseline = parseMarkdown(
    baselineContent,
    `${relative(graph.rootPath, skill.sourcePath)} -> Agent Skills baseline`
  );
  const targetFrontmatter = readRecord(skill.targets.codex.options, "frontmatter") ?? {};
  const translated = renderCodexSkillBodyDelta(
    graph,
    plugin,
    skill,
    baseline.body
  );
  const mergedFrontmatter = mergeRecords(baseline.frontmatter, targetFrontmatter);
  const withDraftPresentation = draftEffectiveName === undefined
    ? mergedFrontmatter
    : withProjectDraftPresentation(
        mergedFrontmatter,
        draftEffectiveName,
        readString(baseline.frontmatter, "description") ?? draftSkillDescription(skill.id),
        readString(targetFrontmatter, "description")
      );
  const frontmatter = projectUseInternal === undefined
    ? withDraftPresentation
    : withProjectUseInternalMarker(withDraftPresentation, projectUseInternal);
  return {
    content: renderValidatedMarkdown(
      frontmatter,
      translated.text,
      `${relative(graph.rootPath, skill.sourcePath)} -> coalesced Codex skill`
    ),
    preprocessDependencies: [...baselinePreprocessDependencies],
    resources: skill.resources,
    transforms: translated.transforms,
  };
}

function withProjectDraftPresentation(
  frontmatter: JsonRecord,
  effectiveName: string,
  baselineDescription: string,
  overrideDescription: string | undefined
): JsonRecord {
  return {
    ...frontmatter,
    name: effectiveName,
    description: overrideDescription === undefined
      ? baselineDescription
      : draftSkillDescription(overrideDescription),
  };
}

function withProjectUseInternalMarker(frontmatter: JsonRecord, enabled: boolean): JsonRecord {
  // Project-use ownership wins after provider overrides in both directions.
  const metadata = { ...(readRecord(frontmatter, "metadata") ?? {}) };
  delete metadata.internal;
  const withoutMetadata = { ...frontmatter };
  delete withoutMetadata.metadata;
  if (!enabled && Object.keys(metadata).length === 0) return withoutMetadata;
  return {
    ...withoutMetadata,
    metadata: enabled ? { ...metadata, internal: true } : metadata,
  };
}

function renderCodexSkillBodyDelta(
  graph: BuildGraph,
  plugin: SourcePlugin | undefined,
  skill: SourceSkill,
  body: string,
  // Omitted when rendering from the Agent Skills baseline, which already
  // carries the prompt-argument notice.
  promptArgumentBody?: string
): TranslatedBody {
  const notices = [
    plugin === undefined ? undefined : renderCodexDependencyNotice(graph, plugin),
    promptArgumentBody === undefined
      ? undefined
      : renderPromptArgumentsNotice(promptArgumentBody),
  ].filter((notice): notice is string => notice !== undefined);
  const withNotices =
    notices.length === 0 ? body : `${notices.join("\n\n")}\n\n${body}`;
  // Claude-dialect source lowers through the transform engine for the Codex
  // projection only; incompatible shared-baseline bytes fail output planning.
  return skill.dialect === "claude"
    ? translateClaudeDialect(withNotices)
    : { text: withNotices, transforms: [] };
}

function renderSkillMetadata(
  frontmatter: JsonRecord,
  version: string,
  includeCompilerMetadata: boolean
): JsonRecord {
  if (!includeCompilerMetadata) return frontmatter;

  const rendered: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(frontmatter)) {
    if (key !== "metadata" && value !== undefined) {
      Object.defineProperty(rendered, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }

  const metadata: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(readRecord(frontmatter, "metadata") ?? {})) {
    if (
      !RETIRED_RENDERED_SKILL_METADATA_KEYS.some((retired) => retired === key) &&
      value !== undefined
    ) {
      Object.defineProperty(metadata, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  metadata.version = version;
  metadata[RENDERED_METADATA_SCHEMA_KEY] = RENDERED_METADATA_SCHEMA_VERSION;
  if (Object.keys(metadata).length > 0) rendered.metadata = metadata;
  return rendered;
}

function renderClaudeSkillPolicy(skill: SourceSkill, targetOptions: JsonRecord): JsonRecord {
  const label = skill.sourcePath;
  const allowedTools = readAllowedTools(skill.frontmatter, "claude", label);
  const nativeTools = readClaudeNativeToolRules(skill.frontmatter, targetOptions, label);
  const policy = renderNativeSkillInvocationPolicy(skill, "claude");

  const allow = [
    ...(allowedTools !== undefined && allowedTools !== false ? allowedTools : []),
    ...nativeTools.allow,
  ];
  if (allow.length > 0) {
    policy["allowed-tools"] = allow;
  }
  if (nativeTools.deny.length > 0) {
    policy["disallowed-tools"] = [...nativeTools.deny];
  }

  return policy;
}

function renderNativeSkillInvocationPolicy(
  skill: SourceSkill,
  target: "claude" | "cursor"
): Record<string, JsonValue> {
  const disabled = readEffectiveSkillInvocationDisabled(
    skill.frontmatter,
    skill.targets[target].options,
    target,
    skill.sourcePath
  );
  return disabled === undefined ? {} : { "disable-model-invocation": disabled };
}

function rejectCursorAllowedTools(skill: SourceSkill, label: string): void {
  const allowedTools = readAllowedTools(skill.frontmatter, "cursor", label);
  if (allowedTools !== undefined && allowedTools !== false) {
    throw new Error(
      `skillset: ${label} allowed_tools has no Cursor skill-local lowering; ` +
        "set allowed_tools.cursor: false or express Cursor tool policy through tools"
    );
  }
}

async function copyPluginCompanionFiles(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  basePath: string,
  manifest: JsonRecord,
  preprocessCommand: (command: string, source: string) => Promise<string>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  const candidates =
    target === "claude"
      ? [
          "commands",
          "subagents",
          ".lsp.json",
          "output-styles",
          "themes",
          "monitors",
        ]
      : target === "codex"
      ? []
      : ["rules", "commands", "subagents"];

  const hook = await renderNormalizedPluginHookFile(
    graph,
    plugin,
    target,
    basePath,
    preprocessCommand
  );
  if (hook !== undefined) rendered.push(hook);

  for (const candidate of candidates) {
    const sourcePath = join(plugin.path, candidate);
    if (!(await exists(sourcePath))) continue;

    const outputCandidate =
      candidate === "subagents"
        ? pluginComponentPath(target, "agents").replace(/^\.\//u, "").replace(/\/$/u, "")
        : candidate;
    const outputPath = join(basePath, outputCandidate);
    const copies = await copyPath(sourcePath, outputPath);
    rendered.push(...copies.map((file) => candidate === "subagents"
      ? { ...file, sourcePath: join(sourcePath, relative(outputPath, file.path)) }
      : file));
  }

  if (target === "codex") {
    const renderedPaths = new Set(rendered.map((file) => file.path));
    for (const assetPath of chatGptInterfaceAssetPaths(manifest)) {
      const relativeAssetPath = assetPath.slice(2);
      for (const file of await copyPath(
        join(plugin.path, relativeAssetPath),
        join(basePath, relativeAssetPath)
      )) {
        if (renderedPaths.has(file.path)) continue;
        rendered.push(file);
        renderedPaths.add(file.path);
      }
    }
  }

  return rendered.filter((file) => !file.path.endsWith(".gitkeep"));
}

function chatGptInterfaceAssetPaths(
  manifest: JsonRecord
): readonly string[] {
  const extensions = readRecord(manifest, "extensions");
  const openAi = extensions === undefined
    ? undefined
    : readRecord(extensions, "com.openai");
  const interfaceValue = openAi === undefined
    ? undefined
    : readRecord(openAi, "interface");
  if (interfaceValue === undefined) return [];
  return [
    ...["composerIcon", "logo", "logoDark"]
      .map((key) => readString(interfaceValue, key))
      .filter((value): value is string => value !== undefined),
    ...(readStringArray(interfaceValue, "screenshots") ?? []),
  ].toSorted(compareStrings);
}

async function renderPluginFeatureFiles(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  basePath: string,
  outputRoot: string,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  for (const feature of plugin.features) {
    if (!pluginFeatureSupportsTarget(feature, target)) continue;
    const targetPath = pluginFeatureTargetPath(feature, target);
    const portableMcp = feature.key === "mcp"
      ? requiredPortableMcp(feature)
      : undefined;
    const agentPluginsMcp = portableMcp === undefined || target !== "codex"
      ? undefined
      : renderAgentPluginsMcp(portableMcp);
    const featureFiles =
      feature.key === "mcp"
        ? agentPluginsMcp === undefined && target === "codex"
          ? []
          : [
            textFile(
              join(basePath, targetPath),
              renderValidatedJson(
                target === "codex"
                  ? agentPluginsMcp ?? {}
                  : renderProviderMcp(portableMcp!, target),
                `${plugin.id} ${target} MCP`
              ),
              relative(graph.rootPath, feature.sourcePath)
            ),
            ...(
              await Promise.all(
                (target === "codex"
                  ? portableMcp!.supportPaths
                  : providerMcpSupportPaths(portableMcp!, target)
                ).map((supportPath) =>
                  copyAgentPluginSupportPath(
                    graph,
                    plugin,
                    basePath,
                    supportPath
                  )
                )
              )
            ).flat(),
          ]
        : await copyPath(feature.sourcePath, join(basePath, targetPath));
    const files = featureFiles
      .filter((file) => !file.path.endsWith(".gitkeep"))
      .map((file) =>
        pluginFeatureValidation(feature) === "structured"
          ? {
              ...file,
              sourcePath:
                file.sourcePath ?? relative(graph.rootPath, feature.sourcePath),
            }
          : file
      );
    rendered.push(...files);
    if (files.length === 0) continue;
    lockRootsFor(lockRoots, outputRoot, pluginLockRootTarget(graph, plugin, target)).items.push(
      await lockItemForPluginFeature({
        feature,
        files,
        graph,
        outputRoot,
        plugin,
        target,
      })
    );
  }
  return rendered;
}

function requiredPortableMcp(feature: SourcePluginFeature) {
  if (feature.portableMcp !== undefined) return feature.portableMcp;
  throw new Error(
    `skillset: MCP feature ${feature.sourcePath} has no parsed portable model`
  );
}

function pluginFeatureSupportsTarget(feature: SourcePluginFeature, target: TargetName): boolean {
  if (feature.key === "app") return target === "codex";
  if (feature.key === "bin") return target === "claude";
  return true;
}

function pluginFeatureTargetPath(feature: SourcePluginFeature, target: TargetName): string {
  if (feature.key === "mcp") {
    switch (target) {
      case "claude":
        return feature.targetPath;
      case "codex":
        return "mcp.json";
      case "cursor":
        return pluginPackageComponentFile("cursor", "mcp");
    }
  }
  return feature.targetPath;
}

async function renderLockFiles(
  graph: BuildGraph,
  lockRoots: ReadonlyMap<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const rendered: RenderedFile[] = [];
  const existingMarketplaceState = await marketplaceStateFor(graph);

  for (const [outputRoot, lock] of [...lockRoots.entries()].sort(([left], [right]) => compareStrings(left, right))) {
    const items = lock.items.map(stripUndefinedLockItem)
      .sort((left, right) => compareStrings(String(left.outputPath), String(right.outputPath)));
    const value: JsonRecord = {
      buildMode: graph.configuredBuildMode,
      features: {
        promptArguments: graph.root.compile.features.promptArguments,
      },
      generatedBy: GENERATED_BY,
      items,
      ...(outputRoot === WORKSPACE_LOCK_ROOT
        ? marketplaceLockProvenance(graph, lockRoots, existingMarketplaceState)
        : {}),
      selectedTargets: [...graph.root.compile.targets],
      standardProfileEvidence: Object.fromEntries(
        graph.standardProjections.adopted.map((profileId) => {
          const receiptHash =
            graph.standardProjections.adoptionReceiptHashes[profileId];
          if (receiptHash === undefined) {
            throw new Error(
              `skillset: adopted standard profile ${profileId} has no adoption receipt evidence`
            );
          }
          return [profileId, receiptHash];
        })
      ),
      selectedStandards: [...graph.standardProjections.adopted],
      skillsetMetadata: graph.root.compile.skillset.metadata,
      outputRoot,
      schemaVersion: lockVersionForItems(items),
      sourceRoot: graph.sourceRoot,
      target: lock.target,
    };
    rendered.push({
      ...textFile(
        join(outputRoot, "skillset.lock"),
        renderValidatedJson(withLockProvenance(value), `${outputRoot}/skillset.lock`)
      ),
      isGeneratedLock: true,
    });
  }

  return rendered;
}

function pluginLockRootTarget(
  _graph: BuildGraph,
  _plugin: SourcePlugin,
  _target: TargetName
): TargetName | "workspace" {
  return "workspace";
}

function pluginLockTarget(graph: BuildGraph, target: TargetName): TargetName | "workspace" {
  return targetNames().some((candidate) =>
    candidate !== target && graph.root.outputs.plugins[candidate] === graph.root.outputs.plugins[target]
  )
    ? "workspace"
    : target;
}

async function renderChangelogs(
  graph: BuildGraph,
  lockRoots: Map<string, LockRoot>
): Promise<readonly RenderedFile[]> {
  const projections = await renderChangelogProjections(graph);
  if (projections.length === 0) return [];
  const rendered = projections.map((projection) => projection.file);
  const lockRoot = lockRootsFor(lockRoots, WORKSPACE_LOCK_ROOT, "workspace");
  for (const projection of projections) {
    lockRoot.items.push(lockItemForChangelog(projection));
  }
  return rendered;
}

function lockItemForChangelog(projection: ChangelogProjection): LockItem {
  return {
    feature: projection.entityKind,
    fileModes: renderedFileModes(WORKSPACE_LOCK_ROOT, [projection.file]),
    files: [projection.outputPath],
    kind: "changelog",
    name: projection.entityId,
    outputHash: hashRenderedFiles(WORKSPACE_LOCK_ROOT, [projection.file]),
    outputPath: projection.outputPath,
    role: "bundle",
    sourceHash: projection.sourceHash,
    sourcePath: projection.sourcePath,
    targetState: "generated",
    validation: "structured",
  };
}

function lockItemForProjectHook(graph: BuildGraph, hook: RenderedProjectHook): LockItem {
  const outputHash = hashOwnedSettingsEntries(hook.file.content, [hook.ownership]);
  if (outputHash === undefined) {
    throw new Error(`skillset: cannot hash owned SessionStart entry in ${hook.file.path}`);
  }
  return {
    consumers: [{ phase: "delta", target: hook.target }],
    fileModes: renderedFileModes(WORKSPACE_LOCK_ROOT, [hook.file]),
    feature: "runtime-hooks",
    files: [hook.file.path],
    kind: "settings-entry",
    name: `session-start:${hook.target}`,
    outputHash,
    outputPath: hook.file.path,
    owner: { target: hook.target },
    ownedEntries: [hook.ownership],
    ...(hook.renderInputsHash === undefined ? {} : { renderInputsHash: hook.renderInputsHash }),
    role: "bundle",
    sourceHash: hook.sourceHash,
    sourcePath: relative(graph.rootPath, graph.rootConfigPath),
    targetState: "generated",
    validation: "structured",
    version: rootVersion(graph),
  };
}

function hashText(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function lockItemForPlugin(args: {
  readonly files: readonly RenderedFile[];
  readonly graph: BuildGraph;
  readonly license: ResolvedLicense | undefined;
  readonly outputRoot: string;
  readonly plugin: SourcePlugin;
  readonly preprocessDependencies: readonly string[];
  readonly sourceFiles: readonly RenderedFile[];
  readonly target: TargetName;
}): LockItem {
  const includedSkills = args.plugin.skills
    .filter((skill) => skill.targets[args.target].enabled)
    .map((skill) => skillVersionLabel(args.graph, args.plugin, skill))
    .sort();
  const skippedSkills = args.plugin.skills
    .filter((skill) => !skill.targets[args.target].enabled)
    .map((skill) => skillVersionLabel(args.graph, args.plugin, skill))
    .sort();
  const dependencies = pluginDependencySummaries(args.graph, args.plugin);
  const dependencyHashSummaries = pluginDependencyHashSummaries(args.graph, args.plugin, args.target);
  const files = args.files
    .map((file) => normalizeManagedRelativePath(relative(args.outputRoot, file.path)))
    .sort();

  return {
    ...(dependencies.length === 0 ? {} : { dependencies }),
    ...(args.preprocessDependencies.length === 0 ? {} : { preprocessDependencies: args.preprocessDependencies }),
    fileModes: renderedFileModes(args.outputRoot, args.files),
    files,
    includedSkills,
    kind: "plugin",
    name: args.plugin.id,
    outputHash: hashRenderedFiles(args.outputRoot, args.files),
    outputPath: files.find((file) => file.endsWith("/plugin.json")) ?? files[0] ?? "",
    role: "bundle",
    skippedSkills,
    renderInputsHash: hashPluginRenderInputs(args.graph, args.plugin, args.license),
    sourceHash: hashPluginSource(
      args.graph,
      args.plugin,
      args.target,
      includedSkills,
      skippedSkills,
      dependencyHashSummaries,
      args.license,
      args.outputRoot,
      args.sourceFiles,
      args.preprocessDependencies
    ),
    ...(args.plugin.sourceOrigin === undefined ? {} : { sourceOrigin: args.plugin.sourceOrigin }),
    sourcePath: relative(args.graph.rootPath, args.plugin.path),
    targetState: skippedSkills.length === 0 ? "sync" : "intentionally-skipped",
    version: pluginVersion(args.graph, args.plugin),
  };
}

function licenseFileFor(path: string, license: ResolvedLicense): RenderedFile {
  return textFile(path, license.content, license.sourcePath);
}

function resolveRootLicense(graph: BuildGraph): Promise<ResolvedLicense | undefined> {
  return resolveLicense({
    graph,
    label: relative(graph.rootPath, graph.rootManifestPath),
    metadata: graph.root.metadata,
    scopePath: graph.sourceRootPath,
    sourcePath: graph.rootManifestPath,
  });
}

function resolvePluginLicense(
  graph: BuildGraph,
  plugin: SourcePlugin,
  rootLicense: ResolvedLicense | undefined
): Promise<ResolvedLicense | undefined> {
  return resolveLicense({
    graph,
    label: relative(graph.rootPath, plugin.configPath),
    metadata: plugin.metadata,
    ...(rootLicense === undefined ? {} : { parent: rootLicense }),
    scopePath: plugin.path,
    sourcePath: plugin.configPath,
  });
}

async function lockItemForPluginFeature(args: {
  readonly feature: SourcePluginFeature;
  readonly files: readonly RenderedFile[];
  readonly graph: BuildGraph;
  readonly outputRoot: string;
  readonly plugin: SourcePlugin;
  readonly target: TargetName;
}): Promise<LockItem> {
  const targetPath = pluginFeatureTargetPath(args.feature, args.target);
  const standardOwner =
    args.feature.key === "mcp" &&
    args.target === "codex" &&
    args.graph.standardProjections.adopted.includes("agent-plugins-1.0") &&
    classifyAgentPluginStandard(args.plugin).status === "supported";
  return {
    consumers: standardOwner
      ? [
          { phase: "baseline", standardProfile: "agent-plugins-1.0" },
          { phase: "delta", target: "codex" },
        ]
      : [{ phase: "delta", target: args.target }],
    feature: args.feature.key,
    fileModes: renderedFileModes(args.outputRoot, args.files),
    files: args.files
      .map((file) => normalizeManagedRelativePath(relative(args.outputRoot, file.path)))
      .sort(),
    kind: "plugin-feature",
    name: `${args.plugin.id}:${args.feature.key}`,
    origin: args.feature.origin,
    outputHash: hashRenderedFiles(args.outputRoot, args.files),
    outputPath: normalizeManagedRelativePath(
      relative(
        args.outputRoot,
        join(pluginBundleRoot(args.outputRoot, args.target, args.plugin), targetPath)
      )
    ),
    owner: standardOwner
      ? { standardProfile: "agent-plugins-1.0" }
      : { target: args.target },
    plugin: args.plugin.id,
    role: standardOwner ? "standard" : "bundle",
    sourceHash: await hashPluginFeatureSource(args.feature),
    sourcePath: relative(args.graph.rootPath, args.feature.sourcePath),
    ...(args.feature.sourcePointer === undefined ? {} : { sourcePointer: args.feature.sourcePointer }),
    targetState:
      (args.feature.key === "app" && args.target === "codex") ||
      (args.feature.key === "bin" && args.target === "claude")
        ? "target-native"
        : "sync",
    validation:
      pluginFeatureValidation(args.feature),
    version: pluginVersion(args.graph, args.plugin),
  };
}

function pluginFeatureValidation(
  feature: SourcePluginFeature
): "opaque-copy" | "structured" {
  return feature.key === "app" || feature.key === "mcp"
    ? "structured"
    : "opaque-copy";
}

function lockItemForIsland(args: {
  readonly graph: BuildGraph;
  readonly island: SourceIslandFile;
  readonly outputPath: string;
  readonly outputRoot: string;
  readonly result: RenderedIslandFile;
}): LockItem {
  return {
    fileModes: renderedFileModes(args.outputRoot, [args.result.file]),
    files: [
      normalizeManagedRelativePath(
        relative(args.outputRoot, args.result.file.path)
      ),
    ],
    kind: "island",
    name: `${args.island.target}:${args.island.plugin ?? "project"}:${args.island.relativePath}`,
    outputHash: hashRenderedFiles(args.outputRoot, [args.result.file]),
    outputPath: normalizeManagedRelativePath(
      relative(args.outputRoot, args.outputPath)
    ),
    preprocessDependencies: args.result.preprocessDependencies,
    role: "bundle",
    sourceHash: hashIslandSource(args.island, args.result.preprocessDependencies, args.graph.rootPath, isOpaquePluginIsland(args.graph, args.island)),
    sourcePath: relative(args.graph.rootPath, args.island.sourcePath),
    validation: args.result.validation,
    version: rootVersion(args.graph),
    ...(args.island.plugin === undefined ? {} : { plugin: args.island.plugin }),
  };
}

function lockItemForProjectAgent(args: {
  readonly agent: SourceProjectAgent;
  readonly files: readonly RenderedFile[];
  readonly graph: BuildGraph;
  readonly outputRoot: string;
  readonly result: RenderedProjectAgentFile;
}): LockItem {
  const files = args.files
    .map((file) => normalizeManagedRelativePath(relative(args.outputRoot, file.path)))
    .sort();

  return {
    fileModes: renderedFileModes(args.outputRoot, args.files),
    files,
    kind: "project-agent",
    name: args.agent.outputName,
    outputHash: hashRenderedFiles(args.outputRoot, args.files),
    outputPath: files[0] ?? "",
    preprocessDependencies: args.result.preprocessDependencies,
    role: "bundle",
    skillReferences: args.result.skillReferences.map((reference) => ({
      authored: reference.authored,
      ownership: reference.ownership,
      rendered: reference.rendered,
    })),
    sourceHash: hashProjectAgentSource(
      args.graph,
      args.agent,
      args.result.target,
      args.result.preprocessDependencies,
      args.graph.rootPath
    ),
    sourcePath: relative(args.graph.rootPath, args.agent.sourcePath),
    validation: "structured",
    version: rootVersion(args.graph),
  };
}

async function lockItemForSkill(args: {
  readonly files: readonly RenderedFile[];
  readonly graph: BuildGraph;
  readonly kind: LockItem["kind"];
  readonly license: ResolvedLicense | undefined;
  readonly outputAnchorPath: string;
  readonly outputRoot: string;
  readonly plugin?: SourcePlugin;
  readonly preprocessDependencies: readonly string[];
  readonly resources: readonly SourceResource[];
  readonly skill: SourceSkill;
  readonly sourceDir: string;
  readonly transforms: readonly AppliedTransform[];
}): Promise<LockItem> {
  const files = args.files
    .map((file) => normalizeManagedRelativePath(relative(args.outputRoot, file.path)))
    .sort();
  const outputPath = normalizeManagedRelativePath(relative(args.outputRoot, args.outputAnchorPath));
  if (!files.includes(outputPath)) {
    throw new Error(`Skill lock anchor ${args.outputAnchorPath} is absent from rendered files for ${args.skill.sourcePath}`);
  }

  return {
    fileModes: renderedFileModes(args.outputRoot, args.files),
    files,
    kind: args.kind,
    name: args.skill.id,
    outputHash: hashRenderedFiles(args.outputRoot, args.files),
    outputPath,
    ...(args.preprocessDependencies.length === 0 ? {} : { preprocessDependencies: args.preprocessDependencies }),
    role: "bundle",
    sourceHash: await hashSkillSource(
      args.skill,
      args.sourceDir,
      args.resources,
      args.skill.targets,
      renderAdaptiveFrontmatterHooks(
        args.graph,
        skillScope(args.plugin, args.skill),
        "claude",
        relative(args.graph.rootPath, args.skill.sourcePath)
      ),
      args.license,
      args.graph.root.compile.skillset.metadata,
      args.preprocessDependencies,
      args.graph.rootPath
    ),
    ...(args.skill.sourceOrigin === undefined ? {} : { sourceOrigin: args.skill.sourceOrigin }),
    sourcePath: relative(args.graph.rootPath, args.skill.sourcePath),
    ...(args.transforms.length === 0 ? {} : { transforms: args.transforms }),
    version: skillVersion(args.graph, args.plugin, args.skill),
    ...(args.plugin === undefined ? {} : { plugin: args.plugin.id }),
  };
}

function hashIslandSource(
  island: SourceIslandFile,
  preprocessDependencies: readonly string[],
  rootPath: string,
  opaque: boolean
): string {
  const hash = createHash("sha256");
  hash.update("skillset-island-source-v2\0");
  if (opaque) hash.update("preprocess-disabled\0");
  hash.update(island.target);
  hash.update("\0");
  hash.update(island.plugin ?? "");
  hash.update("\0");
  hash.update(island.relativePath);
  hash.update("\0");
  hash.update(normalizeGeneratedFileMode(statSync(island.sourcePath).mode).toString(8).padStart(4, "0"));
  hash.update("\0");
  hash.update(readFileSyncBytes(island.sourcePath));
  hash.update("\0");
  for (const dependency of preprocessDependencies) {
    hash.update("dependency\0");
    hash.update(dependency);
    hash.update("\0");
    hash.update(readPreprocessDependencySync(rootPath, dependency));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function hashProjectAgentSource(
  graph: BuildGraph,
  agent: SourceProjectAgent,
  target: TargetName,
  preprocessDependencies: readonly string[],
  rootPath: string
): string {
  const hash = createHash("sha256");
  hash.update("skillset-project-agent-source-v4\0");
  hash.update(agent.relativePath);
  hash.update("\0");
  hash.update(agent.name);
  hash.update("\0");
  hash.update(agent.outputName);
  hash.update("\0");
  hash.update(stringifyJson(agent.frontmatter));
  hash.update("\0");
  hash.update(agent.body);
  hash.update("\0");
  hash.update("resolved-target\0");
  hash.update(target);
  hash.update("\0");
  hash.update(stringifyJson({
    enabled: agent.targets[target].enabled,
    options: agent.targets[target].options,
  }));
  hash.update("\0");
  const adaptiveHooks = target === "claude"
    ? renderAdaptiveFrontmatterHooks(
      graph,
      { agentId: agent.outputName, kind: "agent" },
      target,
      relative(graph.rootPath, agent.sourcePath)
    )
    : undefined;
  hash.update("resolved-adaptive-hooks\0");
  hash.update(stringifyJson(adaptiveHooks ?? {}));
  hash.update("\0");
  for (const dependency of preprocessDependencies) {
    hash.update("dependency\0");
    hash.update(dependency);
    hash.update("\0");
    hash.update(readPreprocessDependencySync(rootPath, dependency));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function stripUndefinedLockItem(item: LockItem): JsonRecord {
  const value: Record<string, JsonValue | undefined> = {
    consumers:
      item.consumers === undefined
        ? undefined
        : item.consumers.map((consumer) => ({ ...consumer })),
    fileModes: item.fileModes,
    feature: item.feature,
    files: [...item.files],
    dependencies: item.dependencies === undefined ? undefined : [...item.dependencies],
    draftOrigin: item.draftOrigin,
    draftPolicy: item.draftPolicy,
    effectiveName: item.effectiveName,
    includedSkills: item.includedSkills === undefined ? undefined : [...item.includedSkills],
    kind: item.kind,
    minSchemaVersion: item.kind === "plugin-skill" && item.role === "bundle" && sharedProviderTargets(item.consumers)
      ? 6 : undefined,
    name: item.name,
    origin: item.origin,
    outputHash: item.outputHash,
    outputPath: item.outputPath,
    ownedEntries: item.ownedEntries === undefined
      ? undefined
      : item.ownedEntries.map((entry) => ({ ...entry })),
    owner: item.owner === undefined ? undefined : { ...item.owner },
    role: item.role,
    plugin: item.plugin,
    preprocessDependencies: item.preprocessDependencies === undefined ? undefined : [...item.preprocessDependencies],
    renderInputsHash: item.renderInputsHash,
    skippedSkills: item.skippedSkills === undefined ? undefined : [...item.skippedSkills],
    skillReferences: item.skillReferences === undefined
      ? undefined
      : item.skillReferences.map((reference) => ({ ...reference })),
    sourceHash: item.sourceHash,
    sourceOrigin: item.sourceOrigin === undefined ? undefined : sourceOriginRecord(item.sourceOrigin),
    sourcePath: toLogicalDiagnosticPath(item.sourcePath),
    sourcePointer: item.sourcePointer,
    sourceUnit: item.sourceUnit,
    selectionRule: item.selectionRule,
    shippedSibling: item.shippedSibling,
    targetState: item.targetState,
    transforms:
      item.transforms === undefined
        ? undefined
        : item.transforms.map(({ count, intent }) => ({ count, intent })),
    validation: item.validation,
    version: item.version,
  };
  return value;
}

function sourceOriginRecord(origin: SourceOrigin): JsonRecord {
  return {
    path: origin.path,
    ...(origin.ref === undefined ? {} : { ref: origin.ref }),
    ...(origin.repo === undefined ? {} : { repo: origin.repo }),
  };
}

function hashPluginSource(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName,
  includedSkills: readonly string[],
  skippedSkills: readonly string[],
  dependencies: readonly string[],
  license: ResolvedLicense | undefined,
  outputRoot: string,
  sourceFiles: readonly RenderedFile[],
  preprocessDependencies: readonly string[]
): string {
  const hash = createHash("sha256");
  hash.update(
    sourceFiles.length === 0
      ? "skillset-plugin-source-v4\0"
      : "skillset-plugin-source-v5\0"
  );
  hash.update(plugin.id);
  hash.update("\0");
  hash.update(target);
  hash.update("\0");
  hash.update(stringifyJson(plugin.metadata));
  hash.update("\0");
  const rootOwner = readRecord(graph.root.metadata, "owner");
  if (rootOwner !== undefined) {
    hash.update(stringifyJson(rootOwner));
    hash.update("\0");
  }
  hash.update(stringifyJson(plugin.targets[target].options));
  hash.update("\0plugin-surfaces\0");
  const manifestSurfacePaths = withOptionalSurfacePaths(graph, {}, plugin, [], target);
  hash.update(stringifyJson(JSON.parse(JSON.stringify({
    adaptiveHooks: plugin.adaptiveHooks.map((hook) => ({
      events: hook.events,
      frontmatter: hook.frontmatter,
      name: hook.name,
      providers: hook.providers,
      scope: hook.scope,
      scriptReferences: hook.scriptReferences.map((reference) => ({
        kind: reference.kind,
        mode: reference.mode,
        reference: reference.reference,
        runtimePath: reference.runtimePath,
      })),
    })),
    features: plugin.features.map((feature) => ({
      key: feature.key,
      origin: feature.origin,
      sourcePointer: feature.sourcePointer,
      targetPath: feature.targetPath,
    })),
    hookAttachments: plugin.hookAttachments.map((attachment) => ({
      event: attachment.event,
      hook: attachment.hook,
      match: attachment.match,
      providers: attachment.providers,
      scope: attachment.scope,
      status: attachment.status,
    })),
    ...(Object.keys(manifestSurfacePaths).length === 0 ? {} : { manifestSurfacePaths }),
    islands: graph.projectIslands
      .filter((island) => island.plugin === plugin.id && island.target === target)
      .map((island) => ({ relativePath: island.relativePath, target: island.target }))
      .sort((left, right) => compareStrings(left.relativePath, right.relativePath)),
  })) as JsonRecord));
  if (target === "codex") {
    hash.update("\0root-derived-interface\0");
    hash.update(stringifyJson({ developerName: renderCodexInterface(graph, plugin).developerName }));
  }
  hash.update("\0");
  hash.update(includedSkills.join("\n"));
  hash.update("\0");
  hash.update(skippedSkills.join("\n"));
  hash.update("\0resolved-license\0");
  hash.update(stringifyJson(
    license === undefined
      ? {}
      : {
          content: license.content,
          manifestValue: license.manifestValue,
        }
  ));
  if (dependencies.length > 0) {
    hash.update("\0dependencies\0");
    hash.update(dependencies.join("\n"));
  }
  for (const file of [...sourceFiles].sort(compareRenderedPaths)) {
    hash.update("\0companion\0");
    hash.update(normalizeManagedRelativePath(relative(outputRoot, file.path)));
    hash.update("\0");
    hash.update(file.mode.toString(8).padStart(4, "0"));
    hash.update("\0");
    hash.update(file.content);
  }
  for (const dependency of preprocessDependencies) {
    hash.update("preprocess-dependency\0");
    hash.update(dependency);
    hash.update("\0");
    hash.update(readPreprocessDependencySync(graph.rootPath, dependency));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function hashPluginRenderInputs(
  graph: BuildGraph,
  plugin: SourcePlugin,
  license: ResolvedLicense | undefined
): string {
  const hash = createHash("sha256");
  hash.update("skillset-plugin-render-inputs-v1\0");
  hash.update(stringifyJson(readRecord(graph.root.metadata, "owner") ?? {}));
  hash.update("\0");
  hash.update(pluginVersion(graph, plugin));
  hash.update("\0");
  hash.update(
    stringifyJson(
      license === undefined
        ? {}
        : {
            content: license.content,
            manifestValue: license.manifestValue,
          }
    )
  );
  return `sha256:${hash.digest("hex")}`;
}

async function hashPluginFeatureSource(feature: SourcePluginFeature): Promise<string> {
  const hash = createHash("sha256");
  hash.update("skillset-plugin-feature-source-v2\0");
  hash.update(feature.key);
  hash.update("\0");
  hash.update(feature.origin);
  hash.update("\0");
  hash.update(feature.sourcePointer ?? "");
  hash.update("\0");
  hash.update(feature.targetPath);
  hash.update("\0");
  const stats = await stat(feature.sourcePath);
  if (stats.isFile()) {
    hash.update("file\0");
    hash.update(normalizeGeneratedFileMode(stats.mode).toString(8));
    hash.update("\0");
    hash.update(await readFile(feature.sourcePath));
    hash.update("\0");
  } else {
    hash.update("dir\0");
    for (const file of await collectFiles(feature.sourcePath)) {
      hash.update(logicalDiagnosticPath(feature.sourcePath, file));
      hash.update("\0");
      hash.update(normalizeGeneratedFileMode((await stat(file)).mode).toString(8));
      hash.update("\0");
      hash.update(await readFile(file));
      hash.update("\0");
    }
  }
  return `sha256:${hash.digest("hex")}`;
}

async function hashSkillSource(
  skill: SourceSkill,
  sourceDir: string,
  resources: readonly SourceResource[],
  targets: SourceSkill["targets"],
  adaptiveHooks: JsonRecord | undefined,
  license: ResolvedLicense | undefined,
  skillsetMetadata: boolean,
  preprocessDependencies: readonly string[],
  rootPath: string
): Promise<string> {
  const hash = createHash("sha256");
  hash.update("skillset-skill-source-v6\0");

  for (const file of await collectFiles(sourceDir)) {
    const relativeFile = logicalDiagnosticPath(sourceDir, file);
    if (relativeFile === "CHANGELOG.md") continue;
    hash.update("skill\0");
    hash.update(relativeFile);
    hash.update("\0");
    hash.update(normalizeGeneratedFileMode((await stat(file)).mode).toString(8));
    hash.update("\0");
    hash.update(file === skill.sourcePath && skill.semanticSourceContent !== undefined ? skill.semanticSourceContent : await readFile(file));
    hash.update("\0");
  }

  for (const resource of [...resources].sort((left, right) =>
    compareStrings(left.targetPath, right.targetPath)
  )) {
    hash.update("resource\0");
    hash.update(resource.from);
    hash.update("\0");
    hash.update(resource.targetPath);
    hash.update("\0");
    await hashResourceSource(hash, resource);
  }

  hash.update("resolved-targets\0");
  hash.update(stringifyJson(Object.fromEntries(
    targetNames().map((target) => [target, {
      enabled: targets[target].enabled,
      options: targets[target].options,
    }])
  )));
  hash.update("\0");

  hash.update("resolved-adaptive-hooks\0");
  hash.update(stringifyJson(adaptiveHooks ?? {}));
  hash.update("\0");

  hash.update("skillset-metadata\0");
  hash.update(String(skillsetMetadata));
  hash.update("\0");

  hash.update("resolved-license\0");
  hash.update(stringifyJson(
    license === undefined
      ? {}
      : {
          content: license.content,
          manifestValue: license.manifestValue,
        }
  ));
  hash.update("\0");

  for (const dependency of preprocessDependencies) {
    hash.update("preprocess-dependency\0");
    hash.update(dependency);
    hash.update("\0");
    hash.update(readPreprocessDependencySync(rootPath, dependency));
    hash.update("\0");
  }

  return `sha256:${hash.digest("hex")}`;
}

async function hashResourceSource(
  hash: ReturnType<typeof createHash>,
  resource: SourceResource
): Promise<void> {
  const stats = await stat(resource.sourcePath);
  if (stats.isFile()) {
    hash.update("file\0");
    hash.update(normalizeGeneratedFileMode(stats.mode).toString(8));
    hash.update("\0");
    hash.update(await readFile(resource.sourcePath));
    hash.update("\0");
    return;
  }

  hash.update("dir\0");
  for (const file of await collectFiles(resource.sourcePath)) {
    hash.update(logicalDiagnosticPath(resource.sourcePath, file));
    hash.update("\0");
    hash.update(normalizeGeneratedFileMode((await stat(file)).mode).toString(8));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
}

async function hashMarketplaceSource(
  graph: BuildGraph,
  target: TargetName
): Promise<string> {
  const hash = createHash("sha256");
  hash.update(`skillset-${target === "codex" ? LEGACY_CHATGPT_BUNDLE_SEGMENT : target}-marketplace-source-v2\0`);
  const paths = [graph.rootConfigPath, ...graph.plugins.map((plugin) => plugin.configPath)]
    .map((path) => ({ path, key: logicalDiagnosticPath(graph.rootPath, path) }))
    .sort((left, right) => compareStrings(left.key, right.key));
  for (const { path, key } of paths) {
    hash.update(key);
    hash.update("\0");
    hash.update(path === graph.rootConfigPath && graph.nativeRootRuleSource !== undefined
      ? graph.nativeRootRuleSource.effectiveConfigContent
      : await readFile(path));
    hash.update("\0");
  }
  hash.update(JSON.stringify(marketplaceReleaseFacts(graph)));
  return `sha256:${hash.digest("hex")}`;
}

/**
 * The release facts a marketplace catalog renders: each scope's version and
 * whether it was removed. The scope's `updatedAt` is when a change event ran,
 * not what the catalog says, so hashing it would make the same source hash
 * differently on every adoption or refresh.
 */
function marketplaceReleaseFacts(
  graph: BuildGraph
): readonly (readonly [string, string, boolean])[] {
  return Object.entries(graph.releaseState.scopes)
    .map(([scope, state]) => [scope, state.version, state.removed === true] as const)
    .sort((left, right) => compareStrings(left[0], right[0]));
}

/** Directories at the top of the source root that hold records, not source. */
const RECORD_DIRECTORIES = new Set(["cache", "changes", "snapshots"]);

/**
 * Locks write every separator as `/`, so a name that holds a backslash would be
 * recorded as another path, and the file couldn't exist on Windows at all.
 */
async function assertPortableSourceNames(graph: BuildGraph): Promise<void> {
  if (sep === "\\") return;
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.toSorted((left, right) => compareStrings(left.name, right.name))) {
      // Installed dependencies are never rendered, and nobody can rename their files.
      if (entry.name === "node_modules") continue;
      const path = join(directory, entry.name);
      if (entry.name.includes("\\")) {
        throw new InputValidationError(
          `skillset: ${relative(graph.rootPath, path)} has a backslash in its name, which Windows reads as a directory separator; rename it`
        );
      }
      if (entry.isDirectory() && !(directory === graph.sourceRootPath && RECORD_DIRECTORIES.has(entry.name))) await visit(path);
    }
  };
  if (await directoryExists(graph.sourceRootPath, { missing: MISSING_PATH_ENOENT, probe: "stat" })) await visit(graph.sourceRootPath);
}

/** Source can also come from outside the source root, where only its output name is known here. */
function assertPortableOutputNames(rendered: readonly RenderedFile[]): void {
  if (sep === "\\") return;
  const file = rendered.find(({ path }) => path.includes("\\"));
  if (file === undefined) return;
  throw new InputValidationError(
    `skillset: ${file.path} would have a backslash in its name, which Windows reads as a directory separator; rename the source it comes from`
  );
}

/**
 * A later build reads whatever is at a lock location as a lock, even when
 * nothing renders to that root now, so source can't put a file or a directory
 * there. Case doesn't tell two paths apart on every file system.
 */
function assertNoLockLocationTaken(graph: BuildGraph, rendered: readonly RenderedFile[]): void {
  const locks = [
    ...DEFAULT_LOCK_PATHS,
    ...configuredOutputRoots(graph.root.outputs, graph.plugins).map(({ path }) => posix.join(toLogicalDiagnosticPath(path), "skillset.lock")),
  ].map((path) => path.toLowerCase());
  const file = rendered.find(({ path }) => {
    const folded = toLogicalDiagnosticPath(path).toLowerCase();
    return locks.some((lock) => folded === lock || folded.startsWith(`${lock}/`));
  });
  if (file === undefined) return;
  throw new InputValidationError(
    `skillset: ${file.sourcePath ?? "source"} would write ${file.path}, where Skillset keeps its own lock; rename or move the source file`
  );
}

function validateRenderedFile(file: RenderedFile): RenderedFile {
  // The authoring pass already validated this header and preserved its bytes.
  // Re-parsing after expansion can mistake a thematic break for a YAML opener.
  if (file.markdownBodyOffset !== undefined && file.path.endsWith(".md")) return file;
  if (file.sourcePath !== undefined) {
    validateGeneratedStructuredOutput({
      content: textDecoder.decode(file.content),
      targetPath: file.path,
      ...(file.sourcePath === undefined ? {} : { sourcePath: file.sourcePath }),
    });
  }
  return file;
}

function readFileSyncBytes(path: string): Uint8Array {
  return readFileSync(path);
}
