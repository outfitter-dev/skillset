import { MISSING_PATH_ENOENT_OR_ENOTDIR, pathExists } from "./fs-existence";
import { MCP_OUTPUT_ROOTS } from "./mcp-output";
import { expandWildcardRuleScopes } from "./rule-scope-expansion";
import { validateOpaqueIslandDirectories } from "./native-island-preprocess";
import { createMigrationSourceReader, type MigrationSourceReader, type MigrationMarkdownParts } from "./migration-source";
import { MIGRATION_STATE_PATH, readMigrationState } from "./migration-state";
import { resolveNativeRootRuleSource } from "./native-root-rules";
import { readdir, readFile, stat } from "./workspace-fs";
import { basename, dirname, join, posix, relative } from "node:path";

import { InputValidationError } from "./input-validation-error";
import { EmptySourceGraphError } from "./empty-source-graph";
import { normalizeGeneratedFileMode } from "./generated-file-mode";

import {
  diagnoseSourceMetadataCompatibility,
  validateAgentFrontmatter,
  validateAdaptiveHookUnitSource,
  validateRuleFrontmatter,
  validateSkillFrontmatter,
  type SkillsetSchemaDiagnostic,
} from "@skillset/schema";

import {
  readHookAttachments,
  resolveAdaptiveHookAttachmentIdentities,
  resolveAdaptiveHookAttachments,
  resolveAdaptiveHookAttachmentsForTarget,
} from "./adaptive-hook-attachments";
import { resolveEffectiveAdaptiveHookDefinition } from "./adaptive-hook-effective";
import {
  applyFeatureTargetDefaults,
  readCompileConfig,
  readCompileTargets,
  readDraftSelectors,
  readDistributionConfig,
  readMarketplaceCatalogConfig,
  readInternalMarker,
  readClaudeBundlePath,
  readOutputConfig,
  readRecord,
  readSkillsetMetadata,
  readSkillsetName,
  readWorkspacePluginsConfig,
  isTargetName,
  readString,
  readStringArray,
  resolveFeatureTargets,
  resolveTargets,
  targetDescriptor,
  targetNames,
  targetRecord,
  validateConfigDocument,
  validateRootSourceManifestDocument,
  validateWorkspaceConfigDocument,
} from "./config";
import { readPluginDependencies, validatePluginDependencyGraph } from "./dependencies";
import {
  classifyAdaptiveHookUnitPath,
  validateAdaptiveHookUnitPaths,
} from "./hook-capabilities";
import { SkillsetFeatureDiagnosticError } from "./operation-result";
import { resolveInternalUseSelection } from "./internal-use";
import {
  plannedPackageOutputPath,
  validatePackageOutputConfig,
} from "./package-output-path";
import {
  compareStrings,
  isPathInside,
  logicalDiagnosticPath,
  PathContainmentError,
  resolveInside,
  toLogicalDiagnosticPath,
  validateSlug,
} from "./path";
import { claudeMarketplacePath, cursorMarketplacePath, DEFAULT_PLUGIN_OUTPUT_ROOT, pluginBundleRoot } from "./plugin-output";
import { parsePortableMcpSource, type PortableMcpModel } from "./portable-mcp";
import { pluginComponentPath } from "./plugin-component-paths";
import { validateProjectAgentSkills } from "./project-agent-skills";
import { loadSkillEvalDeclaration } from "./skill-eval";
import { readReleaseState } from "./release-state";
import { readSkillResources } from "./resources";
import { selectorForProjectAgent } from "./source-unit-selector";
import { validateSupports } from "./supports";
import { CLAUDE_RULES_OUTPUT_ROOT, TARGET_LIST_TEXT } from "./targets";
import type {
  BuildGraph,
  JsonRecord,
  JsonValue,
  OutputSelection,
  SkillsetOptions,
  SourceAdaptiveHook,
  SourceAdaptiveHookScriptReference,
  SourceHookAttachment,
  SourceDialect,
  SourceOrigin,
  SourcePlugin,
  SourcePluginFeature,
  SourcePluginFeatureKey,
  SourceIslandFile,
  SourceProjectAgent,
  SourceRule,
  SourceSkill,
  StandaloneSkill,
  ResolvedTarget,
  TargetName,
} from "./types";
import { validateSchemaField, validateVersionField } from "./versioning";
import { workspaceChangesDir } from "./workspace-state";
import { isJsonRecord, parseYamlRecord } from "./yaml";
import { readSkillsetWorkspaceConfig } from "./xdg";
import {
  AGENT_SKILLS_OUTPUT_ROOT,
  resolveStandardProjectionPlan,
  standardProjectionKnownManagedOutputRoots,
  standardProjectionManagedOutputRoots,
  standardProjectionSourceInventory,
  standardProjectionTopology,
} from "./standard-projections";
import { SKILL_FILE } from "@skillset/provider-evidence";

const DEFAULT_SOURCE_DIR = ".skillset";
const ROOT_CONFIG_FILE = "config.yaml";
const ROOT_SOURCE_MANIFEST_FILE = "skillset.yaml";
const PLUGIN_CONFIG_FILES = ["skillset.yaml"] as const;
const PLUGINS_DIR = "plugins";
const RESERVED_PLUGIN_OUTPUT_NAMES = new Set([
  ".claude-plugin",
  ".codex-plugin",
  ".cursor-plugin",
  "README.md",
  "skillset.lock",
]);
const SOURCE_ROOT_DIR = "";
const ROOT_RULES_FILE = "RULES.md";
const RULES_DIR = "rules";
const SKILLS_DIR = "skills";
const SHARED_DIR = "shared";
const PROJECT_AGENTS_DIR = "subagents";
const PROVIDER_SOURCE_DIRS: Readonly<Record<TargetName, string>> = {
  claude: "_claude",
  codex: "_codex",
  cursor: "_cursor",
};
const PLUGIN_FEATURE_KEYS: readonly SourcePluginFeatureKey[] = [
  "app",
  "bin",
  "mcp",
];

interface WorkspaceLayout {
  readonly configPath: string;
  readonly configRelativePath: string;
  readonly mode: "workspace";
  readonly sourceDir: string;
  readonly sourcePath: string;
  readonly sourceRoot: string;
  readonly sourceRootDir: string;
  readonly sourceRootPath: string;
  readonly splitRootManifestPath?: string;
  readonly splitRootManifestRelativePath?: string;
}

export async function loadBuildGraph(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<BuildGraph> {
  return loadWorkspaceGraph(rootPath, options);
}

type ScaffoldDiscovery = Pick<BuildGraph, "plugins" | "projectAgents" | "sourceRootPath" | "standaloneSkills">;

interface ScaffoldDiscoveryOptions {
  readonly selectedHookOwner: string | undefined;
}

/** Discover scaffold destinations without requiring content in unrelated project agents. */
export async function loadScaffoldDiscovery(
  rootPath: string,
  options: SkillsetOptions,
  selectedHookOwner?: string
): Promise<ScaffoldDiscovery> {
  const { plugins, projectAgents, sourceRootPath, standaloneSkills } =
    await loadWorkspaceGraph(rootPath, options, { selectedHookOwner });
  return { plugins, projectAgents, sourceRootPath, standaloneSkills };
}

// Without opt-in only a previously managed catalog can still own a directory.
// A file at an unused prefix rules out a prior lock and is valid authored content.
const lockedCatalogRoots = async (rootPath: string) => {
  const locked = await Promise.all(MCP_OUTPUT_ROOTS.map(({ path }) =>
    pathExists(join(resolveInside(rootPath, path), "skillset.lock"), {
      missing: MISSING_PATH_ENOENT_OR_ENOTDIR,
      probe: "stat",
    })
  ));
  return MCP_OUTPUT_ROOTS.filter((_, index) => locked[index]);
};

async function loadWorkspaceGraph(
  rootPath: string,
  options: SkillsetOptions,
  scaffold?: ScaffoldDiscoveryOptions
): Promise<BuildGraph> {
  const workspace = await resolveWorkspaceLayout(rootPath, options);
  const { sourceDir, sourcePath, sourceRoot, sourceRootDir, sourceRootPath } = workspace;
  const configLabel = workspace.configRelativePath;
  const sourceManifestLabel = workspace.splitRootManifestRelativePath ?? configLabel;
  const configContent = await readFile(workspace.configPath, "utf8");
  const rootConfig = parseYamlRecord(configContent, configLabel);
  const sourceManifest = workspace.splitRootManifestPath === undefined
    ? rootConfig
    : parseYamlRecord(await readFile(workspace.splitRootManifestPath, "utf8"), sourceManifestLabel);
  if (workspace.splitRootManifestPath === undefined) {
    validateConfigDocument(rootConfig, configLabel, { allowCompile: true });
  } else {
    validateWorkspaceConfigDocument(rootConfig, configLabel);
    validateRootSourceManifestDocument(sourceManifest, sourceManifestLabel);
  }
  const metadataLabel = sourceManifestLabel;
  const metadata = readSkillsetMetadata(sourceManifest, metadataLabel);
  validateSchemaField(metadata, `${metadataLabel}.skillset.schema`);
  validateVersionField(metadata, `${metadataLabel}.skillset.version`);
  // Validate root identity.
  readSkillsetName(metadata, basename(rootPath), metadataLabel);
  const outputMetadata = workspace.splitRootManifestPath === undefined ? metadata : {};
  const outputs = readOutputConfig(
    rootConfig,
    outputMetadata,
    options.distDir === undefined ? {} : { distDir: options.distDir }
  );
  const distributions = readDistributionConfig(rootConfig, configLabel);
  const marketplaces = readMarketplaceCatalogConfig(rootConfig, configLabel);
  const declaredWorkspace = readSkillsetWorkspaceConfig(rootConfig, configLabel);
  const nativeRootRuleSource = await resolveNativeRootRuleSource(
    rootPath, workspace.configPath, configContent, declaredWorkspace.nativeAgents === true
  );
  const workspaceConfig = nativeRootRuleSource === undefined
    ? declaredWorkspace
    : { ...declaredWorkspace, nativeAgents: true as const };
  const drafts = readDraftSelectors(sourceManifest, metadataLabel);
  const internalMarker = readInternalMarker(rootConfig, configLabel);
  const pluginsConfig = readWorkspacePluginsConfig(rootConfig, configLabel);
  validatePackageOutputConfig(pluginsConfig.output);
  const rootTargets = resolveTargets(readCompileTargets(rootConfig, configLabel), rootConfig, configLabel, {
    allowDefaults: true,
    objectInheritsEnabled: true,
  });
  const compileConfig = readCompileConfig(rootConfig, configLabel);
  const filteredTargets = applyTargetFilter(rootTargets, options.targetFilter, configLabel);
  const compile = {
    ...compileConfig,
    build: options.buildMode ?? compileConfig.build,
    targets: options.targetFilter ?? compileConfig.targets,
  };
  const root = {
    compile,
    drafts,
    distributions,
    internalMarker,
    marketplaces,
    metadata,
    outputs,
    plugins: pluginsConfig,
    targets: filteredTargets,
    workspace: workspaceConfig,
  };

  const warnings: string[] = [];
  if (nativeRootRuleSource !== undefined && nativeRootRuleSource.configContent !== nativeRootRuleSource.effectiveConfigContent) {
    warnings.push("AGENTS.md is authored root guidance; build will record native mode in skillset.yaml without writing AGENTS.md");
  }
  const externalInputPaths = new Set<string>();
  const migrationSnapshot = await readMigrationState(rootPath);
  const migration = createMigrationSourceReader(migrationSnapshot.state);
  if (migrationSnapshot.content !== undefined) externalInputPaths.add(resolveInside(rootPath, MIGRATION_STATE_PATH));
  appendSourceMetadataCompatibilityWarnings(
    warnings,
    metadata,
    metadataLabel
  );
  await rejectLegacySourceLayout(rootPath, sourceDir, sourceRootDir);
  await validateSupports(sourceManifest.supports, { externalInputPaths, label: metadataLabel, rootPath, warnings });
  const releaseState = await readReleaseState(rootPath, { ...options, sourceDir });
  const rootAdaptiveHooks = await loadAdaptiveHooks(rootPath, sourceRootPath, { kind: "root" }, filteredTargets);
  const catalogRoots = compile.mcp === undefined ? await lockedCatalogRoots(rootPath) : MCP_OUTPUT_ROOTS;
  const reservedRoots = [...configuredOutputRoots(outputs), ...catalogRoots];
  let plugins = await loadPlugins(
    rootPath,
    sourceDir,
    sourceRootDir,
    filteredTargets,
    warnings,
    reservedRoots,
    externalInputPaths,
    migration
  );
  try {
    validatePluginDependencyGraph(plugins);
  } catch (error) {
    throw featureDiagnosticError(error, {
      code: "plugin-dependencies-invalid",
      featureId: "dependencies",
      path: join(sourceRoot, PLUGINS_DIR),
    });
  }
  let discoveredStandaloneSkills = await loadStandaloneSkills(
    rootPath,
    sourceDir,
    sourceRootDir,
    filteredTargets,
    warnings,
    externalInputPaths,
    migration
  );
  ({ plugins, standaloneSkills: discoveredStandaloneSkills } = applyRootConfiguredDrafts(
    drafts,
    plugins,
    discoveredStandaloneSkills,
    metadataLabel
  ));
  const standaloneSkills = discoveredStandaloneSkills.filter((skill) => skill.status !== "draft");
  const { rules: authoredRules, rulesDir } = await loadRules(
    rootPath,
    sourceDir,
    sourceRootDir,
    filteredTargets,
    warnings,
    externalInputPaths,
    migration,
    nativeRootRuleSource?.sourceContent
  );
  const rules = await expandWildcardRuleScopes(rootPath, authoredRules, [
    sourcePath,
    sourceRootPath,
    join(rootPath, sourceDir, rulesDir),
    ...configuredOutputRoots(outputs, plugins).map(output => join(rootPath, output.path)),
    ...catalogRoots.map(output => join(rootPath, output.path)),
    ...targetNames().map(target => join(rootPath, readString(filteredTargets[target].options, "projectRoot") ?? targetDescriptor(target).projectRoot)),
  ]);
  const projectAgents = await loadProjectAgents(
    rootPath,
    sourceDir,
    sourceRootDir,
    filteredTargets,
    warnings,
    externalInputPaths,
    migration,
    scaffold
  );
  const projectIslands = await loadProjectIslands(rootPath, sourceDir, sourceRootDir, plugins);
  const adaptiveHooks = [
    ...rootAdaptiveHooks,
    ...plugins.flatMap((plugin) => plugin.adaptiveHooks),
    ...plugins.flatMap((plugin) => plugin.skills.flatMap((skill) => skill.adaptiveHooks)),
    ...standaloneSkills.flatMap((skill) => skill.adaptiveHooks),
    ...projectAgents.flatMap((agent) => agent.adaptiveHooks),
  ];
  const hookAttachments = [
    ...plugins.flatMap((plugin) => plugin.hookAttachments),
    ...plugins.flatMap((plugin) => plugin.skills.flatMap((skill) => skill.hookAttachments)),
    ...standaloneSkills.flatMap((skill) => skill.hookAttachments),
    ...projectAgents.flatMap((agent) => agent.hookAttachments),
  ];
  validateAdaptiveHookAttachments(adaptiveHooks, hookAttachments, {
    plugins,
    projectAgents,
    rootTargets: filteredTargets,
    standaloneSkills,
  });

  if (plugins.length === 0 && discoveredStandaloneSkills.length === 0 && rules.length === 0 && projectAgents.length === 0 && projectIslands.length === 0 && Object.keys(marketplaces).length === 0) {
    throw new EmptySourceGraphError(sourceRoot);
  }

  const pluginPlan = {
    internalUse: resolveInternalUseSelection(pluginsConfig.internalUse, plugins),
    packagePaths: targetRecord((target) =>
      Object.fromEntries(
        plugins.map((plugin) => [
          plugin.id,
          plannedPackageOutputPath(pluginsConfig.output, target, plugin.id),
        ])
      )
    ),
  };

  const standardProjections = resolveStandardProjectionPlan(
    standardProjectionSourceInventory({ plugins, rules, standaloneSkills })
  );
  validatePluginBundleDestinations(outputs, plugins, reservedRoots);
  const outputRootOwners = await outputRootsFor(
    rootPath,
    outputs,
    plugins,
    discoveredStandaloneSkills,
    rules,
    standardProjections,
    catalogRoots,
    [
      ...pluginPlan.internalUse.skills.map((item) => ({ ...item, status: "live" as const })),
      ...pluginPlan.internalUse.drafts.map((item) => ({ ...item, status: "draft" as const })),
    ]
  );
  const protectedRoots = [
    { label: "change state", path: resolveInside(rootPath, workspaceChangesDir(sourceDir)) },
    { label: "source root", path: sourceRootPath },
  ];
  validateOutputRoots(rootPath, protectedRoots, outputRootOwners);
  validateStandardProjectionTopology(rootPath, protectedRoots, standardProjections, plugins);
  const outputRoots = dedupeOutputRoots(outputRootOwners);
  validateProjectRoots(rootPath, protectedRoots, outputRoots, filteredTargets, projectAgents, projectIslands);
  validateSharedPackageOutputRoots(outputs, plugins);

  const graph: BuildGraph = {
    adaptiveHooks,
    configuredBuildMode: compileConfig.build,
    externalInputPaths: [...externalInputPaths].sort(compareStrings),
    discoveredSkills: [
      ...discoveredStandaloneSkills,
      ...plugins.flatMap((plugin) => plugin.discoveredSkills ?? plugin.skills),
    ],
    hookAttachments,
    rulesDir,
    outputRoots: outputRoots.map((outputRoot) => outputRoot.path),
    pluginPlan,
    plugins,
    projectAgents,
    projectIslands,
    releaseState,
    rules,
    root,
    ...(nativeRootRuleSource === undefined ? {} : { nativeRootRuleSource }),
    rootConfigPath: workspace.configPath,
    rootManifestPath: workspace.splitRootManifestPath ?? workspace.configPath,
    rootPath,
    sourceDir,
    sourcePath,
    sourceRoot,
    sourceRootPath,
    standardProjections,
    standaloneSkills,
    warnings,
  };
  migration.finish();
  validateProjectAgentSkills(graph);
  return graph;
}

export async function detectWorkspaceSourceDir(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<string> {
  return (await resolveWorkspaceLayout(rootPath, options)).sourceDir;
}

async function resolveWorkspaceLayout(
  rootPath: string,
  options: SkillsetOptions
): Promise<WorkspaceLayout> {
  if (options.sourceDir !== undefined) {
    if (options.sourceDir !== DEFAULT_SOURCE_DIR) {
      throw new Error(
        `skillset: sourceDir override ${options.sourceDir} uses a retired source layout; Skillset source lives under ${DEFAULT_SOURCE_DIR}/ with root skillset.yaml`
      );
    }
  }

  await rejectRetiredWorkspaceMarkers(rootPath);
  return workspaceLayout(rootPath);
}

function workspaceLayout(rootPath: string, sourceDir = DEFAULT_SOURCE_DIR): WorkspaceLayout {
  return {
    configPath: resolveInside(rootPath, ROOT_SOURCE_MANIFEST_FILE),
    configRelativePath: ROOT_SOURCE_MANIFEST_FILE,
    mode: "workspace",
    sourceDir,
    sourcePath: resolveInside(rootPath, sourceDir),
    sourceRoot: sourceDir,
    sourceRootDir: SOURCE_ROOT_DIR,
    sourceRootPath: resolveInside(rootPath, sourceDir),
  };
}

async function rejectRetiredWorkspaceMarkers(rootPath: string): Promise<void> {
  const retiredMarkers: readonly (readonly [string, string])[] = [
    [join(DEFAULT_SOURCE_DIR, ROOT_SOURCE_MANIFEST_FILE), "move workspace configuration to root skillset.yaml"],
    [join(DEFAULT_SOURCE_DIR, ROOT_CONFIG_FILE), "move workspace configuration to root skillset.yaml"],
    [join(DEFAULT_SOURCE_DIR, "src"), `move authored source from ${DEFAULT_SOURCE_DIR}/src/ to ${DEFAULT_SOURCE_DIR}/`],
    ["skillset", `move dedicated source from skillset/ to ${DEFAULT_SOURCE_DIR}/`],
  ];

  for (const [path, guidance] of retiredMarkers) {
    if (await exists(resolveInside(rootPath, path))) {
      throw new Error(`skillset: ${path} uses a retired source layout; ${guidance}`);
    }
  }
}

function applyTargetFilter(
  targets: BuildGraph["root"]["targets"],
  filter: readonly TargetName[] | undefined,
  label: string
): BuildGraph["root"]["targets"] {
  if (filter === undefined) return targets;
  const enabledTargets = new Set(filter);
  for (const target of enabledTargets) {
    if (!targets[target].enabled) {
      throw new Error(`skillset: test target ${target} is not enabled by ${label} target configuration`);
    }
  }
  return targetRecord((target) =>
    enabledTargets.has(target) ? targets[target] : { enabled: false, options: {} }
  );
}

function featureDiagnosticError(
  error: unknown,
  args: {
    readonly code: string;
    readonly featureId: string;
    readonly path?: string;
  }
): SkillsetFeatureDiagnosticError {
  if (error instanceof SkillsetFeatureDiagnosticError) return error;
  return new SkillsetFeatureDiagnosticError({
    cause: error,
    code: args.code,
    featureId: args.featureId,
    message: error instanceof Error ? error.message : String(error),
    ...(args.path === undefined ? {} : { path: args.path }),
  });
}

async function rejectLegacySourceLayout(rootPath: string, sourceDir: string, sourceRootDir: string): Promise<void> {
  const moves: readonly (readonly [string, string])[] = [
    ["claude", PROVIDER_SOURCE_DIRS.claude],
    ["codex", PROVIDER_SOURCE_DIRS.codex],
    ["cursor", PROVIDER_SOURCE_DIRS.cursor],
  ];

  for (const [oldPath, newPath] of moves) {
    const absoluteOldPath = resolveInside(rootPath, join(sourceDir, oldPath));
    if (await exists(absoluteOldPath)) {
      throw new Error(
        `skillset: ${join(sourceDir, oldPath)} uses the retired source layout; move it to ${join(sourceDir, newPath)}`
      );
    }
  }

  for (const [oldPath, newPath] of [
    [join(sourceRootDir, "agents"), join(sourceRootDir, PROJECT_AGENTS_DIR)],
    [join(sourceRootDir, "partials"), join(sourceRootDir, SHARED_DIR, "partials")],
    [join(sourceRootDir, RULES_DIR, ROOT_RULES_FILE), join(sourceRootDir, ROOT_RULES_FILE)],
  ] as const) {
    const absoluteOldPath = resolveInside(rootPath, join(sourceDir, oldPath));
    if (await exists(absoluteOldPath)) {
      throw new Error(
        `skillset: ${join(sourceDir, oldPath)} uses the retired source layout; move it to ${join(sourceDir, newPath)}`
      );
    }
  }

  const pluginsPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, PLUGINS_DIR));
  if (!(await exists(pluginsPath))) return;
  for (const entry of await readdir(pluginsPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pluginConfigPath = join(sourceRootDir, PLUGINS_DIR, entry.name, ROOT_CONFIG_FILE);
    const absolutePluginConfigPath = resolveInside(rootPath, join(sourceDir, pluginConfigPath));
    if (await exists(absolutePluginConfigPath)) {
      throw new Error(
        `skillset: ${join(sourceDir, pluginConfigPath)} uses retired plugin config.yaml; rename it to ${join(sourceDir, sourceRootDir, PLUGINS_DIR, entry.name, ROOT_SOURCE_MANIFEST_FILE)}`
      );
    }
    for (const [oldName, newPath] of [
      ["agents", PROJECT_AGENTS_DIR],
      ["partials", join(SHARED_DIR, "partials")],
    ] as const) {
      const oldPath = join(sourceRootDir, PLUGINS_DIR, entry.name, oldName);
      if (!(await exists(resolveInside(rootPath, join(sourceDir, oldPath))))) continue;
      throw new Error(
        `skillset: ${join(sourceDir, oldPath)} uses the retired source layout; move it to ${join(sourceDir, sourceRootDir, PLUGINS_DIR, entry.name, newPath)}`
      );
    }
    for (const [oldProviderDir, newProviderDir] of Object.entries(PROVIDER_SOURCE_DIRS)) {
      const oldPath = join(sourceRootDir, PLUGINS_DIR, entry.name, oldProviderDir);
      const absoluteOldPath = resolveInside(rootPath, join(sourceDir, oldPath));
      if (!(await exists(absoluteOldPath))) continue;
      const newPath = join(sourceRootDir, PLUGINS_DIR, entry.name, newProviderDir);
      throw new Error(
        `skillset: ${join(sourceDir, oldPath)} uses the retired provider source layout; move it to ${join(sourceDir, newPath)}`
      );
    }
  }
}

async function loadProjectIslands(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  plugins: readonly SourcePlugin[]
): Promise<readonly SourceIslandFile[]> {
  const srcPath = resolveInside(rootPath, join(sourceDir, sourceRootDir));
  if (!(await exists(srcPath))) return [];

  const islands: SourceIslandFile[] = [];
  for (const target of targetNames()) {
    islands.push(...(await loadTargetIsland(rootPath, join(srcPath, PROVIDER_SOURCE_DIRS[target]), target)));
  }

  const pluginsPath = join(srcPath, "plugins");
  if (await exists(pluginsPath)) {
    await validatePluginIslandOwners(rootPath, pluginsPath, plugins);
    for (const plugin of plugins) {
      const pluginPath = join(pluginsPath, plugin.id);
      for (const target of targetNames()) {
        const islandPath = join(pluginPath, PROVIDER_SOURCE_DIRS[target]);
        await validateOpaqueIslandDirectories(rootPath, islandPath, plugin, target);
        islands.push(...(await loadTargetIsland(rootPath, islandPath, target, plugin.id)));
      }
    }
  }

  for (const island of islands) {
    if (island.target === "codex" && island.relativePath.endsWith(".rules") && island.plugin !== undefined) {
      const path = logicalDiagnosticPath(rootPath, island.sourcePath);
      throw new SkillsetFeatureDiagnosticError({
        code: "target-native-island-unsupported",
        featureId: "target-native-islands",
        message:
          `skillset: ${path} targets Codex plugin .rules, which are not supported; ` +
          "Codex .rules are project-only command policy",
        path,
      });
    }
    if (island.target === "codex" && island.relativePath.endsWith(".rules") && !island.relativePath.startsWith("rules/")) {
      const path = logicalDiagnosticPath(rootPath, island.sourcePath);
      throw new SkillsetFeatureDiagnosticError({
        code: "target-native-island-unsupported",
        featureId: "target-native-islands",
        message:
        `skillset: ${path} targets Codex .rules outside ${toLogicalDiagnosticPath(join(sourceDir, sourceRootDir, PROVIDER_SOURCE_DIRS.codex, "rules"))}/; ` +
          "Codex .rules are project-only command policy",
        path,
      });
    }
  }

  return islands.sort((left, right) =>
    compareStrings(`${left.plugin ?? ""}/${left.target}/${left.relativePath}`, `${right.plugin ?? ""}/${right.target}/${right.relativePath}`)
  );
}

async function validatePluginIslandOwners(
  rootPath: string,
  pluginsPath: string,
  plugins: readonly SourcePlugin[]
): Promise<void> {
  const pluginIds = new Set(plugins.map((plugin) => plugin.id));
  for (const entry of await readdir(pluginsPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (pluginIds.has(entry.name)) continue;
    throw new Error(
      `skillset: ${logicalDiagnosticPath(rootPath, join(pluginsPath, entry.name))} has provider source for unknown plugin ${entry.name}`
    );
  }
}

async function loadTargetIsland(
  rootPath: string,
  islandPath: string,
  target: SourceIslandFile["target"],
  plugin?: string
): Promise<readonly SourceIslandFile[]> {
  if (!(await exists(islandPath))) return [];
  const files = await collectFiles(islandPath);
  // Scaffold placeholders keep an empty island in git; they are never provider source.
  return files.filter((sourcePath) => basename(sourcePath) !== ".gitkeep").map((sourcePath) => ({
    relativePath: relative(islandPath, sourcePath),
    sourcePath: resolveInside(rootPath, relative(rootPath, sourcePath)),
    target,
    ...(plugin === undefined ? {} : { plugin }),
  }));
}

async function loadProjectAgents(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  rootTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader,
  scaffold: ScaffoldDiscoveryOptions | undefined
): Promise<readonly SourceProjectAgent[]> {
  const agentsPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, PROJECT_AGENTS_DIR));
  if (!(await exists(agentsPath))) return [];

  const entries = await readdir(agentsPath, { withFileTypes: true });
  const agents: SourceProjectAgent[] = [];
  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const sourcePath = join(agentsPath, entry.name);
    agents.push(await loadProjectAgent(rootPath, sourceDir, agentsPath, sourcePath, rootTargets, warnings, externalInputPaths, migration, scaffold));
  }

  validateProjectAgentCollisions(rootPath, agents);
  return agents;
}

async function loadProjectAgent(
  rootPath: string,
  sourceDir: string,
  agentsPath: string,
  sourcePath: string,
  parentTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader,
  scaffold: ScaffoldDiscoveryOptions | undefined
): Promise<SourceProjectAgent> {
  const sourceLabel = logicalDiagnosticPath(rootPath, sourcePath);
  const parts = migration.read(await readFile(sourcePath, "utf8"), sourceLabel);
  const name = readString(parts.frontmatter, "name") ?? basename(sourcePath, ".md");
  const selectedHookOwner = scaffold?.selectedHookOwner;
  const requireContent = scaffold === undefined ||
    (selectedHookOwner !== undefined &&
      selectedHookOwner === selectorForProjectAgent(sanitizeProjectAgentName(name, sourceLabel)));
  const { diagnostics } = validateAgentFrontmatter(parts.frontmatter, sourceLabel);
  validateSourceFrontmatter(
    !requireContent && parts.frontmatter.description === undefined
      ? diagnostics.filter((diagnostic) => diagnostic.code !== "schema/agent-frontmatter/description")
      : diagnostics,
    sourceLabel,
    parts.frontmatter
  );
  rejectUnsupportedPortableFrontmatter(parts.frontmatter, sourceLabel);
  await validateSupports(parts.frontmatter.supports, { externalInputPaths, label: sourceLabel, rootPath, warnings });
  const outputName = sanitizeProjectAgentName(name, sourceLabel);
  const scope = { agentId: outputName, kind: "agent" as const };
  const hookAttachments = readHookAttachments(parts.frontmatter.hooks, scope, sourceLabel);
  const description = readString(parts.frontmatter, "description");
  if (requireContent && description === undefined) {
    throw new Error(`skillset: ${sourceLabel} project agent requires description`);
  }
  if (requireContent && parts.body.trim().length === 0) {
    throw new Error(`skillset: ${sourceLabel} project agent requires a Markdown body`);
  }
  const initialPrompt = readString(parts.frontmatter, "initialPrompt");
  if (initialPrompt?.includes("</initial_prompt>")) {
    throw new Error(`skillset: ${sourceLabel} initialPrompt must not contain </initial_prompt>`);
  }
  readStringArray(parts.frontmatter, "skills");
  const targets = resolveFeatureTargets(parentTargets, parts.frontmatter, sourceLabel, "agents");
  warnPortableModel(parts.frontmatter, targets, rootPath, sourcePath, warnings);
  const adaptiveHooks = await loadAdaptiveHooks(rootPath, join(agentsPath, basename(sourcePath, ".md")), scope, targets);

  return {
    adaptiveHooks,
    body: parts.body,
    ...(parts.bodySourceLines === undefined ? {} : { bodySourceLines: parts.bodySourceLines }),
    filename: basename(sourcePath),
    frontmatter: parts.frontmatter,
    hookAttachments,
    name,
    outputName,
    relativePath: relative(agentsPath, sourcePath),
    sourcePath: resolveInside(rootPath, relative(rootPath, sourcePath)),
    targets,
  };
}

function rejectUnsupportedPortableFrontmatter(frontmatter: JsonRecord, label: string): void {
  if (frontmatter.tool_intent !== undefined) {
    throw new Error(`skillset: ${label} uses retired tool_intent; use tools`);
  }
}

function sanitizeProjectAgentName(name: string, sourceLabel: string): string {
  const outputName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (outputName.length === 0) {
    throw new Error(`skillset: ${sourceLabel} project agent name must contain a letter or number`);
  }
  return validateSlug(outputName, `project agent output name in ${sourceLabel}`);
}

function validateProjectAgentCollisions(rootPath: string, agents: readonly SourceProjectAgent[]): void {
  const seenOutputPaths = new Map<string, SourceProjectAgent>();
  const seenTargetNames = new Map<string, SourceProjectAgent>();
  for (const agent of agents) {
    for (const target of targetNames()) {
      if (!agent.targets[target].enabled) continue;
      const outputKey = `${target}:${agent.outputName}`;
      const outputExisting = seenOutputPaths.get(outputKey);
      if (outputExisting !== undefined) {
        throw new Error(
          `skillset: project agents ${logicalDiagnosticPath(rootPath, outputExisting.sourcePath)} and ${logicalDiagnosticPath(rootPath, agent.sourcePath)} both generate ${target} agent ${agent.outputName}`
        );
      }
      seenOutputPaths.set(outputKey, agent);

      const targetName = readString(agent.targets[target].options, "name") ?? agent.name;
      const nameKey = `${target}:${targetName}`;
      const nameExisting = seenTargetNames.get(nameKey);
      if (nameExisting !== undefined) {
        throw new Error(
          `skillset: project agents ${logicalDiagnosticPath(rootPath, nameExisting.sourcePath)} and ${logicalDiagnosticPath(rootPath, agent.sourcePath)} both generate ${target} agent named ${targetName}`
        );
      }
      seenTargetNames.set(nameKey, agent);
    }
  }
}

/**
 * Load source rules. Source lives in `.skillset/rules/`. Generated output
 * is unchanged: Claude renders to `.claude/rules/`, Codex renders to
 * `AGENTS.md`.
 */
async function loadRules(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  rootTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader,
  nativeSourceContent?: string
): Promise<{ readonly rules: readonly SourceRule[]; readonly rulesDir: string }> {
  const nativeAgents = nativeSourceContent !== undefined;
  const sourceRootPath = resolveInside(rootPath, join(sourceDir, sourceRootDir));
  const canonicalPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, RULES_DIR));
  const canonicalFiles = (await exists(canonicalPath)) ? await findMarkdownFiles(canonicalPath) : [];
  const canonicalFrontPage = join(sourceRootPath, ROOT_RULES_FILE);
  if (nativeAgents && await exists(canonicalFrontPage)) {
    throw new InputValidationError("skillset: native AGENTS.md and RULES.md are mutually exclusive; keep one front-page source");
  }
  const rootRulesPath = nativeAgents ? join(rootPath, "AGENTS.md") : canonicalFrontPage;
  if (nativeAgents && canonicalFiles.some((path) => dirname(path) === canonicalPath)) {
    throw new InputValidationError("skillset: native mode rejects unscoped root rules; put that guidance in AGENTS.md");
  }
  if (nativeAgents) externalInputPaths.add(rootRulesPath);
  const rootRulesFiles = nativeAgents || await exists(rootRulesPath) ? [rootRulesPath] : [];
  if (canonicalFiles.length === 0 && rootRulesFiles.length === 0) {
    return { rules: [], rulesDir: join(sourceRootDir, RULES_DIR) };
  }

  const ruleFiles = [...rootRulesFiles, ...canonicalFiles];
  const rules: SourceRule[] = [];

  for (const sourcePath of ruleFiles) {
    const sourceLabel = logicalDiagnosticPath(rootPath, sourcePath);
    const rootFrontPage = sourcePath === rootRulesPath;
    const parts: MigrationMarkdownParts = nativeSourceContent !== undefined && rootFrontPage
      ? { body: nativeSourceContent, frontmatter: {} }
      : migration.read(await readFile(sourcePath, "utf8"), sourceLabel);
    const relativePath = rootFrontPage ? ROOT_RULES_FILE : relative(canonicalPath, sourcePath);
    const segments = rootFrontPage
      ? []
      : classifyRuleSegments(
          relative(canonicalPath, dirname(sourcePath)),
          rootPath,
          sourcePath
        );
    // The filename is the rule's topic; brackets belong only to directory
    // segments, where they are literal names or reserved scopes.
    if (/[[\]]/u.test(basename(sourcePath))) {
      throw new InputValidationError(
        `skillset: ${sourceLabel} has [ or ] in its filename; brackets are only valid in rule directory names`
      );
    }
    const scopeSegments = segments.map((segment) => segment.value);
    // A scope inside the source root would write an AGENTS.md that the next
    // build reads back as authored rule source.
    const sourceRootRelative = relative(rootPath, sourceRootPath).replaceAll("\\", "/");
    const scopeDirectory = scopeSegments.join("/");
    if (scopeDirectory === sourceRootRelative || scopeDirectory.startsWith(`${sourceRootRelative}/`)) {
      throw new InputValidationError(
        `skillset: ${sourceLabel} governs ${scopeDirectory}/, inside the ${sourceRootRelative}/ source root; rules cannot scope to Skillset source`
      );
    }
    const frontmatter = parts.frontmatter;
    validateSourceFrontmatter(
      validateRuleFrontmatter(frontmatter, sourceLabel).diagnostics,
      sourceLabel,
      frontmatter
    );
    await validateSupports(frontmatter.supports, { externalInputPaths, label: sourceLabel, rootPath, warnings });
    const metadata = readSkillsetMetadata(frontmatter, sourceLabel);
    const sourceOrigin = readSourceOrigin(metadata, sourceLabel);
    const targets = resolveFeatureTargets(rootTargets, frontmatter, sourceLabel, "rules");
    const dialect = readDialect(frontmatter, sourceLabel);

    rules.push({
      body: parts.body,
      ...(parts.bodySourceLines === undefined ? {} : { bodySourceLines: parts.bodySourceLines }),
      ...(dialect === undefined ? {} : { dialect }),
      frontmatter,
      id: relativePath.replace(/\.md$/, ""),
      relativePath,
      scopeDir: scopeSegments.join("/"),
      scopeSegments,
      segments,
      ...(rootFrontPage ? { rootFrontPage: true } : {}),
      ...(sourceOrigin === undefined ? {} : { sourceOrigin }),
      sourcePath: resolveInside(rootPath, relative(rootPath, sourcePath)),
      targets,
    });
  }

  return {
    rules: rules.sort((left, right) => compareStrings(left.relativePath, right.relativePath)),
    rulesDir: join(sourceRootDir, RULES_DIR),
  };
}

function classifyRuleSegments(
  relativeDirectory: string,
  rootPath: string,
  sourcePath: string
): NonNullable<SourceRule["segments"]> {
  if (relativeDirectory === "." || relativeDirectory.length === 0) return [];
  return relativeDirectory.split(/[\\/]/u).map((value) => {
    if (value === "[…]") {
      throw new InputValidationError(
        `skillset: ${logicalDiagnosticPath(rootPath, sourcePath)} uses Unicode rule segment […]; rename it to [...]`
      );
    }
    return {
      classification:
        value === "[.]"
          ? "one-level"
          : value === "[...]"
            ? "any-depth"
            : "literal",
      value,
    };
  });
}

/**
 * Read the source-only `dialect` frontmatter key. Only `claude` is supported;
 * any other value fails the build loudly so a typo never silently skips
 * translation. Absent means portable source (no translation).
 */
function readDialect(frontmatter: JsonRecord, label: string): SourceDialect | undefined {
  const value = frontmatter.dialect;
  if (value === undefined) return undefined;
  if (value === "claude") return "claude";
  throw new InputValidationError(
    `skillset: ${label} declares unsupported dialect ${JSON.stringify(value)}; only "claude" is supported`
  );
}

async function loadAdaptiveHooks(
  rootPath: string,
  ownerPath: string,
  scope: SourceAdaptiveHook["scope"],
  targets: Readonly<Record<TargetName, ResolvedTarget>>
): Promise<readonly SourceAdaptiveHook[]> {
  const hooksPath = join(ownerPath, "hooks");
  if (!(await exists(hooksPath))) return [];

  const files = await collectFiles(hooksPath);
  const relativeHookPaths = files.map((file) => normalizeWorkspacePath(join("hooks", relative(hooksPath, file))));
  const pathIssues = validateAdaptiveHookUnitPaths(relativeHookPaths);
  if (pathIssues.length > 0) {
    const firstIssue = pathIssues[0];
    throw new SkillsetFeatureDiagnosticError({
      code: firstIssue?.code ?? "adaptive-hook-path-invalid",
      featureId: "adaptive-hooks",
      message: `skillset: ${firstIssue?.message ?? "adaptive hook paths are invalid"}`,
      path: firstIssue?.paths[0] === undefined
        ? logicalDiagnosticPath(rootPath, hooksPath)
        : logicalDiagnosticPath(rootPath, join(ownerPath, firstIssue.paths[0])),
    });
  }

  const hooks: SourceAdaptiveHook[] = [];
  for (const file of files) {
    const relativeHookPath = normalizeWorkspacePath(join("hooks", relative(hooksPath, file)));
    const classified = classifyAdaptiveHookUnitPath(relativeHookPath);
    if (classified.kind !== "adaptive-unit") continue;

    const label = logicalDiagnosticPath(rootPath, file);
    const content = await readFile(file, "utf8");
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(content) as JsonValue;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const message = error.message;
      throw new SkillsetFeatureDiagnosticError({
        cause: error,
        code: "adaptive-hook-invalid-json",
        featureId: "adaptive-hooks",
        message: `skillset: adaptive hook ${label} is not valid JSON: ${message}`,
        path: label,
      });
    }
    if (!isJsonRecord(parsed)) {
      throw new SkillsetFeatureDiagnosticError({
        code: "adaptive-hook-invalid",
        featureId: "adaptive-hooks",
        message: `skillset: adaptive hook ${label} must contain a JSON object`,
        path: label,
      });
    }
    const diagnostics = validateAdaptiveHookUnitSource(parsed, label).diagnostics;
    if (diagnostics.length > 0) {
      throw new SkillsetFeatureDiagnosticError({
        code: "adaptive-hook-invalid",
        featureId: "adaptive-hooks",
        message: `skillset: adaptive hook ${label} failed schema validation: ${diagnostics.map((diagnostic) => diagnostic.message).join("; ")}`,
        path: label,
      });
    }

    const declaredName = readString(parsed, "name");
    if (declaredName !== undefined && declaredName !== classified.name) {
      throw new SkillsetFeatureDiagnosticError({
        code: "adaptive-hook-name-mismatch",
        featureId: "adaptive-hooks",
        message: `skillset: adaptive hook ${label} declares name ${declaredName}, but its path resolves to ${classified.name}`,
        path: label,
      });
    }
    const events = readStringArray(parsed, "events") ?? [];
    const providers = readTargetArray(parsed.providers);
    hooks.push({
      events,
      frontmatter: parsed,
      name: classified.name,
      ...(providers === undefined ? {} : { providers }),
      scriptReferences: await readAdaptiveHookScriptReferences(rootPath, ownerPath, file, classified.shape, parsed, providers, targets),
      scope,
      sourcePath: resolveInside(rootPath, relative(rootPath, file)),
    });
  }

  return hooks.sort((left, right) => compareStrings(left.name, right.name) || compareStrings(left.sourcePath, right.sourcePath));
}

async function readAdaptiveHookScriptReferences(
  rootPath: string,
  ownerPath: string,
  hookSourcePath: string,
  shape: "directory-hook" | "directory-named" | "flat",
  parsed: JsonRecord,
  providers: readonly TargetName[] | undefined,
  targets: Readonly<Record<TargetName, ResolvedTarget>>
): Promise<readonly SourceAdaptiveHookScriptReference[]> {
  const definition = {
    events: readStringArray(parsed, "events") ?? [],
    frontmatter: parsed,
    name: "script-discovery",
    ...(providers === undefined ? {} : { providers }),
    scriptReferences: [],
    scope: { kind: "root" as const },
    sourcePath: hookSourcePath,
  } satisfies SourceAdaptiveHook;
  const references = new Set<string>();
  for (const target of targetNames()) {
    if (!targets[target].enabled || !targetAllows(providers, target)) continue;
    const effective = resolveEffectiveAdaptiveHookDefinition(definition, target);
    if (typeof effective.run.script === "string") references.add(effective.run.script);
  }

  return Promise.all([...references].sort(compareStrings).map(async (reference) => {
    const sourcePath = resolveAdaptiveHookScriptPath(rootPath, ownerPath, hookSourcePath, shape, reference);
    await validateAdaptiveHookScriptSource(rootPath, sourcePath, hookSourcePath, reference);
    return {
      kind: reference.startsWith("{{scripts.dir}}/") ? "scripts-dir" as const : "hook-local" as const,
      mode: normalizeGeneratedFileMode((await stat(sourcePath)).mode),
      reference,
      runtimePath: reference,
      sourcePath: resolveInside(rootPath, relative(rootPath, sourcePath)),
    };
  }));
}

export function resolveAdaptiveHookScriptPath(
  rootPath: string,
  ownerPath: string,
  hookSourcePath: string,
  shape: "directory-hook" | "directory-named" | "flat",
  reference: string
): string {
  if (reference.startsWith("{{scripts.dir}}/")) {
    const relativeScriptPath = reference.slice("{{scripts.dir}}/".length);
    return resolveInside(ownerPath, join("scripts", relativeScriptPath));
  }
  if (reference.startsWith("./")) {
    if (shape === "flat") {
      throw new SkillsetFeatureDiagnosticError({
        code: "adaptive-hook-script-flat",
        featureId: "adaptive-hooks",
        message: "skillset: adaptive hook run.script uses ./, but hook-local scripts require a directory hook unit",
        path: logicalDiagnosticPath(rootPath, hookSourcePath),
      });
    }
    return resolveInside(dirname(hookSourcePath), reference);
  }
  return resolveInside(ownerPath, reference);
}

export async function validateAdaptiveHookScriptSource(
  rootPath: string,
  sourcePath: string,
  hookSourcePath: string,
  reference: string
): Promise<void> {
  let sourceStat;
  try {
    sourceStat = await stat(sourcePath);
  } catch (error) {
    if (!isErrno(error, "ENOENT") && !isErrno(error, "ENOTDIR")) throw error;
    throw new SkillsetFeatureDiagnosticError({
      cause: error,
      code: "adaptive-hook-script-missing",
      featureId: "adaptive-hooks",
      message: `skillset: adaptive hook run.script ${reference} does not resolve to an existing source file`,
      path: logicalDiagnosticPath(rootPath, hookSourcePath),
    });
  }
  if (!sourceStat.isFile()) {
    throw new SkillsetFeatureDiagnosticError({
      code: "adaptive-hook-script-invalid",
      featureId: "adaptive-hooks",
      message: `skillset: adaptive hook run.script ${reference} must resolve to a file`,
      path: logicalDiagnosticPath(rootPath, sourcePath),
    });
  }
}

function validateAdaptiveHookAttachments(
  hooks: readonly SourceAdaptiveHook[],
  attachments: BuildGraph["hookAttachments"],
  targets: {
    readonly plugins: readonly SourcePlugin[];
    readonly projectAgents: readonly SourceProjectAgent[];
    readonly rootTargets: Readonly<Record<TargetName, ResolvedTarget>>;
    readonly standaloneSkills: readonly StandaloneSkill[];
  }
): void {
  const resolution = resolveAdaptiveHookAttachmentIdentities(hooks, attachments);
  const issue = resolution.issues[0] ?? effectiveAttachmentIssue(resolution.resolved, targets);
  if (issue === undefined) return;
  throw new SkillsetFeatureDiagnosticError({
    code: issue.code,
    featureId: "adaptive-hooks",
    message: `skillset: ${issue.message}`,
    ...(issue.paths[0] === undefined ? {} : { path: issue.paths[0] }),
  });
}

function effectiveAttachmentIssue(
  resolved: ReturnType<typeof resolveAdaptiveHookAttachments>["resolved"],
  targets: Parameters<typeof validateAdaptiveHookAttachments>[2]
) {
  for (const item of resolved) {
    for (const target of targetNames()) {
      if (!attachmentTargetEnabled(item.attachment.scope, target, targets) ||
        !targetAllows(item.definition.providers, target) ||
        !targetAllows(item.attachment.providers, target)) continue;
      const issue = resolveAdaptiveHookAttachmentsForTarget([item.definition], [item.attachment], target).issues[0];
      if (issue !== undefined) return issue;
    }
  }
  return undefined;
}

function attachmentTargetEnabled(
  scope: SourceHookAttachment["scope"],
  target: TargetName,
  targets: Parameters<typeof validateAdaptiveHookAttachments>[2]
): boolean {
  if (scope.kind === "plugin") {
    return targets.plugins.find((plugin) => plugin.id === scope.pluginId)?.targets[target].enabled ?? false;
  }
  if (scope.kind === "skill") {
    const skill = scope.pluginId === undefined
      ? targets.standaloneSkills.find((candidate) => candidate.id === scope.skillId)
      : targets.plugins.find((plugin) => plugin.id === scope.pluginId)?.skills.find((candidate) => candidate.id === scope.skillId);
    return skill?.targets[target].enabled ?? false;
  }
  if (scope.kind === "agent") {
    return targets.projectAgents.find((agent) => agent.outputName === scope.agentId)?.targets[target].enabled ?? false;
  }
  return targets.rootTargets[target].enabled;
}

function targetAllows(providers: readonly TargetName[] | undefined, target: TargetName): boolean {
  return providers === undefined || providers.includes(target);
}

function readTargetArray(value: JsonValue | undefined): readonly TargetName[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const targets = value.filter(isTargetName);
  return targets.length === 0 ? undefined : targets;
}

async function loadPlugins(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  rootTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  reservedRoots: readonly ActiveOutputRoot[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader
): Promise<readonly SourcePlugin[]> {
  const pluginsPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, PLUGINS_DIR));
  if (!(await exists(pluginsPath))) return [];

  const entries = await readdir(pluginsPath, { withFileTypes: true });
  const plugins: SourcePlugin[] = [];

  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    if (!entry.isDirectory()) continue;
    validatePluginOutputName(entry.name);
    const id = validateSlug(entry.name, "plugin directory");
    plugins.push(await loadPlugin(rootPath, sourceDir, sourceRootDir, id, rootTargets, warnings, reservedRoots, externalInputPaths, migration));
  }

  return plugins;
}

function validatePluginOutputName(name: string): void {
  if (!RESERVED_PLUGIN_OUTPUT_NAMES.has(name)) return;
  throw new Error(`skillset: plugin directory ${name} is reserved by generated plugin output layout`);
}

async function loadPlugin(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  id: string,
  parentTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  reservedRoots: readonly ActiveOutputRoot[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader
): Promise<SourcePlugin> {
  const pluginPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, PLUGINS_DIR, id));
  const configPath = await resolvePluginConfigPath(pluginPath, logicalDiagnosticPath(rootPath, pluginPath));
  const configRelativePath = logicalDiagnosticPath(rootPath, configPath);
  const config = parseYamlRecord(await readFile(configPath, "utf8"), configRelativePath);
  let claudeBundlePath: string | undefined;
  let dependencies: SourcePlugin["dependencies"];
  let metadata: SourcePlugin["metadata"];
  let sourceOrigin: SourceOrigin | undefined;
  let configuredId: string;
  let configuredDrafts: readonly string[];
  let inheritedTargets: BuildGraph["root"]["targets"];
  let targets: SourcePlugin["targets"];
  try {
    validateConfigDocument(config, configRelativePath, { allowHooks: true });
    configuredDrafts = readDraftSelectors(config, configRelativePath);
    claudeBundlePath = readClaudeBundlePath(config, configRelativePath);
    if (claudeBundlePath !== undefined) {
      throw new Error(
        `skillset: ${configRelativePath}.claude.bundle.path cannot split a shared plugin package; custom package placement is not yet supported`
      );
    }
    await validateSupports(config.supports, {
      externalInputPaths,
      label: configRelativePath,
      rootPath,
      warnings,
    });
    dependencies = readPluginDependencies(config.dependencies, configRelativePath);
    metadata = readSkillsetMetadata(config, configRelativePath);
    appendSourceMetadataCompatibilityWarnings(
      warnings,
      metadata,
      configRelativePath
    );
    validateSchemaField(metadata, `${configRelativePath}.skillset.schema`);
    validateVersionField(metadata, `${configRelativePath}.skillset.version`);
    sourceOrigin = readSourceOrigin(metadata, configRelativePath);
    configuredId = readSkillsetName(metadata, id, configRelativePath);
    validateSlug(configuredId, `skillset.name in ${configRelativePath}`);
    if (configuredId !== id) {
      throw new Error(
        `skillset: plugin directory ${id} does not match skillset.name ${configuredId}`
      );
    }
    inheritedTargets = resolveTargets(parentTargets, config, configRelativePath, {
      allowDefaults: true,
    });
    targets = applyFeatureTargetDefaults(inheritedTargets, "plugins");
  } catch (error) {
    throw featureDiagnosticError(error, {
      code: "plugin-manifest-invalid",
      featureId: "plugin-manifests",
      path: configRelativePath,
    });
  }
  const features = await loadPluginFeatures(
    rootPath,
    pluginPath,
    config,
    configRelativePath,
    targets,
    id,
    reservedRoots
  );
  for (const feature of features) {
    if (feature.origin === "explicit") externalInputPaths.add(feature.sourcePath);
  }
  const hookAttachments = readHookAttachments(config.hooks, { kind: "plugin", pluginId: id }, configRelativePath);
  const adaptiveHooks = await loadAdaptiveHooks(rootPath, pluginPath, { kind: "plugin", pluginId: id }, targets);
  const discoveredSkills = applyConfiguredDraftSelectors(
    await loadSkills(
      rootPath,
      sourceDir,
      sourceRootDir,
      pluginPath,
      inheritedTargets,
      warnings,
      id,
      externalInputPaths,
      migration
    ),
    configuredDrafts,
    configRelativePath,
    (selector) => selector.startsWith("skill:") ? selector.slice("skill:".length) : undefined
  );
  const skills = discoveredSkills.filter((skill) => skill.status !== "draft");

  if (await exists(join(pluginPath, "hooks.json"))) {
    const path = logicalDiagnosticPath(rootPath, join(pluginPath, "hooks.json"));
    throw new SkillsetFeatureDiagnosticError({
      code: "plugin-root-hooks-unsupported",
      featureId: "plugin-hooks",
      message: `skillset: plugin ${id} uses unsupported root hooks.json; move it to hooks/hooks.json`,
      path,
    });
  }
  return {
    configPath,
    adaptiveHooks,
    ...(claudeBundlePath === undefined ? {} : { claudeBundlePath }),
    dependencies,
    configuredDrafts,
    discoveredSkills,
    features,
    hookAttachments,
    id,
    metadata,
    path: pluginPath,
    skills,
    ...(sourceOrigin === undefined ? {} : { sourceOrigin }),
    targets,
  };
}

function applyRootConfiguredDrafts(
  selectors: readonly string[],
  plugins: readonly SourcePlugin[],
  standaloneSkills: readonly SourceSkill[],
  label: string
): { readonly plugins: readonly SourcePlugin[]; readonly standaloneSkills: readonly SourceSkill[] } {
  if (selectors.length === 0) return { plugins, standaloneSkills };
  const standaloneIds = new Set(standaloneSkills.map((skill) => skill.id));
  const pluginIds = new Map(
    plugins.map((plugin) => [
      plugin.id,
      new Set((plugin.discoveredSkills ?? plugin.skills).map((skill) => skill.id)),
    ])
  );
  const standaloneSelectors: string[] = [];
  const pluginSelectors = new Map<string, string[]>();

  for (const selector of selectors) {
    if (selector.startsWith("skill:")) {
      const skillId = selector.slice("skill:".length);
      if (!standaloneIds.has(skillId)) {
        throw unknownDraftSelectorError(selector, [
          ...standaloneIds,
          ...[...pluginIds].flatMap(([pluginId, ids]) =>
            [...ids].map((id) => `plugin.${pluginId}.skill:${id}`)
          ),
        ], label);
      }
      standaloneSelectors.push(selector);
      continue;
    }
    const match = selector.match(/^plugin\.([^.]+)\.skill:(.+)$/u);
    const pluginId = match?.[1];
    const skillId = match?.[2];
    if (
      pluginId === undefined ||
      skillId === undefined ||
      !pluginIds.get(pluginId)?.has(skillId)
    ) {
      throw unknownDraftSelectorError(selector, [
        ...[...standaloneIds].map((id) => `skill:${id}`),
        ...[...pluginIds].flatMap(([knownPluginId, ids]) =>
          [...ids].map((id) => `plugin.${knownPluginId}.skill:${id}`)
        ),
      ], label);
    }
    pluginSelectors.set(pluginId, [
      ...(pluginSelectors.get(pluginId) ?? []),
      `skill:${skillId}`,
    ]);
  }

  return {
    plugins: plugins.map((plugin) => {
      const configured = pluginSelectors.get(plugin.id) ?? [];
      if (configured.length === 0) return plugin;
      const discoveredSkills = applyConfiguredDraftSelectors(
        plugin.discoveredSkills ?? plugin.skills,
        configured,
        label,
        (selector) => selector.slice("skill:".length)
      );
      return {
        ...plugin,
        discoveredSkills,
        skills: discoveredSkills.filter((skill) => skill.status !== "draft"),
      };
    }),
    standaloneSkills: applyConfiguredDraftSelectors(
      standaloneSkills,
      standaloneSelectors,
      label,
      (selector) => selector.slice("skill:".length)
    ),
  };
}

function applyConfiguredDraftSelectors(
  skills: readonly SourceSkill[],
  selectors: readonly string[],
  label: string,
  skillIdForSelector: (selector: string) => string | undefined
): SourceSkill[] {
  if (selectors.length === 0) return [...skills];
  const knownIds = [...new Set(skills.map((skill) => skill.id))].sort(compareStrings);
  const configured = new Set<string>();
  for (const selector of selectors) {
    const skillId = skillIdForSelector(selector);
    if (skillId === undefined || !knownIds.includes(skillId)) {
      throw unknownDraftSelectorError(selector, knownIds.map((id) => `skill:${id}`), label);
    }
    configured.add(skillId);
  }
  return skills.map((skill) =>
    configured.has(skill.id) && skill.status !== "draft"
      ? { ...skill, draftOrigin: "config", status: "draft" }
      : skill
  );
}

function unknownDraftSelectorError(
  selector: string,
  knownSelectors: readonly string[],
  label: string
): Error {
  return new Error(
    `skillset: ${label}.drafts names absent unit ${JSON.stringify(selector)}; known ids: ${[...knownSelectors].sort(compareStrings).join(", ") || "none"}`
  );
}

function appendSourceMetadataCompatibilityWarnings(
  warnings: string[],
  metadata: JsonRecord,
  label: string
): void {
  for (const diagnostic of diagnoseSourceMetadataCompatibility(metadata)) {
    warnings.push(
      `skillset: ${label}: ${diagnostic.message}${diagnostic.help === undefined ? "" : `. ${diagnostic.help}`}`
    );
  }
}

async function loadPluginFeatures(
  rootPath: string,
  pluginPath: string,
  config: JsonRecord,
  configLabel: string,
  targets: SourcePlugin["targets"],
  pluginId: string,
  outputRoots: readonly ActiveOutputRoot[]
): Promise<readonly SourcePluginFeature[]> {
  const features: SourcePluginFeature[] = [];
  for (const key of PLUGIN_FEATURE_KEYS) {
    let feature: SourcePluginFeature | undefined;
    try {
      feature = await loadPluginFeature(
        rootPath,
        pluginPath,
        config,
        configLabel,
        targets,
        pluginId,
        outputRoots,
        key
      );
    } catch (error) {
      throw featureDiagnosticError(error, {
        code: `plugin-${key}-invalid`,
        featureId:
          key === "app"
            ? "plugin-apps"
            : key === "mcp"
              ? "plugin-mcp"
              : "plugin-bin",
        path: configLabel,
      });
    }
    if (feature !== undefined) features.push(feature);
  }
  return features.sort((left, right) => compareStrings(left.key, right.key));
}

async function loadPluginFeature(
  rootPath: string,
  pluginPath: string,
  config: JsonRecord,
  configLabel: string,
  targets: SourcePlugin["targets"],
  pluginId: string,
  outputRoots: readonly ActiveOutputRoot[],
  key: SourcePluginFeatureKey
): Promise<SourcePluginFeature | undefined> {
  const raw = config[key];
  if (raw === false) return undefined;
  if (key === "app" && raw !== undefined) {
    throw new InputValidationError(
      `skillset: plugin ${pluginId} feature app is conventional-only; author .app.json instead`
    );
  }

  const targetPath = pluginFeatureTargetPath(key);
  const conventionalSource = join(pluginPath, targetPath);
  const hasConventionalSource = await exists(conventionalSource);
  let sourcePath: string | undefined;
  let sourcePointer: string | undefined;
  let origin: SourcePluginFeature["origin"] = "conventional";

  if (raw === undefined) {
    if (!hasConventionalSource) return undefined;
    sourcePath = conventionalSource;
  } else if (raw === true) {
    if (!hasConventionalSource) {
      throw new InputValidationError(`skillset: plugin ${pluginId} feature ${key}: true requires conventional source ${logicalDiagnosticPath(rootPath, conventionalSource)}`);
    }
    sourcePath = conventionalSource;
  } else if (isJsonRecord(raw)) {
    sourcePointer = readString(raw, "source");
    if (sourcePointer === undefined) {
      throw new InputValidationError(`skillset: plugin ${pluginId} feature ${key} requires source`);
    }
    sourcePath = await resolveRepoSourcePointer(rootPath, sourcePointer, `${configLabel}.${key}.source`, outputRoots);
    origin = "explicit";
  } else {
    throw new InputValidationError(`skillset: expected ${configLabel}.${key} to be true, false, or an object`);
  }

  const stats = await stat(sourcePath);
  if ((key === "app" || key === "mcp") && !stats.isFile()) {
    throw new InputValidationError(
      `skillset: plugin ${pluginId} feature ${key} source must be a file`
    );
  }
  if (key === "bin" && !stats.isDirectory()) {
    throw new InputValidationError(`skillset: plugin ${pluginId} feature bin source must be a directory`);
  }

  if (key === "mcp") {
    let portableMcp: PortableMcpModel;
    try {
      portableMcp = await parsePortableMcpSource({
        pluginRoot: pluginPath,
        sourcePath,
      });
    } catch (error) {
      // Content errors belong to the MCP source file, not the plugin config.
      throw featureDiagnosticError(error, {
        code: "plugin-mcp-invalid",
        featureId: "plugin-mcp",
        path: logicalDiagnosticPath(rootPath, sourcePath),
      });
    }
    return {
      key,
      origin,
      portableMcp,
      sourcePath,
      ...(sourcePointer === undefined ? {} : { sourcePointer }),
      subjects: [
        ...Object.keys(portableMcp.servers),
        ...portableMcp.unsupported.map((entry) => entry.name),
      ].sort(compareStrings),
      targetPath,
    };
  }

  return {
    key,
    origin,
    sourcePath,
    ...(sourcePointer === undefined ? {} : { sourcePointer }),
    targetPath,
  };
}

function pluginFeatureTargetPath(key: SourcePluginFeatureKey): string {
  const componentKind = key === "app" ? "apps" : key;
  const manifestPath = pluginComponentPath("codex", componentKind);
  const sourcePath = manifestPath.startsWith("./")
    ? manifestPath.slice(2)
    : manifestPath;
  return sourcePath.endsWith("/") ? sourcePath.slice(0, -1) : sourcePath;
}

async function resolveRepoSourcePointer(
  rootPath: string,
  sourcePointer: string,
  label: string,
  outputRoots: readonly ActiveOutputRoot[]
): Promise<string> {
  if (!sourcePointer.startsWith("repo:")) {
    throw new InputValidationError(`skillset: ${label} must use a repo:<path> source pointer`);
  }
  let sourcePath: string;
  try {
    sourcePath = resolveInside(rootPath, sourcePointer.slice("repo:".length));
  } catch (error) {
    if (!(error instanceof PathContainmentError)) throw error;
    throw new InputValidationError(error.message, { cause: error });
  }
  const outputRoot = outputRoots.find((root) => isInsidePath(sourcePath, resolveInside(rootPath, root.path)));
  if (outputRoot !== undefined) {
    throw new InputValidationError(
      `skillset: ${label} points inside generated output root ${outputRoot.label} (${outputRoot.path}); feature sources must live outside generated outputs`
    );
  }
  if (!(await exists(sourcePath))) {
    throw new InputValidationError(`skillset: ${label} points to missing path ${sourcePointer}`);
  }
  return sourcePath;
}

async function resolvePluginConfigPath(pluginPath: string, pluginLabel: string): Promise<string> {
  const candidates = [];
  for (const file of PLUGIN_CONFIG_FILES) {
    const candidate = join(pluginPath, file);
    if (await exists(candidate)) candidates.push(candidate);
  }

  if (candidates.length === 0) {
    throw new Error(`skillset: expected plugin config skillset.yaml in ${pluginLabel}`);
  }
  if (candidates.length > 1) {
    throw new Error(`skillset: plugin ${pluginLabel} has both skillset.yaml and config.yaml`);
  }

  return candidates[0] ?? join(pluginPath, "skillset.yaml");
}

async function loadSkills(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  pluginPath: string,
  parentTargets: SourcePlugin["targets"],
  warnings: string[],
  pluginId: string,
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader
): Promise<SourceSkill[]> {
  const skillsPath = join(pluginPath, SKILLS_DIR);
  if (!(await exists(skillsPath))) return [];
  return loadSkillsFromDirectory(rootPath, sourceDir, sourceRootDir, skillsPath, pluginPath, parentTargets, warnings, { kind: "plugin", pluginId }, externalInputPaths, migration, pluginPath);
}

async function loadSkillsFromDirectory(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  skillsPath: string,
  relativeBasePath: string,
  parentTargets: SourcePlugin["targets"],
  warnings: string[],
  parentScope: SourceAdaptiveHook["scope"],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader,
  pluginPath?: string
): Promise<SourceSkill[]> {
  const skillFiles = await findSkillFiles(skillsPath);
  const skills: SourceSkill[] = [];

  for (const sourcePath of skillFiles) {
    const content = await readFile(sourcePath, "utf8");
    const sourceLabel = logicalDiagnosticPath(rootPath, sourcePath);
    const parts = migration.read(content, sourceLabel);
    validateSourceFrontmatter(validateSkillFrontmatter(parts.frontmatter, sourceLabel).diagnostics, sourceLabel, parts.frontmatter);
    await validateSupports(parts.frontmatter.supports, { externalInputPaths, label: sourceLabel, rootPath, warnings });
    const metadata = readSkillsetMetadata(parts.frontmatter, sourceLabel);
    validateVersionField(parts.frontmatter, `${sourceLabel}.version`);
    const sourceOrigin = readSourceOrigin(metadata, sourceLabel);
    const id = validateSlug(
      readString(parts.frontmatter, "name") ?? basename(dirname(sourcePath)),
      `skill id in ${sourceLabel}`
    );
    const scope = {
      ...parentScope,
      kind: "skill" as const,
      skillId: id,
    };
    const hookAttachments = readHookAttachments(parts.frontmatter.hooks, scope, logicalDiagnosticPath(rootPath, sourcePath));
    const targets = resolveFeatureTargets(parentTargets, parts.frontmatter, sourceLabel, "skills");
    warnPortableModel(parts.frontmatter, targets, rootPath, sourcePath, warnings);
    const adaptiveHooks = await loadAdaptiveHooks(rootPath, dirname(sourcePath), scope, targets);
    const relativePath = relative(relativeBasePath, sourcePath);
    const sourceSegments = relative(skillsPath, dirname(sourcePath)).split(/[\\/]/u);
    const draftFromDirectory = sourceSegments.includes("_drafts");
    const declaredStatus = parts.frontmatter.status;
    if (declaredStatus !== undefined && declaredStatus !== "draft") {
      throw new Error(
        `skillset: ${logicalDiagnosticPath(rootPath, sourcePath)} status must be draft when provided`
      );
    }
    const draftOrigin = draftFromDirectory
      ? "_drafts"
      : declaredStatus === "draft"
        ? "status"
        : undefined;
    const groupPath = sourceSegments.slice(0, -1).filter((segment) => segment !== "_drafts");
    const resources = await readSkillResources(parts.frontmatter.resources, {
      label: sourceLabel,
      ...(pluginPath === undefined ? {} : { pluginSharedPath: join(pluginPath, "shared") }),
      sharedPath: resolveInside(rootPath, join(sourceDir, sourceRootDir, SHARED_DIR)),
      sourceRootPath: resolveInside(rootPath, join(sourceDir, sourceRootDir)),
    });

    const dialect = readDialect(parts.frontmatter, logicalDiagnosticPath(rootPath, sourcePath));
    const evalDeclaration = await loadSkillEvalDeclaration(dirname(sourcePath), id, targets);

    skills.push({
      adaptiveHooks,
      ...(parts.semanticSourceContent === undefined ? {} : { semanticSourceContent: parts.semanticSourceContent }),
      body: parts.body,
      ...(parts.bodySourceLines === undefined ? {} : { bodySourceLines: parts.bodySourceLines }),
      ...(dialect === undefined ? {} : { dialect }),
      ...(evalDeclaration === undefined ? {} : { evalDeclaration }),
      frontmatter: parts.frontmatter,
      groupPath,
      hookAttachments,
      id,
      metadata,
      relativePath,
      resources,
      ...(sourceOrigin === undefined ? {} : { sourceOrigin }),
      sourcePath: resolveInside(rootPath, relative(rootPath, sourcePath)),
      status: draftOrigin === undefined ? "live" : "draft",
      ...(draftOrigin === undefined ? {} : { draftOrigin }),
      targets,
    });
  }

  validateDuplicateSkillLeaves(skills, skillsPath, rootPath);
  return skills.sort((left, right) => compareStrings(left.relativePath, right.relativePath));
}

function validateDuplicateSkillLeaves(
  skills: readonly SourceSkill[],
  skillsPath: string,
  rootPath: string
): void {
  const byLeaf = new Map<string, SourceSkill[]>();
  for (const skill of skills) {
    const leaf = basename(dirname(skill.sourcePath));
    byLeaf.set(leaf, [...(byLeaf.get(leaf) ?? []), skill]);
  }

  for (const [leaf, matches] of byLeaf) {
    if (matches.length < 2 || isLiveDraftCounterpartPair(matches, skillsPath)) {
      continue;
    }
    throw new Error(
      `skillset: duplicate skill leaf ${leaf}: ${matches
        .map((skill) => logicalDiagnosticPath(rootPath, skill.sourcePath))
        .join(" and ")}`
    );
  }
}

function isLiveDraftCounterpartPair(
  skills: readonly SourceSkill[],
  skillsPath: string
): boolean {
  if (skills.length !== 2) return false;
  const draft = skills.find((skill) => skill.draftOrigin === "_drafts");
  const live = skills.find((skill) => skill.status === "live");
  if (draft === undefined || live === undefined) return false;
  const draftDirectory = relative(skillsPath, dirname(draft.sourcePath))
    .split(/[\\/]/u)
    .filter((segment) => segment !== "_drafts")
    .join("/");
  const liveDirectory = relative(skillsPath, dirname(live.sourcePath)).replaceAll("\\", "/");
  return draftDirectory === liveDirectory;
}

function validateSourceFrontmatter(
  diagnostics: readonly SkillsetSchemaDiagnostic[],
  label: string,
  frontmatter: JsonRecord
): void {
  if (diagnostics.length === 0) return;
  const message = diagnostics.map((diagnostic) => sourceFrontmatterSchemaMessage(diagnostic, frontmatter)).join("; ");
  throw new InputValidationError(`skillset: ${label} frontmatter failed schema validation: ${message}`);
}

function sourceFrontmatterSchemaMessage(diagnostic: SkillsetSchemaDiagnostic, frontmatter: JsonRecord): string {
  if (diagnostic.code.endsWith("/key") && diagnostic.path.endsWith(".targets")) {
    return "uses unsupported targets key; use compile.targets";
  }
  if (diagnostic.code.endsWith("/key") && diagnostic.path.endsWith(".tool_intent")) {
    return "uses retired tool_intent; use tools";
  }
  if (diagnostic.code === "schema/skill-frontmatter/allowed-tools") {
    return diagnostic.message.replaceAll("$.", "").replace(
      "must be false, a string, a string array, or a target map",
      "to be false, a string, a string array, or target map"
    );
  }
  if (diagnostic.code === "schema/skill-frontmatter/allowed-tools-key") {
    return `target map to contain only ${TARGET_LIST_TEXT} keys`;
  }
  if (diagnostic.code === "schema/skill-frontmatter/implicit-invocation-key") {
    return `target map to contain only ${TARGET_LIST_TEXT} keys`;
  }
  if (diagnostic.code === "schema/skill-frontmatter/metadata-identity") {
    return diagnostic.message.replace(" is unsupported in skills", "").replace("skillset.", "uses unsupported skillset.");
  }
  if (diagnostic.code === "schema/skill-frontmatter/version") {
    return `expected ${diagnostic.path} to be a semantic version`;
  }
  if (diagnostic.code.endsWith("/dialect")) {
    const dialect = readString(frontmatter, "dialect");
    if (dialect !== undefined) return `declares unsupported dialect "${dialect}"; only "claude" is supported`;
  }
  if (diagnostic.code === "schema/source-metadata/key" && diagnostic.path.endsWith(".skillset.id")) {
    return "uses unsupported skillset.id; use top-level name";
  }
  return diagnostic.message.replaceAll("$.", "");
}

async function loadStandaloneSkills(
  rootPath: string,
  sourceDir: string,
  sourceRootDir: string,
  rootTargets: BuildGraph["root"]["targets"],
  warnings: string[],
  externalInputPaths: Set<string>,
  migration: MigrationSourceReader
): Promise<readonly StandaloneSkill[]> {
  const skillsPath = resolveInside(rootPath, join(sourceDir, sourceRootDir, SKILLS_DIR));
  if (!(await exists(skillsPath))) return [];

  const skills = await loadSkillsFromDirectory(rootPath, sourceDir, sourceRootDir, skillsPath, skillsPath, rootTargets, warnings, { kind: "root" }, externalInputPaths, migration);
  return skills;
}

function warnPortableModel(
  frontmatter: SourceSkill["frontmatter"],
  targets: SourceSkill["targets"],
  rootPath: string,
  sourcePath: string,
  warnings: string[]
): void {
  if (frontmatter.model === undefined) return;
  const missingTargets = targetNames().filter(
    (target) => targets[target].enabled && readString(targets[target].options, "model") === undefined
  );
  if (missingTargets.length === 0) return;
  warnings.push(
    `${logicalDiagnosticPath(rootPath, sourcePath)} uses top-level model, which is not portable in Skillset v1; ` +
      `use target-specific model fields or target defaults for ${missingTargets.join(", ")}.`
  );
}

export async function findSkillFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  if (entries.some((entry) => entry.isFile() && entry.name === SKILL_FILE)) {
    return [join(root, SKILL_FILE)];
  }

  const files: string[] = [];

  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_") && entry.name !== "_drafts") {
        throw new Error(
          `skillset: ${path} uses reserved skill-directory syntax; only _drafts is allowed`
        );
      }
      files.push(...(await findSkillFiles(path)));
      continue;
    }
  }

  return files;
}

async function findMarkdownFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });

  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findMarkdownFiles(path)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(path);
    }
  }

  return files;
}

async function collectFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });

  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
      continue;
    }
    if (entry.isFile()) files.push(path);
  }

  return files;
}

function readSourceOrigin(metadata: JsonRecord, label: string): SourceOrigin | undefined {
  const raw = metadata.origin;
  if (raw === undefined) return undefined;
  if (!isJsonRecord(raw)) {
    throw new InputValidationError(`skillset: expected ${label}.skillset.origin to be an object`);
  }
  const path = readString(raw, "path");
  if (path === undefined) {
    throw new InputValidationError(`skillset: expected ${label}.skillset.origin.path`);
  }
  const repo = readString(raw, "repo");
  const ref = readString(raw, "ref");
  if ((repo === undefined) !== (ref === undefined)) {
    throw new InputValidationError(`skillset: ${label}.skillset.origin must set repo and ref together`);
  }
  return {
    path,
    ...(ref === undefined ? {} : { ref }),
    ...(repo === undefined ? {} : { repo }),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isErrno(error, "ENOENT")) return false;
    throw error;
  }
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

interface ActiveOutputRoot {
  readonly label: string;
  readonly path: string;
}

async function outputRootsFor(
  rootPath: string,
  outputs: BuildGraph["root"]["outputs"],
  plugins: readonly SourcePlugin[],
  standaloneSkills: readonly StandaloneSkill[],
  rules: readonly SourceRule[],
  standardProjections: BuildGraph["standardProjections"],
  catalogRoots: readonly ActiveOutputRoot[],
  projectUseSkills: readonly ProjectUseSkillSelection[]
): Promise<readonly ActiveOutputRoot[]> {
  const activeRoots = activeOutputRoots(
    outputs,
    plugins,
    standaloneSkills,
    rules,
    standardProjections,
    projectUseSkills
  );
  const roots = [...activeRoots, ...catalogRoots];
  const activePaths = new Set(roots.map((outputRoot) => outputRoot.path));

  for (const outputRoot of configuredOutputRoots(outputs, plugins)) {
    if (activePaths.has(outputRoot.path)) continue;
    if (await exists(join(resolveInside(rootPath, outputRoot.path), "skillset.lock"))) {
      roots.push(outputRoot);
      activePaths.add(outputRoot.path);
    }
  }

  return roots.sort((left, right) => compareStrings(left.path, right.path));
}

function dedupeOutputRoots(outputRoots: readonly ActiveOutputRoot[]): readonly ActiveOutputRoot[] {
  const roots = new Map<string, ActiveOutputRoot>();
  for (const outputRoot of outputRoots) {
    if (!roots.has(outputRoot.path)) roots.set(outputRoot.path, outputRoot);
  }
  return [...roots.values()].sort((left, right) => compareStrings(left.path, right.path));
}

/** Configured provider and standard roots, independent of optional release catalogs. */
export function configuredOutputRoots(
  outputs: BuildGraph["root"]["outputs"],
  plugins: readonly SourcePlugin[] = []
): readonly ActiveOutputRoot[] {
  return [
    ...standardProjectionKnownManagedOutputRoots(),
    { label: "outputs.rules.claude", path: CLAUDE_RULES_OUTPUT_ROOT },
    ...targetNames().flatMap((target) => [
      { label: `outputs.plugins.${target}`, path: outputs.plugins[target] },
      { label: `outputs.skills.${target}`, path: outputs.skills[target] },
    ]),
    ...pluginBundleOutputRoots(plugins),
  ];
}

function validatePluginBundleDestinations(
  outputs: BuildGraph["root"]["outputs"],
  plugins: readonly SourcePlugin[],
  reservedRoots: readonly ActiveOutputRoot[]
): void {
  const configured = [
    ...reservedRoots,
    { label: "Claude marketplace metadata", path: dirname(claudeMarketplacePath(outputs.plugins.claude)) },
    { label: "Cursor marketplace metadata", path: dirname(cursorMarketplacePath(outputs.plugins.cursor)) },
  ].map((root) => ({ ...root, path: posix.join(root.path.replaceAll("\\", "/"), ".") }));
  for (const plugin of plugins) {
    const path = plugin.claudeBundlePath;
    if (path === undefined) continue;
    const label = `plugins.${plugin.id}.claude.bundle`;
    const folded = path.toLowerCase();
    for (const root of configured) {
      const rootFolded = root.path.toLowerCase();
      if (folded === rootFolded) {
        throw new Error(`skillset: ${label} reuses output root ${path}; already used by ${root.label} (${root.path})`);
      }
      if (!pathsOverlap(folded, rootFolded)) continue;
      // A custom Claude output root contains its marketplace and default
      // bundles. It may contain an independently locked explicit bundle.
      if (root.label === "outputs.plugins.claude" &&
          outputs.plugins.claude !== DEFAULT_PLUGIN_OUTPUT_ROOT && path.startsWith(`${root.path}/`)) continue;
      throw new Error(`skillset: ${label} (${path}) must not overlap output root ${root.label} (${root.path})`);
    }
    const marketplaceRoot = posix.join(outputs.plugins.claude.replaceAll("\\", "/"), ".");
    if (outputs.plugins.claude !== DEFAULT_PLUGIN_OUTPUT_ROOT && !path.startsWith(`${marketplaceRoot}/`)) {
      throw new Error(`skillset: ${label} (${path}) must be beneath Claude marketplace root ${marketplaceRoot}; use a nested bundle destination or restore the default claude.plugins.path`);
    }
    for (const other of plugins) {
      if (other === plugin) continue;
      const otherPath = pluginBundleRoot(outputs.plugins.claude, "claude", other);
      if (!pathsOverlap(folded, otherPath.toLowerCase())) continue;
      throw new Error(`skillset: ${label} (${path}) must not overlap plugin ${other.id} Claude bundle (${otherPath})`);
    }
  }
}

function validateSharedPackageOutputRoots(
  outputs: BuildGraph["root"]["outputs"],
  plugins: readonly SourcePlugin[]
): void {
  for (const target of targetNames()) {
    if (outputs.plugins[target] === DEFAULT_PLUGIN_OUTPUT_ROOT) continue;
    if (!plugins.some((plugin) =>
      plugin.targets[target].enabled && outputIncludes(outputs.targetOutputs[target].plugins, plugin.id)
    )) continue;
    throw new Error(
      `skillset: ${target} plugin output root ${outputs.plugins[target]} would separate its marketplace from the shared package at plugins/<name>; custom package placement is not yet supported (${target}.plugins.path or plugins.output.${target}.path)`
    );
  }
}

function pathsOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function pluginBundleOutputRoots(
  plugins: readonly SourcePlugin[]
): readonly ActiveOutputRoot[] {
  return plugins.flatMap((plugin) =>
    plugin.claudeBundlePath === undefined
      ? []
      : [{ label: `plugins.${plugin.id}.claude.bundle`, path: plugin.claudeBundlePath }]
  );
}

interface ProjectUseSkillSelection {
  readonly pluginId: string;
  readonly skillId: string;
  readonly status: "draft" | "live";
}

function activeOutputRoots(
  outputs: BuildGraph["root"]["outputs"],
  plugins: readonly SourcePlugin[],
  standaloneSkills: readonly StandaloneSkill[],
  rules: readonly SourceRule[],
  standardProjections: BuildGraph["standardProjections"],
  projectUseSkills: readonly ProjectUseSkillSelection[]
): readonly ActiveOutputRoot[] {
  const roots: ActiveOutputRoot[] = standardProjectionManagedOutputRoots(standardProjections)
    .map((path) => ({
      label: path === AGENT_SKILLS_OUTPUT_ROOT
        ? "standards.agent-skills"
        : "standards.agent-plugins-1.0",
      path,
    }));
  if (rules.some((rule) => rule.targets.claude.enabled)) {
    roots.push({ label: "outputs.rules.claude", path: CLAUDE_RULES_OUTPUT_ROOT });
  }
  for (const target of targetNames()) {
    const enabledPlugins = plugins.filter((plugin) => plugin.targets[target].enabled && outputIncludes(outputs.targetOutputs[target].plugins, plugin.id));
    // A plugin with its own claude bundle root does not occupy the shared
    // plugins root for that target; its root registers separately below.
    const sharedRootPlugins = target === "claude"
      ? enabledPlugins.filter((plugin) => plugin.claudeBundlePath === undefined)
      : enabledPlugins;
    if (sharedRootPlugins.length > 0) {
      roots.push({ label: `outputs.plugins.${target}`, path: outputs.plugins[target] });
    }
    if (target === "claude") {
      roots.push(...pluginBundleOutputRoots(enabledPlugins));
    }
    if (
      projectUseSkills.some(({ pluginId, skillId, status }) => {
        const plugin = plugins.find((candidate) => candidate.id === pluginId);
        // A live skill and its draft share an id and may enable different targets.
        const skill = (plugin?.discoveredSkills ?? plugin?.skills ?? []).find(
          (candidate) => candidate.id === skillId && (candidate.status ?? "live") === status
        );
        return skill !== undefined && skill.targets[target].enabled &&
          outputIncludes(outputs.targetOutputs[target].skills, skill.id);
      }) ||
      standaloneSkills.some((skill) => skill.targets[target].enabled && outputIncludes(outputs.targetOutputs[target].skills, skill.id))
    ) {
      roots.push({ label: `outputs.skills.${target}`, path: outputs.skills[target] });
    }
  }
  return roots.sort((left, right) => compareStrings(left.path, right.path));
}

function outputIncludes(selection: OutputSelection, name: string): boolean {
  if (selection === true) return true;
  if (selection === false) return false;
  return selection.includes(name);
}

function normalizeWorkspacePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function isInsidePath(path: string, root: string): boolean {
  return isPathInside(root, path, { allowEqual: true });
}

function validateStandardProjectionTopology(
  rootPath: string,
  protectedRoots: readonly ProtectedRoot[],
  standardProjections: BuildGraph["standardProjections"],
  plugins: readonly SourcePlugin[]
): void {
  for (const destination of standardProjectionTopology(
    standardProjections,
    plugins.map((plugin) => plugin.id)
  )) {
    validateOutputRootNotInsideProtectedRoots(rootPath, protectedRoots, {
      label: "standards." + destination.standardProfile,
      path: destination.path,
    });
  }
}

function validateProjectRoots(
  rootPath: string,
  protectedRoots: readonly ProtectedRoot[],
  outputRoots: readonly ActiveOutputRoot[],
  rootTargets: BuildGraph["root"]["targets"],
  projectAgents: readonly SourceProjectAgent[],
  projectIslands: readonly SourceIslandFile[]
): void {
  for (const target of targetNames()) {
    const hasProjectAgentOutput = projectAgents.some((agent) => agent.targets[target].enabled);
    const hasProjectIslandOutput = projectIslands.some((island) => island.plugin === undefined && island.target === target);
    if (!hasProjectAgentOutput && !hasProjectIslandOutput) continue;
    const projectRoot = {
      label: `${target}.projectRoot`,
      path: targetProjectRoot(rootTargets, target),
    };
    const absoluteProjectRoot = validateOutputRootNotInsideProtectedRoots(rootPath, protectedRoots, projectRoot);
    const targetProjectAgents = projectAgents.filter((agent) => agent.targets[target].enabled);
    const targetProjectIslands = projectIslands.filter((island) => island.plugin === undefined && island.target === target);
    for (const outputRoot of outputRoots) {
      const absoluteOutputRoot = resolveInside(rootPath, outputRoot.path);
      if (isSameOrInside(absoluteProjectRoot, absoluteOutputRoot)) {
        throw new Error(
          `skillset: ${projectRoot.label} must not overlap active output root ${outputRoot.label} (${outputRoot.path})`
        );
      }
      const overlappingAgent = targetProjectAgents.find((agent) =>
        isSameOrInside(resolveInside(rootPath, projectAgentOutputPath(projectRoot.path, target, agent)), absoluteOutputRoot)
      );
      if (overlappingAgent !== undefined) {
        throw new Error(
          `skillset: ${logicalDiagnosticPath(rootPath, overlappingAgent.sourcePath)} would write inside active output root ${outputRoot.label} (${outputRoot.path})`
        );
      }
      const overlappingIsland = targetProjectIslands.find((island) =>
        isSameOrInside(resolveInside(rootPath, join(projectRoot.path, island.relativePath)), absoluteOutputRoot)
      );
      if (overlappingIsland === undefined) continue;
      throw new Error(
        `skillset: ${logicalDiagnosticPath(rootPath, overlappingIsland.sourcePath)} would write inside active output root ${outputRoot.label} (${outputRoot.path})`
      );
    }
  }
}

function targetProjectRoot(rootTargets: BuildGraph["root"]["targets"], target: TargetName): string {
  return readString(rootTargets[target].options, "projectRoot") ?? defaultProjectRoot(target);
}

function projectAgentOutputPath(projectRoot: string, target: TargetName, agent: SourceProjectAgent): string {
  return join(projectRoot, "agents", `${agent.outputName}.${targetDescriptor(target).projectAgentExtension}`);
}

function defaultProjectRoot(target: TargetName): string {
  return targetDescriptor(target).projectRoot;
}

export function validateOutputRoots(
  rootPath: string,
  protectedRoots: readonly ProtectedRoot[],
  outputRoots: readonly ActiveOutputRoot[]
): void {
  const seen = new Map<string, ActiveOutputRoot>();

  for (const outputRoot of outputRoots) {
    const absoluteOutputRoot = validateOutputRootNotInsideProtectedRoots(rootPath, protectedRoots, outputRoot);

    const existing = seen.get(absoluteOutputRoot);
    if (existing !== undefined) {
      if (canShareOutputRoot(existing, outputRoot)) continue;
      throw new Error(
        `skillset: ${outputRoot.label} reuses output root ${outputRoot.path}; already used by ${existing.label}`
      );
    }
    seen.set(absoluteOutputRoot, outputRoot);
  }

  // A plugin-owned bundle root owns its complete subtree, so it must not nest
  // with any other output root in either direction.
  const bundleRoots = outputRoots.filter((outputRoot) =>
    isPluginBundleRootLabel(outputRoot.label) || outputRoot.label.startsWith("compile.mcp.")
  );
  for (const bundleRoot of bundleRoots) {
    const absoluteBundleRoot = resolveInside(rootPath, bundleRoot.path);
    for (const other of outputRoots) {
      if (other === bundleRoot) continue;
      const absoluteOther = resolveInside(rootPath, other.path);
      if (absoluteBundleRoot === absoluteOther) continue;
      if (other.label === "outputs.plugins.claude" && other.path !== DEFAULT_PLUGIN_OUTPUT_ROOT &&
          isSameOrInside(absoluteBundleRoot, absoluteOther)) continue;
      if (isSameOrInside(absoluteBundleRoot, absoluteOther) || isSameOrInside(absoluteOther, absoluteBundleRoot)) {
        throw new Error(
          `skillset: ${bundleRoot.label} (${bundleRoot.path}) must not overlap output root ${other.label} (${other.path})`
        );
      }
    }
  }
}

function isPluginBundleRootLabel(label: string): boolean {
  return label.startsWith("plugins.") && label.endsWith(".claude.bundle");
}

function canShareOutputRoot(left: ActiveOutputRoot, right: ActiveOutputRoot): boolean {
  const labels = new Set([left.label, right.label]);
  if (left.path === AGENT_SKILLS_OUTPUT_ROOT && right.path === AGENT_SKILLS_OUTPUT_ROOT) {
    return [...labels].every((label) =>
      label === "standards.agent-skills" || label === "outputs.skills.codex"
    );
  }
  if (left.path === DEFAULT_PLUGIN_OUTPUT_ROOT &&
      right.path === DEFAULT_PLUGIN_OUTPUT_ROOT) {
    return [...labels].every((label) =>
      label === "standards.agent-plugins-1.0" || label.startsWith("outputs.plugins.")
    );
  }
  return false;
}

interface ProtectedRoot {
  readonly label: string;
  readonly path: string;
}

function validateOutputRootNotInsideProtectedRoots(
  rootPath: string,
  protectedRoots: readonly ProtectedRoot[],
  outputRoot: ActiveOutputRoot
): string {
  const absoluteOutputRoot = resolveInside(rootPath, outputRoot.path);
  for (const protectedRoot of protectedRoots) {
    if (isSameOrInside(absoluteOutputRoot, protectedRoot.path) ||
        (isPluginBundleRootLabel(outputRoot.label) && pathsOverlap(absoluteOutputRoot.toLowerCase(), protectedRoot.path.toLowerCase()))) {
      throw new Error(
        `skillset: ${outputRoot.label} must not point inside ${protectedRoot.label} ${logicalDiagnosticPath(rootPath, protectedRoot.path)}`
      );
    }
  }
  return absoluteOutputRoot;
}

function isSameOrInside(candidate: string, parent: string): boolean {
  return isPathInside(parent, candidate, { allowEqual: true });
}
