import { isOpaquePluginIsland, isTextIslandFile } from "@skillset/core/internal/native-island-preprocess";
import { mkdtemp, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  diffSkillset,
  isTargetName,
  readCurrentGeneratedLockFromDisk,
  targetNames,
  workspaceChangeFile,
  type SkillsetDiff,
} from "@skillset/core";
import { RETIRED_RULE_KIND, RULE_SOURCE_HASH_DOMAIN } from "@skillset/schema";
import { preprocessProjectAgentText } from "@skillset/core/internal/project-agent-preprocess";
import { compareStrings, logicalDiagnosticPath, resolveInside, toLogicalDiagnosticPath } from "@skillset/core/internal/path";
import { normalizeGeneratedFileMode } from "@skillset/core/internal/generated-file-mode";
import { verifyStoredAgentHashes, type PendingEvidence } from "./agent-hash-compatibility";
import { includesSourceHash, SourceHash } from "./source-hash";
import { gitSafeEnv } from "./git-env";
import { removeTemporaryRootBestEffort } from "./temporary-root";
import {
  formatPreprocessDependency,
  isMarkdownSource,
  preprocessText,
  readPreprocessDependencySync,
} from "@skillset/core/internal/preprocess";
import { readReleaseState } from "@skillset/core/internal/release-state";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import { isEmptySourceGraphError } from "@skillset/core/internal/empty-source-graph";
import { detectWorkspaceSourceDir, loadBuildGraph } from "@skillset/core/internal/resolver";
import {
  historicalRuleSelector,
  isPluginOwnedSelector,
  selectorForPluginCompanion,
  selectorForPluginConfig,
  selectorForPluginFeature,
  selectorForPluginSkill,
  selectorForProjectAgent,
  selectorForRootConfig,
  selectorForRule,
  selectorForStandaloneSkill,
  selectorForTargetNativeIsland,
  sourceUnitSelector,
} from "@skillset/core/internal/source-unit-selector";
import type {
  BuildGraph,
  JsonRecord,
  JsonValue,
  SkillsetOptions,
  SourcePlugin,
  SourcePluginFeature,
  SourceProjectAgent,
  SourceResource,
  SourceRule,
  SourceSkill,
} from "@skillset/core/internal/types";
import { isJsonRecord, parseMarkdown, parseYamlRecord, stringifyJson, stringifyYaml } from "@skillset/core/internal/yaml";
import { CODEX_SKILL_SIDECAR_FILE } from "@skillset/provider-evidence";

export const SOURCE_HASH_SCHEMA = "skillset-source-unit-v3";
const SOURCE_HASH_DOMAIN = "skillset-source-unit-v2";

export type SourceUnitKind =
  | "plugin"
  | "plugin-companion"
  | "plugin-config"
  | "plugin-feature"
  | "plugin-skill"
  | "project-agent"
  | "root-config"
  | "rule"
  | "standalone-skill"
  | "target-native-island";

export interface SourceUnitRegion {
  readonly name: string;
  readonly severityBearing: boolean;
}

export interface SourceUnit {
  readonly hash: string;
  readonly hashSchema: string;
  readonly id: string;
  readonly kind: SourceUnitKind;
  readonly regions: readonly SourceUnitRegion[];
  readonly sourcePath: string;
  readonly sourcePaths: readonly string[];
}

export interface SourceInventory {
  readonly hashSchema: string;
  readonly units: readonly SourceUnit[];
}

export type SourceUnitChangeStatus = "added" | "changed" | "removed";

export interface SourceUnitChange {
  readonly baselineHash?: string;
  readonly baselineRegions?: readonly SourceUnitRegion[];
  readonly currentHash?: string;
  readonly currentRegions?: readonly SourceUnitRegion[];
  readonly id: string;
  readonly kind: SourceUnitKind;
  readonly sourcePath: string;
  readonly status: SourceUnitChangeStatus;
}

export type ChangeBaseline =
  | {
      readonly kind: "git-ref";
      readonly ref: string;
      readonly resolvedRef?: string;
    }
  | {
      readonly hashSchema: string;
      readonly kind: "source-inventory";
      readonly label: string;
    };

export interface ChangeStatusOptions extends SkillsetOptions {
  readonly since?: string;
  readonly staged?: boolean;
}

export interface ChangeStatusReport {
  readonly baseline: ChangeBaseline;
  readonly generatedDrift: SkillsetDiff;
  readonly hashSchema: string;
  readonly sourceChanges: readonly SourceUnitChange[];
  readonly sourceUnits: readonly SourceUnit[];
}

interface BaselineInventory {
  readonly baseline: ChangeBaseline;
  readonly inventory: SourceInventory;
  /** Only persisted scopes may need historical hash comparison. Git snapshots use today's collector. */
  readonly storedHashes?: ReadonlyMap<string, string>;
}

const LEGACY_ROOT_CONFIG_FILE = "config.yaml";
const LEGACY_SOURCE_ROOT_DIR = "src";
const WORKSPACE_SOURCE_DIR = ".skillset";
const ROOT_SOURCE_MANIFEST_FILE = "skillset.yaml";
const LEGACY_BASELINE_SOURCE_MOVES: readonly (readonly [string, string])[] = [
  ["src/instructions", "rules"],
  ["src/rules", "rules"],
  ["src/skills", "skills"],
  ["src/plugins", "plugins"],
  ["src/shared", "shared"],
  ["src/agents", "agents"],
  ["src/hooks", "hooks"],
  ["src/claude", "_claude"],
  ["src/codex", "_codex"],
  ["src/_claude", "_claude"],
  ["src/_codex", "_codex"],
  ["instructions", "rules"],
  ["claude", "_claude"],
  ["codex", "_codex"],
];
const PLUGIN_COMPANION_PATHS = [
  "README.md",
  "commands",
  "agents",
  "hooks",
  ".lsp.json",
  "output-styles",
  "themes",
  "monitors",
  "assets",
  "scripts",
  "src",
  ".app.json",
] as const;
type RelativePathPredicate = (path: string) => boolean;

export async function changeStatus(
  rootPath: string,
  options: ChangeStatusOptions = {},
  pending: readonly PendingEvidence[] = []
): Promise<ChangeStatusReport> {
  const stagedSnapshot = options.staged === true ? await snapshotGitIndex(rootPath) : undefined;
  try {
    const currentRoot = stagedSnapshot ?? rootPath;
    const graph = await loadBuildGraph(currentRoot, options);
    const releaseOptions = withDetectedSourceDir(options, graph);
    const baselineOptions = options.sourceDir === undefined ? options : releaseOptions;
    const current = await sourceInventoryForGraph(graph);
    const baseline = await resolveBaselineInventory(rootPath, baselineOptions, releaseOptions, current);
    await verifyStoredAgentHashes(graph, current.units, baseline.storedHashes, pending, projectAgentHash);
    const generatedDrift = await diffSkillset(currentRoot, releaseOptions);

    return {
      baseline: baseline.baseline,
      generatedDrift,
      hashSchema: SOURCE_HASH_SCHEMA,
      sourceChanges: compareInventories(current, baseline),
      sourceUnits: current.units,
    };
  } finally {
    if (stagedSnapshot !== undefined) await rm(stagedSnapshot, { force: true, recursive: true });
  }
}

export async function collectSourceInventory(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<SourceInventory> {
  const graph = await loadBuildGraph(rootPath, options);
  return sourceInventoryForGraph(graph);
}

export async function detectWorkspaceOptions<T extends SkillsetOptions>(
  rootPath: string,
  options: T
): Promise<T> {
  return { ...options, sourceDir: await detectWorkspaceSourceDir(rootPath, options) };
}

function withDetectedSourceDir<T extends SkillsetOptions>(options: T, graph: BuildGraph): T {
  return { ...options, sourceDir: graph.sourceDir };
}

async function sourceInventoryForGraph(graph: BuildGraph): Promise<SourceInventory> {
  const units: SourceUnit[] = [];
  units.push(await rootConfigUnit(graph));

  for (const skill of graph.standaloneSkills) {
    units.push(await skillUnit(graph, skill, "standalone-skill", selectorForStandaloneSkill(skill.id)));
  }

  for (const rule of graph.rules) {
    units.push(await ruleUnit(graph, rule));
  }

  for (const agent of graph.projectAgents) {
    units.push(await projectAgentUnit(graph, agent));
  }

  for (const island of graph.projectIslands) {
    units.push(await islandUnit(graph, island));
  }

  for (const plugin of graph.plugins) {
    units.push(await fileUnit(
      graph,
      "plugin-config",
      selectorForPluginConfig(plugin.id),
      plugin.configPath,
      await regionsForYaml(plugin.configPath)
    ));

    for (const skill of plugin.skills) {
      units.push(await skillUnit(graph, skill, "plugin-skill", selectorForPluginSkill(plugin.id, skill.id), plugin));
    }

    for (const feature of plugin.features) {
      units.push(await pluginFeatureUnit(graph, plugin, feature));
    }

    for (const companion of await pluginCompanionUnits(graph, plugin)) {
      units.push(companion);
    }
  }

  const unitsWithoutAggregates = [...units];
  for (const plugin of graph.plugins) {
    units.push(pluginAggregateUnit(graph, plugin, unitsWithoutAggregates));
  }

  return {
    hashSchema: SOURCE_HASH_SCHEMA,
    units: [...dedupeUnits(units)].sort((left, right) => compareStrings(left.id, right.id)),
  };
}

async function rootConfigUnit(graph: BuildGraph): Promise<SourceUnit> {
  const configPath = graph.rootConfigPath;
  const manifestPath = graph.rootManifestPath;
  const sourcePaths = sortedUnique([relativePath(graph, configPath), relativePath(graph, manifestPath)]);
  const hash = createSourceHash("root-config");
  hash.update("metadata\0");
  hash.update(stringifyJson({ id: "root-config", sourcePaths: [...sourcePaths] }));
  hash.update("\0config\0");
  await hashPathInto(hash, configPath);
  if (manifestPath !== configPath) {
    hash.update("\0manifest\0");
    await hashPathInto(hash, manifestPath);
  }
  const regions =
    manifestPath === configPath
      ? await regionsForYaml(configPath)
      : mergeRegions([
          ...(await regionsForYaml(configPath)),
          ...(await regionsForYaml(manifestPath)),
        ]);
  return {
    hash: hash.digest(),
    hashSchema: SOURCE_HASH_SCHEMA,
    id: selectorForRootConfig(),
    kind: "root-config",
    regions,
    sourcePath: sourcePaths[0] ?? "",
    sourcePaths,
  };
}

async function fileUnit(
  graph: BuildGraph,
  kind: SourceUnitKind,
  id: string,
  sourcePath: string,
  regions: readonly SourceUnitRegion[] = [],
  hashId: string = id
): Promise<SourceUnit> {
  const sourcePaths = [relativePath(graph, sourcePath)];
  const hash = await hashPath(kind, sourcePath, { id: hashId, sourcePaths });
  return hash.unit({
    hashSchema: SOURCE_HASH_SCHEMA,
    id,
    kind,
    regions,
    sourcePath: sourcePaths[0] ?? "",
    sourcePaths,
  });
}

async function skillUnit(
  graph: BuildGraph,
  skill: SourceSkill,
  kind: "plugin-skill" | "standalone-skill",
  id: string,
  plugin?: SourcePlugin
): Promise<SourceUnit> {
  const sourceDir = dirname(skill.sourcePath);
  const preprocessDependencies = await skillPreprocessDependencies(graph, skill, plugin);
  const sourcePaths = await sourcePathsForSkill(graph, sourceDir, skill.resources, preprocessDependencies);
  const hash = createSourceHash(kind);
  hash.update("id\0");
  hash.update(id);
  hash.update("\0");
  await hashDirectory(hash, sourceDir, isGeneratedEntityChangelogPath, skill);
  await hashResources(hash, skill.resources);
  await hashPreprocessDependencies(hash, graph, preprocessDependencies);
  return hash.unit({
    hashSchema: SOURCE_HASH_SCHEMA,
    id,
    kind,
    regions: regionsForRecord(skill.frontmatter),
    sourcePath: relativePath(graph, skill.sourcePath),
    sourcePaths,
  });
}

async function ruleUnit(graph: BuildGraph, rule: SourceRule): Promise<SourceUnit> {
  const preprocessDependencies = await rulePreprocessDependencies(graph, rule);
  const hash = createSourceHash("rule");
  hash.update("id\0");
  hash.update(rule.id);
  hash.update("\0frontmatter\0");
  hash.update(stringifyJson(rule.frontmatter));
  hash.update("\0body\0");
  hash.update(rule.body);
  hash.update("\0");
  await hashPreprocessDependencies(hash, graph, preprocessDependencies);
  const sourcePath = relativePath(graph, rule.sourcePath);
  return {
    hash: hash.digest(),
    hashSchema: SOURCE_HASH_SCHEMA,
    id: selectorForRule(rule.id),
    kind: "rule",
    regions: regionsForRecord(rule.frontmatter),
    sourcePath,
    sourcePaths: sortedUnique([sourcePath, ...preprocessDependencies]),
  };
}

async function projectAgentHash(
  graph: BuildGraph,
  agent: SourceProjectAgent,
  preprocessDependencies: readonly string[]
): Promise<string> {
  const hash = createSourceHash("project-agent");
  hash.update("name\0");
  hash.update(agent.name);
  hash.update("\0outputName\0");
  hash.update(agent.outputName);
  hash.update("\0frontmatter\0");
  hash.update(stringifyJson(agent.frontmatter));
  hash.update("\0body\0");
  hash.update(agent.body);
  hash.update("\0");
  await hashPreprocessDependencies(hash, graph, preprocessDependencies);
  return hash.digest();
}

async function projectAgentUnit(graph: BuildGraph, agent: SourceProjectAgent): Promise<SourceUnit> {
  const preprocessDependencies = await projectAgentPreprocessDependencies(graph, agent);
  const sourcePath = relativePath(graph, agent.sourcePath);
  return {
    hash: await projectAgentHash(graph, agent, preprocessDependencies),
    hashSchema: SOURCE_HASH_SCHEMA,
    id: selectorForProjectAgent(agent.outputName),
    kind: "project-agent",
    regions: regionsForRecord(agent.frontmatter),
    sourcePath,
    sourcePaths: sortedUnique([sourcePath, ...preprocessDependencies]),
  };
}

async function islandUnit(
  graph: BuildGraph,
  island: BuildGraph["projectIslands"][number]
): Promise<SourceUnit> {
  const preprocessDependencies = await islandPreprocessDependencies(graph, island);
  const owner: "project" | `plugin:${string}` = island.plugin === undefined ? "project" : `plugin:${island.plugin}`;
  const id = selectorForTargetNativeIsland(island.target, owner, island.relativePath);
  const hash = createSourceHash("target-native-island");
  if (isOpaquePluginIsland(graph, island)) hash.update("preprocess-disabled\0");
  hash.update("id\0");
  hash.update(id);
  hash.update("\0target\0");
  hash.update(island.target);
  hash.update("\0plugin\0");
  hash.update(island.plugin ?? "");
  hash.update("\0relativePath\0");
  hash.update(island.relativePath);
  hash.update("\0content\0");
  hashExecutableMode(hash, (await stat(island.sourcePath)).mode);
  hash.update(await readFile(island.sourcePath));
  hash.update("\0");
  await hashPreprocessDependencies(hash, graph, preprocessDependencies);
  const sourcePath = relativePath(graph, island.sourcePath);
  return {
    hash: hash.digest(),
    hashSchema: SOURCE_HASH_SCHEMA,
    id,
    kind: "target-native-island",
    regions: [{ name: "target-native", severityBearing: true }],
    sourcePath,
    sourcePaths: sortedUnique([sourcePath, ...preprocessDependencies]),
  };
}

async function pluginFeatureUnit(
  graph: BuildGraph,
  plugin: SourcePlugin,
  feature: SourcePluginFeature
): Promise<SourceUnit> {
  const id = selectorForPluginFeature(plugin.id, feature.key);
  const sourcePaths = await sourcePathsForPath(graph, feature.sourcePath);
  const hash = createSourceHash("plugin-feature");
  hash.update("id\0");
  hash.update(id);
  hash.update("\0key\0");
  hash.update(feature.key);
  hash.update("\0origin\0");
  hash.update(feature.origin);
  hash.update("\0sourcePointer\0");
  hash.update(feature.sourcePointer ?? "");
  hash.update("\0targetPath\0");
  hash.update(feature.targetPath);
  hash.update("\0source\0");
  await hashPathInto(hash, feature.sourcePath);
  return hash.unit({
    hashSchema: SOURCE_HASH_SCHEMA,
    id,
    kind: "plugin-feature",
    regions: [{ name: feature.key, severityBearing: true }],
    sourcePath: sourcePaths[0] ?? relativePath(graph, feature.sourcePath),
    sourcePaths,
  });
}

async function pluginCompanionUnits(
  graph: BuildGraph,
  plugin: SourcePlugin
): Promise<readonly SourceUnit[]> {
  const featureSourcePaths = new Set(plugin.features.map((feature) => feature.sourcePath));
  const units: SourceUnit[] = [];
  for (const companionPath of PLUGIN_COMPANION_PATHS) {
    const sourcePath = join(plugin.path, companionPath);
    if (featureSourcePaths.has(sourcePath) || !(await exists(sourcePath))) continue;
    units.push(
      await fileUnit(
        graph,
        "plugin-companion",
        selectorForPluginCompanion(plugin.id, companionPath),
        sourcePath,
        companionRegions(companionPath)
      )
    );
  }
  return units;
}

function pluginAggregateUnit(
  graph: BuildGraph,
  plugin: SourcePlugin,
  units: readonly SourceUnit[]
): SourceUnit {
  const childUnits = units
    .filter((unit) => isPluginOwnedSelector(unit.id, plugin.id))
    .sort((left, right) => compareStrings(left.id, right.id));
  const hash = createSourceHash("plugin");
  hash.update("id\0");
  hash.update(plugin.id);
  hash.update("\0metadata\0");
  hash.update(stringifyJson(plugin.metadata));
  hash.update("\0targets\0");
  hash.update(stringifyJson(pluginTargetOptionsForSourceHash(plugin)));
  hash.update("\0children\0");
  for (const child of childUnits) {
    hash.update(child.id);
    hash.update("\0");
    hash.child(child);
    hash.update("\0");
  }
  const sourcePaths = sortedUnique([
    relativePath(graph, plugin.configPath),
    ...childUnits.flatMap((unit) => unit.sourcePaths),
  ]);
  return hash.unit({
    hashSchema: SOURCE_HASH_SCHEMA,
    id: `plugin:${plugin.id}`,
    kind: "plugin",
    regions: regionsForRecord(plugin.metadata),
    sourcePath: relativePath(graph, plugin.configPath),
    sourcePaths,
  });
}

const PRE_CURSOR_PLUGIN_HASH_TARGET_COUNT = 2;

export function pluginTargetOptionsForSourceHash(
  plugin: Pick<SourcePlugin, "targets">
): JsonRecord {
  return Object.fromEntries(
    targetNames().flatMap((target, index) => {
      const options = plugin.targets[target].options;
      // Preserve v2 hashes for configs whose only additional-target options are empty.
      return index < PRE_CURSOR_PLUGIN_HASH_TARGET_COUNT || Object.keys(options).length > 0
        ? [[target, options]]
        : [];
    })
  );
}

async function sourcePathsForSkill(
  graph: BuildGraph,
  sourceDir: string,
  resources: readonly SourceResource[],
  preprocessDependencies: readonly string[]
): Promise<readonly string[]> {
  return sortedUnique([
    ...(await sourcePathsForPath(graph, sourceDir, isGeneratedEntityChangelogPath)),
    ...resources.flatMap((resource) => [
      relativePath(graph, resource.sourcePath),
    ]),
    ...preprocessDependencies,
  ]);
}

async function sourcePathsForPath(
  graph: BuildGraph,
  sourcePath: string,
  shouldSkip?: RelativePathPredicate
): Promise<readonly string[]> {
  const stats = await stat(sourcePath);
  if (stats.isFile()) return [relativePath(graph, sourcePath)];
  return (await collectFiles(sourcePath))
    .filter((file) => !shouldSkip?.(logicalDiagnosticPath(sourcePath, file)))
    .map((file) => relativePath(graph, file))
    .sort(compareStrings);
}

async function hashPath(
  kind: SourceUnitKind,
  sourcePath: string,
  metadata: JsonRecord
): Promise<SourceHash> {
  const hash = createSourceHash(kind);
  hash.update("metadata\0");
  hash.update(stringifyJson(metadata));
  hash.update("\0source\0");
  await hashPathInto(hash, sourcePath);
  return hash;
}

async function hashPathInto(hash: SourceHash, sourcePath: string): Promise<void> {
  const stats = await stat(sourcePath);
  if (stats.isFile()) {
    hash.update("file\0");
    hashExecutableMode(hash, stats.mode);
    hash.update(await readFile(sourcePath));
    hash.update("\0");
    return;
  }

  await hashDirectory(hash, sourcePath);
}

async function hashDirectory(
  hash: SourceHash,
  sourceDir: string,
  shouldSkip?: RelativePathPredicate,
  skill?: SourceSkill
): Promise<void> {
  const files = (await collectFiles(sourceDir))
    .map((path) => ({ path, key: logicalDiagnosticPath(sourceDir, path) }))
    .filter(({ key }) => !shouldSkip?.(key));
  await hash.directory(files, async (file) => ({
    executable: normalizeGeneratedFileMode((await stat(file)).mode) === 0o755,
    bytes: file === skill?.sourcePath && skill.semanticSourceContent !== undefined
      ? skill.semanticSourceContent : await readFile(file),
  }));
}

function isGeneratedEntityChangelogPath(path: string): boolean {
  return path === "CHANGELOG.md";
}

async function hashResources(
  hash: SourceHash,
  resources: readonly SourceResource[]
): Promise<void> {
  for (const resource of [...resources].sort((left, right) => compareStrings(left.targetPath, right.targetPath))) {
    hash.update("resource\0");
    hash.update(resource.from);
    hash.update("\0");
    hash.update(resource.targetPath);
    hash.update("\0");
    await hashPathInto(hash, resource.sourcePath);
    hash.update("\0");
  }
}

async function hashPreprocessDependencies(
  hash: SourceHash,
  graph: BuildGraph,
  dependencies: readonly string[]
): Promise<void> {
  for (const dependency of [...dependencies].sort(compareStrings)) {
    hash.update("preprocess\0");
    hash.update(dependency);
    hash.update("\0");
    hash.update(readPreprocessDependencySync(graph.rootPath, dependency));
    hash.update("\0");
  }
}

async function skillPreprocessDependencies(
  graph: BuildGraph,
  skill: SourceSkill,
  plugin?: SourcePlugin
): Promise<readonly string[]> {
  const dependencies = new Set<string>();
  const context = {
    frontmatter: skill.frontmatter,
    preprocessDependencies: dependencies,
    rootPath: graph.rootPath,
    sourcePath: skill.sourcePath,
    sourceRoot: graph.sourceRoot,
    ...(plugin === undefined ? {} : { pluginPath: plugin.path }),
  };
  await preprocessText(skill.body, context);

  const sourceOpenAiPath = join(dirname(skill.sourcePath), CODEX_SKILL_SIDECAR_FILE);
  if (await exists(sourceOpenAiPath)) {
    await preprocessText(await readFile(sourceOpenAiPath, "utf8"), {
      ...context,
      sourcePath: sourceOpenAiPath,
    });
  }

  return formattedPreprocessDependencies(graph, dependencies);
}

async function rulePreprocessDependencies(
  graph: BuildGraph,
  rule: SourceRule
): Promise<readonly string[]> {
  if (graph.root.workspace.nativeAgents === true && rule.rootFrontPage) return [];
  const dependencies = new Set<string>();
  await preprocessText(rule.body, {
    frontmatter: rule.frontmatter,
    preprocessDependencies: dependencies,
    rootPath: graph.rootPath,
    sourcePath: rule.sourcePath,
    sourceRoot: graph.sourceRoot,
    variables: {
      "skillset.output_dir": ".",
      "skillset.repo_root": ".",
      "skillset.source_rule": relativePath(graph, rule.sourcePath),
    },
  });
  return formattedPreprocessDependencies(graph, dependencies);
}

async function projectAgentPreprocessDependencies(
  graph: BuildGraph,
  agent: SourceProjectAgent
): Promise<readonly string[]> {
  const dependencies = new Set<string>();
  for (const target of targetNames()) {
    if (!agent.targets[target].enabled) continue;
    await preprocessProjectAgentText(agent, target, {
      preprocessDependencies: dependencies,
      rootPath: graph.rootPath,
      sourceRoot: graph.sourceRoot,
    });
  }

  return formattedPreprocessDependencies(graph, dependencies);
}

async function islandPreprocessDependencies(
  graph: BuildGraph,
  island: BuildGraph["projectIslands"][number]
): Promise<readonly string[]> {
  if (!isTextIslandFile(island.relativePath) || isOpaquePluginIsland(graph, island)) return [];

  const dependencies = new Set<string>();
  const source = await readFile(island.sourcePath, "utf8");
  if (isMarkdownSource(island.relativePath)) {
    const parsed = parseMarkdown(source, island.sourcePath);
    await preprocessText(parsed.body, {
      frontmatter: parsed.frontmatter,
      preprocessDependencies: dependencies,
      rootPath: graph.rootPath,
      sourcePath: island.sourcePath,
      sourceRoot: graph.sourceRoot,
    });
  } else {
    await preprocessText(source, {
      frontmatter: {},
      preprocessDependencies: dependencies,
      rootPath: graph.rootPath,
      sourcePath: island.sourcePath,
      sourceRoot: graph.sourceRoot,
    });
  }

  return formattedPreprocessDependencies(graph, dependencies);
}

function formattedPreprocessDependencies(
  graph: BuildGraph,
  dependencies: ReadonlySet<string>
): readonly string[] {
  return [...dependencies]
    .map((dependency) => formatPreprocessDependency(graph.rootPath, dependency))
    .sort(compareStrings);
}

async function collectFiles(root: string): Promise<readonly string[]> {
  const entries = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: root, dot: true, onlyFiles: true }));
  return entries
    .map((entry) => toLogicalDiagnosticPath(entry))
    .filter((entry) => !entry.split("/").some((part) => part === ".DS_Store"))
    .sort(compareStrings)
    .map((entry) => join(root, entry));
}

function createSourceHash(kind: SourceUnitKind): SourceHash {
  const hash = new SourceHash();
  // v3 is byte-compatible with v2 for non-executable files so existing
  // baselines migrate without false source changes. Executable intent adds a
  // new domain marker below and therefore cannot remain invisible.
  hash.update(SOURCE_HASH_DOMAIN);
  hash.update("\0");
  // Rules keep their pre-ADR-0039 domain so recorded baselines stay valid.
  hash.update(kind === "rule" ? RULE_SOURCE_HASH_DOMAIN : kind);
  hash.update("\0");
  return hash;
}

function hashExecutableMode(hash: SourceHash, mode: number): void {
  hash.executable(normalizeGeneratedFileMode(mode) === 0o755);
}

function dedupeUnits(units: readonly SourceUnit[]): readonly SourceUnit[] {
  const seen = new Map<string, SourceUnit>();
  for (const unit of units) {
    const existing = seen.get(unit.id);
    if (existing !== undefined) {
      throw new Error(
        `skillset: duplicate source unit ${unit.id} from ${existing.sourcePath} and ${unit.sourcePath}`
      );
    }
    seen.set(unit.id, unit);
  }
  return [...seen.values()];
}

function compareInventories(
  current: SourceInventory,
  { inventory: baseline, storedHashes }: BaselineInventory
): readonly SourceUnitChange[] {
  const currentById = new Map(current.units.map((unit) => [unit.id, unit]));
  const baselineById = new Map(baseline.units.map((unit) => [unit.id, unit]));
  const changes: SourceUnitChange[] = [];

  for (const unit of current.units) {
    const previous = baselineById.get(unit.id);
    if (previous === undefined) {
      changes.push({
        currentHash: unit.hash,
        currentRegions: unit.regions,
        id: unit.id,
        kind: unit.kind,
        sourcePath: unit.sourcePath,
        status: "added",
      });
      continue;
    }
    if (previous.hash === unit.hash) continue;
    if (storedHashes?.get(unit.id) === previous.hash && includesSourceHash([previous.hash], unit.hash, unit)) continue;
    changes.push({
      baselineHash: previous.hash,
      baselineRegions: previous.regions,
      currentHash: unit.hash,
      currentRegions: unit.regions,
      id: unit.id,
      kind: unit.kind,
      sourcePath: unit.sourcePath,
      status: "changed",
    });
  }

  for (const unit of baseline.units) {
    if (currentById.has(unit.id)) continue;
    changes.push({
      baselineHash: unit.hash,
      baselineRegions: unit.regions,
      id: unit.id,
      kind: unit.kind,
      sourcePath: unit.sourcePath,
      status: "removed",
    });
  }

  return changes.sort((left, right) => compareStrings(left.id, right.id));
}

async function resolveBaselineInventory(
  rootPath: string,
  baselineOptions: ChangeStatusOptions,
  releaseOptions: ChangeStatusOptions,
  current: SourceInventory
): Promise<BaselineInventory> {
  if (baselineOptions.since !== undefined) {
    return inventoryFromGitRef(rootPath, baselineOptions.since, baselineOptions);
  }
  if (baselineOptions.staged === true) {
    return inventoryFromGitRef(rootPath, "HEAD", baselineOptions);
  }

  const fallback = await fallbackBaselineInventory(rootPath, baselineOptions);
  const releaseInventory = await sourceInventoryFromReleaseState(rootPath, releaseOptions, fallback, current);
  if (releaseInventory !== undefined) return releaseInventory;
  return fallback;
}

async function fallbackBaselineInventory(
  rootPath: string,
  options: ChangeStatusOptions
): Promise<BaselineInventory> {
  const lockInventory = await sourceInventoryFromLock(rootPath, options);
  if (lockInventory !== undefined) return lockInventory;
  const mergeBase = await defaultMergeBase(rootPath);
  return inventoryFromGitRef(rootPath, mergeBase, options, { allowPreAdoption: true });
}

async function inventoryFromGitRef(
  rootPath: string,
  ref: string,
  options: SkillsetOptions,
  behavior: { readonly allowPreAdoption?: true } = {}
): Promise<BaselineInventory> {
  const resolvedRef = await gitRevParse(rootPath, ref);
  if (resolvedRef === undefined) throw new Error(`skillset: unknown Git ref ${ref}`);
  const snapshotPath = await snapshotGitCommit(rootPath, resolvedRef);
  try {
    const inventory =
      behavior.allowPreAdoption === true && (await snapshotPredatesAdoption(snapshotPath, options))
        ? { hashSchema: SOURCE_HASH_SCHEMA, units: [] }
        : await collectGitSnapshotInventory(snapshotPath, options);
    return {
      baseline: { kind: "git-ref", ref, resolvedRef },
      inventory,
    };
  } finally {
    await rm(snapshotPath, { force: true, recursive: true });
  }
}

/**
 * An implicit Git baseline may come from a trunk commit made before the
 * repository adopted Skillset. Such a snapshot has no workspace config and no
 * source root, so it contributes an empty inventory that seeded release state
 * can still overlay. A snapshot with any Skillset workspace still parses
 * normally and keeps its errors.
 */
async function snapshotPredatesAdoption(snapshotPath: string, options: SkillsetOptions): Promise<boolean> {
  const markers = [
    ROOT_SOURCE_MANIFEST_FILE,
    WORKSPACE_SOURCE_DIR,
    "skillset",
    ...(options.sourceDir === undefined ? [] : [options.sourceDir]),
  ];
  for (const marker of markers) {
    if (await exists(join(snapshotPath, marker))) return false;
  }
  return true;
}

async function collectGitSnapshotInventory(
  snapshotPath: string,
  options: SkillsetOptions
): Promise<SourceInventory> {
  try {
    await normalizeLegacyBaselineSnapshot(snapshotPath, options);
    await stripRetiredBaselineTests(snapshotPath, options);
    return await collectSourceInventory(snapshotPath, options);
  } catch (error) {
    if (options.sourceDir === undefined || !canRetryBaselineWithDetectedLayout(error)) throw error;
    const autoOptions = withoutSourceDir(options);
    await normalizeLegacyBaselineSnapshot(snapshotPath, autoOptions);
    await stripRetiredBaselineTests(snapshotPath, autoOptions);
    return collectSourceInventory(snapshotPath, autoOptions);
  }
}

function withoutSourceDir<T extends SkillsetOptions>(options: T): T {
  const { sourceDir: _sourceDir, ...rest } = options;
  return rest as T;
}

function canRetryBaselineWithDetectedLayout(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return true;
  return isEmptySourceGraphError(error);
}

// Git preserves symlinks in the archive. Check paths used by migration before
// probing them, including dangling links that stat would treat as absent.
const baselinePathExists = async (snapshotPath: string, path: string): Promise<boolean> => {
  await prepareRepositoryMutationPath(snapshotPath, path, { createParents: false });
  return exists(path);
};

async function normalizeLegacyBaselineSnapshot(
  snapshotPath: string,
  options: SkillsetOptions
): Promise<void> {
  const sourceDir = options.sourceDir ?? WORKSPACE_SOURCE_DIR;
  if (sourceDir !== WORKSPACE_SOURCE_DIR) return;

  const skillsetPath = join(snapshotPath, sourceDir);
  await moveLegacyBaselinePath(snapshotPath, join(snapshotPath, "skillset"), skillsetPath);
  if (!(await baselinePathExists(snapshotPath, skillsetPath))) return;

  for (const [from, to] of LEGACY_BASELINE_SOURCE_MOVES) {
    await moveLegacyBaselinePath(snapshotPath, join(skillsetPath, from), join(skillsetPath, to));
  }
  await moveLegacyBaselinePluginProviderDirs(snapshotPath, join(skillsetPath, "plugins"));
  await writeCanonicalBaselineRootConfig(snapshotPath, skillsetPath);
  await removeEmptyDirectory(snapshotPath, join(skillsetPath, LEGACY_SOURCE_ROOT_DIR));
}

async function moveLegacyBaselinePluginProviderDirs(snapshotPath: string, pluginsPath: string): Promise<void> {
  if (!(await baselinePathExists(snapshotPath, pluginsPath))) return;
  const entries = await readdir(pluginsPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginPath = join(pluginsPath, entry.name);
    await moveLegacyBaselinePath(
      snapshotPath,
      join(pluginPath, LEGACY_ROOT_CONFIG_FILE),
      join(pluginPath, ROOT_SOURCE_MANIFEST_FILE)
    );
    await moveLegacyBaselinePath(snapshotPath, join(pluginPath, "claude"), join(pluginPath, "_claude"));
    await moveLegacyBaselinePath(snapshotPath, join(pluginPath, "codex"), join(pluginPath, "_codex"));
  }
}

async function writeCanonicalBaselineRootConfig(snapshotPath: string, skillsetPath: string): Promise<void> {
  const rootConfigPath = join(snapshotPath, ROOT_SOURCE_MANIFEST_FILE);
  let canonical = await readYamlRecordIfExists(snapshotPath, rootConfigPath) ?? {};
  const legacyConfigPaths = [
    join(skillsetPath, LEGACY_SOURCE_ROOT_DIR, ROOT_SOURCE_MANIFEST_FILE),
    join(skillsetPath, ROOT_SOURCE_MANIFEST_FILE),
    join(skillsetPath, LEGACY_ROOT_CONFIG_FILE),
  ];

  let changed = false;
  for (const legacyConfigPath of legacyConfigPaths) {
    const legacyConfig = await readYamlRecordIfExists(snapshotPath, legacyConfigPath);
    if (legacyConfig === undefined) continue;
    canonical = mergeMissingConfigKeys(canonical, legacyConfig);
    await rm(legacyConfigPath, { force: true });
    changed = true;
  }

  if (changed) {
    await writeFile(rootConfigPath, stringifyYaml(canonical), "utf8");
  }
}

async function readYamlRecordIfExists(snapshotPath: string, path: string): Promise<JsonRecord | undefined> {
  if (!(await baselinePathExists(snapshotPath, path))) return undefined;
  return parseYamlRecord(await readFile(path, "utf8"), path);
}

function mergeMissingConfigKeys(canonical: JsonRecord, legacyConfig: JsonRecord): JsonRecord {
  const merged: Record<string, JsonValue> = {};
  for (const key of Object.keys(canonical)) {
    const value = canonical[key];
    if (value !== undefined) merged[key] = value;
  }
  for (const key of Object.keys(legacyConfig)) {
    if (key in merged) continue;
    const value = legacyConfig[key];
    if (value === undefined) continue;
    merged[key] = value;
  }
  return merged;
}

async function stripRetiredBaselineTests(
  snapshotPath: string,
  options: SkillsetOptions
): Promise<void> {
  const source = join(snapshotPath, options.sourceDir ?? WORKSPACE_SOURCE_DIR);
  await stripRetiredTestsKey(snapshotPath, join(snapshotPath, ROOT_SOURCE_MANIFEST_FILE));
  await stripRetiredTestsKey(snapshotPath, join(source, ROOT_SOURCE_MANIFEST_FILE));
  await stripRetiredTestsKey(snapshotPath, join(source, LEGACY_SOURCE_ROOT_DIR, ROOT_SOURCE_MANIFEST_FILE));
  await stripRetiredTestsKey(snapshotPath, join(source, LEGACY_ROOT_CONFIG_FILE));
}

async function removeEmptyDirectory(snapshotPath: string, path: string): Promise<void> {
  if (!(await baselinePathExists(snapshotPath, path))) return;
  const entries = await readdir(path);
  if (entries.length > 0) return;
  await rmdir(path);
}

async function stripRetiredTestsKey(snapshotPath: string, configPath: string): Promise<void> {
  const config = await readYamlRecordIfExists(snapshotPath, configPath);
  if (config?.tests === undefined) return;
  const { tests: _tests, ...rest } = config;
  await writeFile(configPath, stringifyYaml(rest), "utf8");
}

/**
 * Moves one legacy baseline path onto its canonical snapshot location.
 *
 * Git-ref normalization owns a disposable snapshot, not a shared namespace,
 * so this walk keeps ordinary rename and merges into an existing destination
 * directory. It does not adopt the host no-replace primitive: no outside or
 * competing Skillset process publishes into the snapshot, and a file already
 * occupying the canonical path still fails closed.
 */
export async function moveLegacyBaselinePath(snapshotPath: string, from: string, to: string): Promise<void> {
  if (!(await baselinePathExists(snapshotPath, from))) return;
  await prepareRepositoryMutationPath(snapshotPath, to);
  if (await exists(to)) {
    const [fromStat, toStat] = await Promise.all([stat(from), stat(to)]);
    if (!fromStat.isDirectory() || !toStat.isDirectory()) {
      throw new Error(`skillset: cannot normalize baseline because ${to} already exists`);
    }
    const entries = await readdir(from, { withFileTypes: true });
    for (const entry of entries) {
      await moveLegacyBaselinePath(snapshotPath, join(from, entry.name), join(to, entry.name));
    }
    await rmdir(from);
    return;
  }
  await rename(from, to);
}

async function sourceInventoryFromReleaseState(
  rootPath: string,
  options: SkillsetOptions,
  fallback: BaselineInventory,
  current: SourceInventory
): Promise<BaselineInventory | undefined> {
  const state = await readReleaseState(rootPath, options);
  const releaseScopes = Object.entries(state.scopes).filter(([, scope]) => scope.sourceHash !== undefined || scope.removed === true);
  if (releaseScopes.length === 0) return undefined;

  const storedHashes = new Map(fallback.storedHashes);
  const fallbackUnits = new Map(fallback.inventory.units.map((unit) => [unit.id, unit]));
  const currentUnits = new Map(current.units.map((unit) => [unit.id, unit]));
  const units = new Map(fallbackUnits);
  for (const [id, scope] of releaseScopes) {
    const selector = sourceUnitSelector(id);
    if (scope.removed === true) {
      units.delete(selector);
      storedHashes.delete(selector);
      continue;
    }
    const template = currentUnits.get(selector) ?? fallbackUnits.get(selector) ?? inferredReleaseUnit(selector, scope.sourceHash ?? "");
    if (scope.sourceHash !== undefined) storedHashes.set(selector, scope.sourceHash);
    units.set(selector, {
      ...template,
      hash: scope.sourceHash ?? template.hash,
      hashSchema: SOURCE_HASH_SCHEMA,
    });
  }

  return {
    storedHashes,
    baseline: { hashSchema: SOURCE_HASH_SCHEMA, kind: "source-inventory", label: releaseStateRelativePath(options) },
    inventory: {
      hashSchema: SOURCE_HASH_SCHEMA,
      units: [...units.values()].sort((left, right) => compareStrings(left.id, right.id)),
    },
  };
}

function releaseStateRelativePath(options: SkillsetOptions): string {
  return workspaceChangeFile(options.sourceDir, "state.json");
}

function inferredReleaseUnit(id: string, hash: string): SourceUnit {
  const kind = kindForSourceUnitId(id);
  return {
    hash,
    hashSchema: SOURCE_HASH_SCHEMA,
    id,
    kind,
    regions: [],
    sourcePath: id,
    sourcePaths: [id],
  };
}

function kindForSourceUnitId(id: string): SourceUnitKind {
  const selector = sourceUnitSelector(id);
  if (selector === "config:root") return "root-config";
  if (selector.startsWith("rule:")) return "rule";
  if (selector.startsWith("plugin:")) return "plugin";
  if (selector.startsWith("agent:")) return "project-agent";
  if (selector.startsWith("skill:")) return "standalone-skill";
  if (/^plugin\.[^.]+\.companion:/.test(selector)) return "plugin-companion";
  if (/^plugin\.[^.]+\.config:/.test(selector)) return "plugin-config";
  if (/^plugin\.[^.]+\.feature:/.test(selector)) return "plugin-feature";
  if (/^plugin\.[^.]+\.skill:/.test(selector)) return "plugin-skill";
  const projectTarget = selector.match(/^([^.]+)\.[^.]+:/)?.[1];
  const pluginTarget = selector.match(/^plugin\.[^.]+\.([^.]+)\.[^.]+:/)?.[1];
  if (isTargetName(projectTarget) || isTargetName(pluginTarget)) return "target-native-island";
  return "root-config";
}

export async function sourceInventoryFromLock(
  rootPath: string,
  _options: SkillsetOptions
): Promise<BaselineInventory | undefined> {
  const read = await readCurrentGeneratedLockFromDisk(
    resolveInside(rootPath, "skillset.lock"),
    { logicalPath: "skillset.lock", missing: "absent" }
  );
  if (read.kind === "absent") return undefined;
  const parsed = read.lock;
  const sourceInventory = parsed.sourceInventory;
  if (sourceInventory === undefined) return undefined;

  const units: SourceUnit[] = [];
  for (const rawUnit of sourceInventory.units) {
    // Locks written before ADR-0039 record rule units under the retired kind and selector.
    const kind = rawUnit.kind === RETIRED_RULE_KIND ? "rule" : rawUnit.kind;
    if (!isSourceUnitKind(kind)) {
      throw new Error(
        `skillset: workspace lock skillset.lock sourceInventory unit ${rawUnit.id} has invalid kind ${rawUnit.kind}`
      );
    }
    const selector = historicalRuleSelector(rawUnit.id) ?? sourceUnitSelector(rawUnit.id);
    units.push({
      hash: rawUnit.hash,
      hashSchema: sourceInventory.hashSchema,
      id: selector,
      kind: kindForSourceUnitId(selector),
      regions: [],
      sourcePath: rawUnit.sourcePath,
      sourcePaths: [rawUnit.sourcePath],
    });
  }
  if (units.length === 0) return undefined;
  return {
    baseline: {
      hashSchema: sourceInventory.hashSchema,
      kind: "source-inventory",
      label: "skillset.lock",
    },
    inventory: { hashSchema: sourceInventory.hashSchema, units },
    storedHashes: new Map(units.map(unit => [unit.id, unit.hash])),
  };
}

async function snapshotGitCommit(rootPath: string, commit: string): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), "skillset-ref-"));
  try {
    const tarPath = join(tempRoot, "snapshot.tar");
    await runCommand(["git", "-C", rootPath, "archive", "--format=tar", "--output", tarPath, commit], rootPath);
    await runCommand(["tar", "-xf", tarPath, "-C", tempRoot], rootPath);
    await rm(tarPath, { force: true });
    return tempRoot;
  } catch (error) {
    await removeTemporaryRootBestEffort(tempRoot);
    throw error;
  }
}

export async function snapshotGitIndex(rootPath: string): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), "skillset-index-"));
  try {
    await runCommand(["git", "-C", rootPath, "checkout-index", "--all", `--prefix=${tempRoot}/`], rootPath);
    return tempRoot;
  } catch (error) {
    await removeTemporaryRootBestEffort(tempRoot);
    throw error;
  }
}

async function defaultMergeBase(rootPath: string): Promise<string> {
  for (const candidate of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/heads/main"]) {
    const mergeBase = await runCommand(
      ["git", "-C", rootPath, "merge-base", "HEAD", candidate],
      rootPath,
      { allowFailure: true }
    );
    if (mergeBase !== undefined && mergeBase.trim().length > 0) return mergeBase.trim();
  }
  const head = await gitRevParse(rootPath, "HEAD");
  if (head !== undefined) return head;
  throw new Error("skillset: could not resolve a change status baseline; pass --since <ref>");
}

async function gitRevParse(rootPath: string, ref: string): Promise<string | undefined> {
  // No Git revision starts with a dash, so such a value is never passed on.
  if (ref.startsWith("-")) return undefined;
  // Peel in a second step: a suffix on `:/text` would become part of the search.
  const object = await gitVerifyRevision(rootPath, ref);
  return object === undefined ? undefined : gitVerifyRevision(rootPath, `${object}^{commit}`);
}

/** The object ID a revision names. An exclusion such as `^HEAD` names none. */
async function gitVerifyRevision(rootPath: string, revision: string): Promise<string | undefined> {
  const resolved = await runCommand(
    ["git", "-C", rootPath, "rev-parse", "--verify", revision],
    rootPath,
    { allowFailure: true }
  );
  const id = resolved?.trim();
  return id === undefined || id.startsWith("^") ? undefined : id;
}

async function runCommand(
  cmd: readonly string[],
  cwd: string,
  options: { readonly allowFailure?: boolean } = {}
): Promise<string | undefined> {
  const proc = Bun.spawn({
    cmd: [...cmd],
    cwd,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode === 0) return stdout;
  if (options.allowFailure === true) return undefined;
  throw new Error(`skillset: command failed: ${cmd.join(" ")}\n${stderr.trim()}`);
}

async function regionsForYaml(sourcePath: string): Promise<readonly SourceUnitRegion[]> {
  try {
    return regionsForRecord(parseYamlRecord(await readFile(sourcePath, "utf8"), sourcePath));
  } catch {
    return [];
  }
}

function regionsForRecord(record: JsonRecord): readonly SourceUnitRegion[] {
  const regions: SourceUnitRegion[] = [];
  if (record.supports !== undefined) regions.push({ name: "supports", severityBearing: false });
  if (record.dependencies !== undefined) regions.push({ name: "dependencies", severityBearing: true });
  if (record.allowed_tools !== undefined || record.tools !== undefined) {
    regions.push({ name: "tools", severityBearing: true });
  }
  if (record.mcp !== undefined) regions.push({ name: "mcp", severityBearing: true });
  if (record.bin !== undefined) regions.push({ name: "bin", severityBearing: true });
  if (record.hooks !== undefined) regions.push({ name: "hooks", severityBearing: true });
  return regions.sort((left, right) => compareStrings(left.name, right.name));
}

function mergeRegions(regions: readonly SourceUnitRegion[]): readonly SourceUnitRegion[] {
  const byName = new Map<string, SourceUnitRegion>();
  for (const region of regions) {
    const existing = byName.get(region.name);
    byName.set(region.name, {
      name: region.name,
      severityBearing: region.severityBearing || existing?.severityBearing === true,
    });
  }
  return [...byName.values()].sort((left, right) => compareStrings(left.name, right.name));
}

function companionRegions(path: string): readonly SourceUnitRegion[] {
  if (path === "hooks") return [{ name: "hooks", severityBearing: true }];
  if (path === ".app.json") return [{ name: "apps", severityBearing: true }];
  if (path === "commands") return [{ name: "commands", severityBearing: true }];
  if (path === "agents") return [{ name: "agents", severityBearing: true }];
  if (path === "scripts" || path === "src") return [{ name: path, severityBearing: true }];
  return [{ name: "target-native", severityBearing: true }];
}

function isSourceUnitKind(value: string | undefined): value is SourceUnitKind {
  return (
    value === "plugin" ||
    value === "plugin-companion" ||
    value === "plugin-config" ||
    value === "plugin-feature" ||
    value === "plugin-skill" ||
    value === "project-agent" ||
    value === "root-config" ||
    value === "rule" ||
    value === "standalone-skill" ||
    value === "target-native-island"
  );
}

function relativePath(graph: BuildGraph, path: string): string {
  return logicalDiagnosticPath(graph.rootPath, path);
}

function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareStrings);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}
