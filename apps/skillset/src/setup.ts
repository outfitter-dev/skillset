import { formatterIgnoreSuggestions, type FormatterIgnoreSuggestion } from "./formatter-ignore-suggestions";
import { inspectAdoptionPluginPackages } from "@skillset/core/internal/adoption-managed-plugins";
import type { PluginCoalescingDecision } from "@skillset/schema";
import { applyWorkspaceTransaction } from "@skillset/core/internal/workspace-transaction";
import { readCurrentGeneratedLockFromDisk, WORKSPACE_LOCK_LOGICAL_PATH } from "@skillset/core/internal/generated-lock-read";
import { hasGeneratedInstructionMarker, readWorkspaceOutputOwnership, resolveNativeRootRuleSource } from "@skillset/core/internal/native-root-rules";
import { readSkillsetWorkspaceConfig } from "@skillset/core/internal/xdg";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

import { defineRenderResult, type SkillsetRenderResult } from "@skillset/core";
import { schemaUri } from "@skillset/schema";

import { seedReleaseBaselines, type ReleaseBaselineEntry } from "./adoption";
import { CI_WORKFLOW_PATH, renderCiWorkflow } from "./ci";
import { validateConfigDocument, validateWorkspaceConfigDocument } from "@skillset/core/internal/config";
import { isEmptySourceGraphError } from "@skillset/core/internal/empty-source-graph";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import { gitSafeEnv } from "./git-env";
import { isPathInside, validateSlug } from "@skillset/core/internal/path";
import { parsePortableImportPath } from "./import-paths";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import { withLockProvenance } from "@skillset/core/internal/lock-provenance";
import { selectorForTargetNativeIsland } from "@skillset/core/internal/source-unit-selector";
import { isTargetName, targetNames } from "@skillset/core/internal/config";
import type { TargetName } from "@skillset/core/internal/types";
import { workspaceChangesDir } from "@skillset/core";
import { parseYamlRecord } from "@skillset/core/internal/yaml";
import {
  classifyPluginAdoptionCandidates,
  nonPortablePluginPathDiagnostic,
  type PluginAdoptionDiagnostic,
  type PluginAdoptionRelation,
} from "./plugin-adoption";
import { quoteShellArgument } from "@skillset/core/internal/shell-argument";
import {
  hasAgentPluginManifest,
  inspectAgentPluginImport,
} from "./agent-plugin-import";
import {
  claudeInstructionsFormat,
  LEGACY_CODEX_SKILLS_DIRECTORY,
  providerSkillsDirectory,
  SKILL_FILE,
} from "@skillset/provider-evidence";

const DEFAULT_CREATE_NAME = "my-skillset";
const DEFAULT_GLOBAL_SOURCE = ".skillset/source";
const ORDINARY_WORKSPACE_DIR = ".skillset";
const WORKSPACE_SOURCE_ROOT = ".skillset";
const SETUP_SOURCE_PLACEHOLDERS = [
  "subagents",
  "hooks",
  "plugins",
  "rules",
  "shared",
  "skills",
] as const;
const OPERATIONAL_GITIGNORE = "cache/\nsnapshots/*\n!snapshots/.gitignore\n";
const OPERATIONAL_DIR_GITIGNORE = "*\n!.gitignore\n";
const ROOT_OPERATIONAL_GITIGNORE = ".skillset/cache/\n.skillset/snapshots/*\n!.skillset/snapshots/.gitignore\n";

type SetupLayout = "workspace";

export type SetupLayoutOption = "nested" | "root";

export type SetupInclude = "ci";

export interface SetupOptions {
  readonly cwd?: string;
  readonly global?: boolean;
  readonly homeDir?: string;
  readonly include?: readonly SetupInclude[];
  readonly layout?: SetupLayoutOption;
  readonly name?: string;
  readonly rootPath?: string;
  readonly targets?: readonly TargetName[];
  readonly useGitRoot?: boolean;
  readonly write?: boolean;
}

export interface SetupFile {
  readonly path: string;
  readonly status: "create" | "exists" | "update";
}

export interface SetupGit {
  readonly path: ".git";
  readonly status: "create" | "exists";
}

export interface SetupReport {
  readonly formatterSuggestions?: readonly FormatterIgnoreSuggestion[];
  readonly pluginCoalescing?: readonly PluginCoalescingDecision[];
  readonly nativeAgents?: true;
  readonly baselinePath?: string;
  readonly baselines: readonly ReleaseBaselineEntry[];
  readonly files: readonly SetupFile[];
  readonly git?: SetupGit;
  readonly importCandidates: readonly SetupImportCandidate[];
  readonly kind: "create" | "init";
  readonly nextSteps: readonly string[];
  readonly rootPath: string;
  readonly sourceDir: string;
  readonly surveyDiagnostics: readonly PluginAdoptionDiagnostic[];
  readonly surveySkips: readonly SurveySkip[];
  readonly write: boolean;
}

export interface SetupImportCandidate {
  readonly kind: "plugin" | "plugins" | "skills";
  readonly path: string;
  readonly plugin?: {
    readonly identity: string;
    readonly paths: readonly string[];
    readonly providers: readonly TargetName[];
    readonly relation: PluginAdoptionRelation;
    readonly standardProfile?: "agent-plugins-1.0";
  };
}

/**
 * A recognized adoption surface Skillset cannot import yet. The survey
 * contract from the adoption ADR: anything recognized becomes a candidate or
 * a structured skip with a reason — never silence.
 */
export interface SurveySkip {
  readonly renderResult?: SkillsetRenderResult;
  readonly path: string;
  readonly reason: string;
  readonly surface: string;
}

interface PlannedFile {
  readonly content: string;
  readonly path: string;
}

export async function initSkillset(options: SetupOptions = {}): Promise<SetupReport> {
  return initSkillsetWithScaffold(options);
}

/**
 * Adoption-only scaffold for a newly created workspace. Imported provider-native
 * capabilities can produce honest unsupported standard projections, so the
 * migration workspace records the softer policy explicitly. Existing configs
 * are validated and preserved by the ordinary init collision rules.
 */
export async function initSkillsetForAdoption(options: SetupOptions = {}): Promise<SetupReport> {
  return initSkillsetWithScaffold(options, "warn");
}

async function initSkillsetWithScaffold(
  options: SetupOptions,
  scaffoldUnsupportedDestination?: "warn"
): Promise<SetupReport> {
  const rootPath = await initRootPath(options);
  if (!await pathExists(rootPath)) {
    throw new Error(`skillset: init directory does not exist: ${rootPath}`);
  }
  if (!(await stat(rootPath)).isDirectory()) {
    throw new Error(`skillset: init target is not a directory: ${rootPath}`);
  }
  return applySetupPlan("init", rootPath, options, scaffoldUnsupportedDestination);
}

export async function createSkillset(options: SetupOptions = {}): Promise<SetupReport> {
  if (options.global === true && options.include !== undefined && options.include.length > 0) {
    throw new Error("skillset: global setup does not support optional scaffold includes");
  }
  const rootPath = createRootPath(options);
  if (await pathExists(rootPath)) {
    const stats = await stat(rootPath);
    if (!stats.isDirectory()) {
      throw new Error(`skillset: create target exists and is not a directory: ${rootPath}`);
    }
    const entries = await readdir(rootPath);
    if (entries.some((entry) => entry !== "AGENTS.md")) {
      throw new Error(`skillset: create target must be empty: ${rootPath}`);
    }
  }
  return applySetupPlan("create", rootPath, options);
}

export function defaultGlobalSourcePath(homeDir = process.env.HOME ?? "~"): string {
  return resolve(homeDir, DEFAULT_GLOBAL_SOURCE);
}

async function applySetupPlan(
  kind: SetupReport["kind"],
  rootPath: string,
  options: SetupOptions,
  scaffoldUnsupportedDestination?: "warn"
): Promise<SetupReport> {
  const name = options.name === undefined
    ? defaultSetupName(kind, rootPath)
    : validateSlug(options.name, "skillset setup name");
  const layout = await resolveSetupLayout(kind, rootPath, options);
  const workspaceManifestPath = await setupWorkspaceManifestPath(kind, rootPath, layout);
  // Captured before any writes: this run's own config scaffold must not make
  // the repo look pre-adopted to the survey.
  const alreadyAdopted = await setupWorkspaceExists(rootPath, layout);
  const targets = normalizeTargets(options.targets);
  const configPath = join(rootPath, workspaceManifestPath);
  const currentConfig = await readExistingFile(configPath);
  const nativeSource = options.global === true ? undefined : await resolveNativeRootRuleSource(
    rootPath,
    configPath,
    currentConfig ?? workspaceManifest(name, targets, scaffoldUnsupportedDestination),
    currentConfig !== undefined && readSkillsetWorkspaceConfig(parseYamlRecord(currentConfig, workspaceManifestPath), workspaceManifestPath).nativeAgents === true
  );
  // Surveyed before any write: an unowned generated marker must leave the repo untouched.
  const guidedRootGuidance = kind === "init" ? await detectGuidedRootGuidance(rootPath) : [];
  const plannedFiles = setupFiles({
    ...options,
    kind,
    resolvedLayout: layout,
    name,
    targets,
    workspaceManifestPath,
    nativeAgents: nativeSource !== undefined,
    ...(scaffoldUnsupportedDestination === undefined
      ? {}
      : { scaffoldUnsupportedDestination }),
  });
  const updateNativeConfig = currentConfig !== undefined && nativeSource !== undefined &&
    nativeSource.configContent !== nativeSource.effectiveConfigContent;
  const git = await setupGit(kind, rootPath, options);
  const files: SetupFile[] = [];

  for (const file of plannedFiles) {
    const absolutePath = join(rootPath, file.path);
    const existing = await readExistingFile(absolutePath);
    if (file.path === workspaceManifestPath && updateNativeConfig) {
      await validateExistingRootConfig(absolutePath);
      files.push({ path: file.path, status: "update" });
      continue;
    }
    if (existing !== undefined && existing !== file.content) {
      if (kind === "init" && file.path === workspaceManifestPath) {
        await validateExistingRootConfig(absolutePath);
        files.push({ path: file.path, status: "exists" });
        continue;
      }
      // Setup files are user-owned once written: the CI workflow always, and
      // every scaffold file in a workspace that already exists, so a rerun such
      // as `init --include ci` adds components without touching edited files.
      if (file.path === CI_WORKFLOW_PATH || (kind === "init" && alreadyAdopted)) {
        files.push({ path: file.path, status: "exists" });
        continue;
      }
      throw new Error(`skillset: refusing to overwrite existing setup file ${file.path}`);
    }
    files.push({ path: file.path, status: existing === undefined ? "create" : "exists" });
  }

  const formatterSuggestions = await formatterIgnoreSuggestions(rootPath, currentConfig ?? workspaceManifest(name, targets, scaffoldUnsupportedDestination), nativeSource !== undefined);

  if (options.write === true) {
    if (kind === "create" && !(await pathExists(rootPath))) {
      await mkdir(rootPath, { recursive: true });
    }
    if (nativeSource !== undefined) {
      const writes = plannedFiles.flatMap((file) => {
        const state = files.find((entry) => entry.path === file.path)?.status;
        if (state === "exists") return [];
        return [{
          path: file.path,
          content: state === "update" ? nativeSource.effectiveConfigContent : file.content,
          ...(state === "update" ? { expectedContent: nativeSource.configContent } : { expectedAbsent: true }),
        }];
      });
      await applyWorkspaceTransaction(rootPath, {
        absentDirectoryFiles: [{ directory: ".skillset/rules", suffix: ".md" }],
        readOnlyInputs: [
          { path: "AGENTS.md", content: nativeSource.sourceContent },
          ...(!writes.some((file) => file.path === "skillset.lock")
            ? [{ path: "skillset.lock", ...(nativeSource.lockContent === undefined ? {} : { content: nativeSource.lockContent }) }] : []),
          { path: ".skillset/RULES.md" },
          ...(!writes.some((file) => file.path === workspaceManifestPath)
            ? [{ path: workspaceManifestPath, content: nativeSource.configContent }] : []),
        ],
        writes,
      });
    } else {
      for (const file of plannedFiles) {
        const absolutePath = join(rootPath, file.path);
        const existing = await readExistingFile(absolutePath);
        if (existing !== undefined) continue;
        await prepareRepositoryMutationPath(rootPath, absolutePath);
        await writeFile(absolutePath, file.content);
      }
    }
    if (git?.status === "create") await initializeGit(rootPath);
  }

  const baselineReport = kind === "init"
    ? await seedReleaseBaselines(rootPath, {}, { write: options.write === true })
    : undefined;
  const baselines = baselineReport?.entries ?? [];
  const importSurvey = kind === "init"
    ? await detectImportCandidates(rootPath)
    : { candidates: [], diagnostics: [], pluginCoalescing: [] };
  const surveySkips = kind === "init" ? await detectSurveySkips(rootPath, guidedRootGuidance) : [];
  const nextSteps = await setupNextSteps(
    rootPath,
    importSurvey.candidates,
    options.write === true || alreadyAdopted
  );

  return {
    ...(baselineReport?.path === undefined ? {} : { baselinePath: baselineReport.path }),
    baselines,
    formatterSuggestions,
    files,
    ...(git === undefined ? {} : { git }),
    importCandidates: importSurvey.candidates,
    ...(nativeSource === undefined ? {} : { nativeAgents: true as const }),
    kind,
    nextSteps,
    rootPath,
    sourceDir: ORDINARY_WORKSPACE_DIR,
    pluginCoalescing: importSurvey.pluginCoalescing,
    surveyDiagnostics: importSurvey.diagnostics,
    surveySkips,
    write: options.write === true,
  };
}

/** Stable adoption selector for one survey candidate, accepted by `--adopt`. */
export function adoptCandidateId(candidate: { readonly kind: string; readonly path: string }): string {
  return `${candidate.kind}:${candidate.path}`;
}

async function setupNextSteps(
  rootPath: string,
  importCandidates: readonly SetupImportCandidate[],
  inspectActiveSource: boolean
): Promise<readonly string[]> {
  const commandRoot = await setupCommandRoot(rootPath);
  // Unadopted guidance comes first: the scaffold's own RULES.md already counts
  // as active source, and building before adopting collides with that guidance.
  if (importCandidates.length > 0) {
    return setupCommandsAtRoot(
      ["skillset init --adopt all --yes", "skillset import <path>"],
      commandRoot
    );
  }
  if (inspectActiveSource) {
    try {
      const graph = await loadBuildGraph(rootPath);
      if (
        Object.keys(graph.root.marketplaces).length > 0 ||
        graph.plugins.length > 0 ||
        graph.projectAgents.length > 0 ||
        graph.projectIslands.length > 0 ||
        graph.rules.length > 0 ||
        graph.standaloneSkills.length > 0
      ) {
        return setupCommandsAtRoot(
          ["skillset build", "skillset build --yes", "skillset check"],
          commandRoot
        );
      }
    } catch (error) {
      if (!isEmptySourceGraphError(error)) throw error;
    }
  }
  return setupCommandsAtRoot(
    ["skillset new skill <name>", "skillset import <path>"],
    commandRoot
  );
}

function setupCommandsAtRoot(
  commands: readonly string[],
  rootPath: string | undefined
): readonly string[] {
  if (rootPath === undefined) return commands;
  const rootArgument = quoteShellArgument(rootPath);
  return commands.map((command) => `${command} --root ${rootArgument}`);
}

async function setupCommandRoot(rootPath: string): Promise<string | undefined> {
  const callerCwd = process.cwd();
  if (resolve(rootPath) === resolve(callerCwd)) return undefined;
  try {
    if (await realpath(rootPath) === await realpath(callerCwd)) {
      return undefined;
    }
  } catch {
    // A create preview may target a child that does not exist yet.
  }
  return rootPath;
}

async function resolveSetupLayout(
  kind: SetupReport["kind"],
  rootPath: string,
  options: SetupOptions
): Promise<SetupLayout> {
  if (options.layout !== undefined) {
    throw new Error("skillset: layout overrides are retired; Skillset uses root skillset.yaml plus .skillset/");
  }
  if (kind === "init") await rejectRetiredSetupMarkers(rootPath);
  return "workspace";
}

async function setupWorkspaceExists(rootPath: string, layout: SetupLayout): Promise<boolean> {
  return pathExists(join(rootPath, "skillset.yaml"));
}

async function setupWorkspaceManifestPath(
  kind: SetupReport["kind"],
  rootPath: string,
  layout: SetupLayout
): Promise<string> {
  return "skillset.yaml";
}

async function rejectRetiredSetupMarkers(rootPath: string): Promise<void> {
  const retired = [
    ".skillset/skillset.yaml",
    ".skillset/config.yaml",
    ".skillset/src",
    "skillset",
  ];
  for (const path of retired) {
    if (await pathExists(join(rootPath, path))) {
      throw new Error(`skillset: ${path} uses a retired source layout; migrate to root skillset.yaml plus .skillset/`);
    }
  }
}

async function initRootPath(options: SetupOptions): Promise<string> {
  const cwd = resolve(options.cwd ?? process.cwd());
  if (options.rootPath !== undefined) return resolve(cwd, options.rootPath);
  if (options.useGitRoot === false) return cwd;
  return (await gitRoot(cwd)) ?? cwd;
}

async function gitRoot(cwd: string): Promise<string | undefined> {
  const proc = Bun.spawn({
    cmd: ["git", "-C", cwd, "rev-parse", "--show-toplevel"],
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) return undefined;
  const path = stdout.trim();
  return path.length === 0 ? undefined : path;
}

async function validateExistingRootConfig(path: string): Promise<void> {
  const content = await readFile(path, "utf8");
  const parsed = parseYamlRecord(content, path);
  if (path.endsWith("/config.yaml")) validateWorkspaceConfigDocument(parsed, path);
  else validateConfigDocument(parsed, path, { allowCompile: true });
}

/** Skill directories adoption imports from, in survey order: each target's, then legacy Codex. */
const PROVIDER_SKILL_IMPORT_DIRECTORIES = [
  providerSkillsDirectory("claude"),
  LEGACY_CODEX_SKILLS_DIRECTORY,
  providerSkillsDirectory("cursor"),
  providerSkillsDirectory("codex"),
] as const;
const NATIVE_PLUGIN_MANIFEST_DIRS = new Set(targetNames().map((target) => `.${target}-plugin`));

async function detectImportCandidates(
  rootPath: string
): Promise<{
  readonly candidates: readonly SetupImportCandidate[];
  readonly diagnostics: readonly PluginAdoptionDiagnostic[];
  readonly pluginCoalescing: readonly PluginCoalescingDecision[];
}> {
  const candidates: SetupImportCandidate[] = [];
  const pluginPaths: string[] = [];
  const agentPluginPaths: string[] = [];
  for (const path of PROVIDER_SKILL_IMPORT_DIRECTORIES) {
    await maybeCandidate(candidates, rootPath, path, "skills");
  }
  const rootIsNativePlugin = await hasNativePluginManifest(rootPath);
  const rootIsAgentPlugin = await hasAgentPluginManifest(rootPath);
  if (!rootIsNativePlugin && !rootIsAgentPlugin) {
    await maybeRootSkillsCandidate(candidates, rootPath);
  }
  if (rootIsNativePlugin) {
    pluginPaths.push(".");
  }
  if (rootIsAgentPlugin) {
    agentPluginPaths.push(".");
  }
  const blockedPaths = new Set<string>();
  const addSource = (paths: string[], nativePath: string): void => {
    const path = parsePortableImportPath(nativePath);
    if (path === undefined) {
      blockedPaths.add(nativePath);
    } else if (!paths.includes(path)) {
      paths.push(path);
    }
  };
  for (const path of [...(await marketplacePluginSources(rootPath)), ...(await nestedPluginSources(rootPath))]) {
    addSource(pluginPaths, path);
  }
  for (const path of await nestedAgentPluginSources(rootPath)) {
    addSource(agentPluginPaths, path);
  }
  const ownership = await inspectAdoptionPluginPackages(rootPath, [...new Set([...pluginPaths, ...agentPluginPaths])]);
  const excluded = new Set(ownership.filter((entry) => entry.kind !== "unmanaged").map((entry) => entry.path));
  const pluginCoalescing: PluginCoalescingDecision[] = ownership.flatMap((entry) => entry.kind !== "managed" ? [] : [{
    destination: entry.sourcePath, sources: [entry.path], selectedSource: entry.sourcePath, status: "compatible" as const,
    reason: `Retained authored plugin after verified current ownership of the complete package via ${entry.lockPaths.join(", ")}.`,
  }]);
  const ownershipDiagnostics: PluginAdoptionDiagnostic[] = ownership.flatMap((entry) => entry.kind !== "unknown" ? [] : [{
    code: "managed-plugin-ownership-unknown" as const, evidence: [entry.reason], message: `Cannot establish generated package ownership at ${entry.path}: ${entry.reason}`,
    paths: [entry.path], providers: [], severity: "error" as const, recommendation: "Repair generated output and its provenance, or isolate unowned package material before adoption.",
  }]);
  const pluginClassification = await classifyPluginAdoptionCandidates(rootPath, pluginPaths.filter((path) => !excluded.has(path)));
  const nativeGroups = pluginClassification.groups.map((group) => ({
    ...group,
    identity: nativePluginImportIdentity(rootPath, group.identity, group.primaryPath),
  }));
  for (const group of nativeGroups) {
    candidates.push({
      kind: "plugin",
      path: group.primaryPath,
      ...(group.relation === "equivalent"
        ? {
            plugin: {
              identity: group.identity,
              paths: group.paths,
              providers: group.providers,
              relation: group.relation,
            },
          }
        : {}),
    });
  }
  const agentPluginClassification = await classifyAgentPluginImportCandidates(
    rootPath,
    agentPluginPaths.filter((path) => !excluded.has(path))
  );
  candidates.push(...agentPluginClassification.candidates);
  const crossSourceDiagnostics = competingAgentPluginIdentityDiagnostics(
    nativeGroups,
    agentPluginClassification.declaredIdentities
  );
  return {
    pluginCoalescing,
    candidates: candidates.sort((left, right) => compareCandidate(left, right)),
    diagnostics: [
      ...[...blockedPaths].map(nonPortablePluginPathDiagnostic),
      ...ownershipDiagnostics,
      // A root plugin can encounter the same rejected directory in its inventory.
      ...pluginClassification.diagnostics.filter(({ code, paths }) =>
        code !== "non-portable-plugin-path" || !paths.some((path) => blockedPaths.has(path))
      ),
      ...agentPluginClassification.diagnostics,
      ...crossSourceDiagnostics,
    ],
  };
}

function nativePluginImportIdentity(
  rootPath: string,
  declaredIdentity: string,
  primaryPath: string
): string {
  if (/^[a-z0-9][a-z0-9-]*$/u.test(declaredIdentity)) {
    return declaredIdentity;
  }
  return basename(resolve(rootPath, primaryPath));
}

interface DeclaredAgentPluginIdentity {
  readonly identity: string;
  readonly path: string;
}

async function classifyAgentPluginImportCandidates(
  rootPath: string,
  paths: readonly string[]
): Promise<{
  readonly candidates: readonly SetupImportCandidate[];
  readonly declaredIdentities: readonly DeclaredAgentPluginIdentity[];
  readonly diagnostics: readonly PluginAdoptionDiagnostic[];
}> {
  const candidates: SetupImportCandidate[] = [];
  const declaredIdentities: DeclaredAgentPluginIdentity[] = [];
  const diagnostics: PluginAdoptionDiagnostic[] = [];
  for (const path of paths.toSorted()) {
    const absolutePath = join(rootPath, path);
    let identity = basename(absolutePath);
    try {
      const inspection = await inspectAgentPluginImport(absolutePath, {
        ignoreSetupScaffold: path === ".",
      });
      if (inspection === undefined) continue;
      identity = inspection.manifestName;
      declaredIdentities.push({ identity, path });
      if (!/^[a-z0-9][a-z0-9-]*$/u.test(identity)) {
        diagnostics.push(agentPluginImportDiagnostic(
          path,
          `Agent Plugins manifest name ${JSON.stringify(identity)} cannot be preserved as a Skillset plugin id.`,
          "Rename the package to a Skillset-compatible slug or import it directly with an explicit --name mapping."
        ));
      }
    } catch (error) {
      diagnostics.push(agentPluginImportDiagnostic(
        path,
        error instanceof Error ? error.message : String(error),
        "Remove or isolate the unsupported Agent Plugins material before adopting."
      ));
    }
    candidates.push({
      kind: "plugin",
      path,
      plugin: {
        identity,
        paths: [path],
        providers: [],
        relation: "single-source",
        standardProfile: "agent-plugins-1.0",
      },
    });
  }
  return { candidates, declaredIdentities, diagnostics };
}

function competingAgentPluginIdentityDiagnostics(
  nativeGroups: readonly {
    readonly identity: string;
    readonly paths: readonly string[];
    readonly providers: readonly TargetName[];
  }[],
  agentIdentities: readonly DeclaredAgentPluginIdentity[]
): readonly PluginAdoptionDiagnostic[] {
  const units = [
    ...nativeGroups.map((group) => ({
      agentPlugin: false,
      identity: group.identity,
      paths: group.paths,
      providers: group.providers,
    })),
    ...agentIdentities.map((candidate) => ({
      agentPlugin: true,
      identity: candidate.identity,
      paths: [candidate.path],
      providers: [] as readonly TargetName[],
    })),
  ];
  const byIdentity = new Map<string, typeof units>();
  for (const unit of units) {
    const matches = byIdentity.get(unit.identity) ?? [];
    matches.push(unit);
    byIdentity.set(unit.identity, matches);
  }

  const diagnostics: PluginAdoptionDiagnostic[] = [];
  for (const identity of [...byIdentity.keys()].sort()) {
    const matches = byIdentity.get(identity) ?? [];
    const paths = [...new Set(matches.flatMap((candidate) => candidate.paths))]
      .sort();
    if (
      matches.length < 2 ||
      !matches.some((candidate) => candidate.agentPlugin) ||
      paths.length < 2
    ) {
      continue;
    }
    const providerSet = new Set(
      matches.flatMap((candidate) => candidate.providers)
    );
    const providers = targetNames().filter((target) => providerSet.has(target));
    diagnostics.push({
      code: "competing-plugin-sources",
      evidence: matches
        .flatMap((candidate) =>
          candidate.paths.map(
            (path) =>
              `${candidate.agentPlugin ? "Agent Plugins" : "native"} source ${path} declares plugin identity ${identity}`
          )
        )
        .sort(),
      identity,
      message:
        `Plugin candidates ${paths.map((path) => `\`${path}\``).join(", ")} declare the same plugin identity ` +
        `\`${identity}\` across distinct source units that include Agent Plugins packages.`,
      paths,
      providers,
      recommendation:
        "Consolidate the package into one source unit, or give intentionally separate plugins distinct identities before adopting.",
      severity: "error",
    });
  }
  return diagnostics;
}

function agentPluginImportDiagnostic(
  path: string,
  message: string,
  recommendation: string
): PluginAdoptionDiagnostic {
  return {
    code: "agent-plugin-import-blocked",
    evidence: [message],
    message: `Agent Plugins package ${path} cannot be imported: ${message}`,
    paths: [path],
    providers: [],
    recommendation,
    severity: "error",
  };
}

/**
 * Repos can nest plugin directories under a top-level plugins/ without any
 * marketplace manifest: each direct child carrying a native plugin manifest
 * is an import candidate. The same containment and managed-output guards as
 * marketplace sources apply; marketplace duplicates are deduped by the caller.
 */
async function nestedPluginSources(rootPath: string): Promise<readonly string[]> {
  const pluginsPath = join(rootPath, "plugins");
  if (!(await pathExists(pluginsPath))) return [];
  if (!(await stat(pluginsPath)).isDirectory()) return [];
  const realRoot = await realpath(rootPath);
  const sources: string[] = [];
  for (const entry of (await readdir(pluginsPath)).sort()) {
    const absolutePath = join(pluginsPath, entry);
    if (!(await pathExists(absolutePath))) continue;
    if (!(await stat(absolutePath)).isDirectory()) continue;
    if (!(await hasNativePluginManifest(absolutePath))) continue;
    const realSource = await realpath(absolutePath);
    if (!isPathInside(realRoot, realSource, { allowEqual: true })) continue;
    const path = relative(realRoot, realSource);
    if (path.length === 0 || sources.includes(path)) continue;
    sources.push(path);
  }
  return sources;
}

async function nestedAgentPluginSources(
  rootPath: string
): Promise<readonly string[]> {
  const pluginsPath = join(rootPath, "plugins");
  if (!(await pathExists(pluginsPath))) return [];
  if (!(await stat(pluginsPath)).isDirectory()) return [];
  const realRoot = await realpath(rootPath);
  const sources: string[] = [];
  for (const entry of (await readdir(pluginsPath)).sort()) {
    const absolutePath = join(pluginsPath, entry);
    if (!(await pathExists(absolutePath))) continue;
    if (!(await stat(absolutePath)).isDirectory()) continue;
    if (!(await hasAgentPluginManifest(absolutePath))) continue;
    const realSource = await realpath(absolutePath);
    if (!isPathInside(realRoot, realSource, { allowEqual: true })) continue;
    const path = relative(realRoot, realSource);
    if (path.length === 0 || sources.includes(path)) continue;
    sources.push(path);
  }
  return sources;
}

/**
 * Whether a root Claude guidance file is authored input for guided adoption.
 * Lock-owned output is not; an unowned generated marker needs provenance repair.
 */
async function isImportableInstructionFile(rootPath: string, path: string): Promise<boolean> {
  const absolutePath = join(rootPath, path);
  const entry = await stat(absolutePath).catch((error: unknown) => {
    if (isErrno(error, "ENOENT")) return undefined;
    throw error;
  });
  if (!entry?.isFile()) return false;
  const lock = await readCurrentGeneratedLockFromDisk(join(rootPath, WORKSPACE_LOCK_LOGICAL_PATH), {
    expectedOutputRoot: ".",
    logicalPath: WORKSPACE_LOCK_LOGICAL_PATH,
    missing: "absent",
  });
  if (lock.kind === "present" && lock.lock.items.some((item) => item.files.includes(path))) return false;
  if (hasGeneratedInstructionMarker(await readFile(absolutePath, "utf8"))) {
    throw new Error(`skillset: ${path} has a generated marker but no matching ownership in skillset.lock; reconcile its provenance by restoring the original lock and source or reviewing and moving the file aside`);
  }
  return true;
}

/**
 * Root Claude guidance preserved for agent-guided synthesis: never a native
 * source and never an automatic rule import.
 */
async function detectGuidedRootGuidance(rootPath: string): Promise<readonly SurveySkip[]> {
  const skips: SurveySkip[] = [];
  for (const path of claudeInstructionsFormat().projectPaths) {
    if (await isImportableInstructionFile(rootPath, path)) {
      skips.push({
        path,
        surface: "guided-root-guidance",
        reason: "preserved for agent-guided adoption; review this guidance alongside AGENTS.md and synthesize .skillset/RULES.md if appropriate. Reconcile native AGENTS mode explicitly before generating both provider files. Claude guidance is never a native source or an automatic rule import.",
      });
    }
  }
  return skips;
}

/**
 * Recognized-but-unimportable surfaces. Import cannot represent them yet;
 * `skillset init --adopt all` handles them through the adoption flow. Until then the
 * survey reports them with a reason instead of staying silent. Guided root
 * guidance is surveyed earlier, before setup writes anything.
 */
async function detectSurveySkips(
  rootPath: string,
  guidedRootGuidance: readonly SurveySkip[]
): Promise<readonly SurveySkip[]> {
  const skips: SurveySkip[] = [...guidedRootGuidance];
  await maybeSkip(
    skips,
    rootPath,
    ".claude/commands",
    "commands",
    "project-level commands have no portable source home yet; adopt will represent them as provider source in the transform milestone",
    surveySkipOutcome({
      featureId: "target-native-islands",
      path: ".claude/commands",
      reason: "project-level commands have no portable source home yet; adopt will represent them as provider source in the transform milestone",
      relativeTargetPath: "commands",
      target: "claude",
    })
  );
  await maybeSkip(
    skips,
    rootPath,
    ".claude/agents",
    "agents",
    "project-level agents are not importable yet; adopt will represent them in the active workspace source root in the transform milestone",
    surveySkipOutcome({
      featureId: "project-agents",
      path: ".claude/agents",
      reason: "project-level agents are not importable yet; adopt will represent them in the active workspace source root in the transform milestone",
      relativeTargetPath: "agents",
      target: "claude",
    })
  );
  await maybeSkip(
    skips,
    rootPath,
    ".claude/rules",
    "rules",
    "rules are not importable yet; adopt will represent them in the active workspace source root in the transform milestone",
    surveySkipOutcome({
      featureId: "project-instructions",
      path: ".claude/rules",
      reason: "rules are not importable yet; adopt will represent them in the active workspace source root in the transform milestone",
      relativeTargetPath: "rules",
      target: "claude",
    })
  );
  if (await hasNonSkillCodexContent(rootPath)) {
    const reason =
      "Codex content outside .codex/skills has no portable source representation yet; adopt will represent it as provider source in the transform milestone";
    skips.push({
      renderResult: surveySkipOutcome({
        featureId: "target-native-islands",
        path: ".codex",
        reason,
        relativeTargetPath: ".codex",
        target: "codex",
      }),
      path: ".codex",
      reason,
      surface: "codex",
    });
  }
  for (const path of await foreignPluginManifests(rootPath)) {
    const reason = `plugin manifest for an unsupported target; skillset can only represent ${targetNames().join(", ")} surfaces`;
    skips.push({
      renderResult: foreignManifestSkipOutcome(path, reason),
      path,
      reason,
      surface: "foreign-manifest",
    });
  }
  return skips.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

async function hasNativePluginManifest(rootPath: string): Promise<boolean> {
  for (const target of targetNames()) {
    if (await pathExists(join(rootPath, `.${target}-plugin/plugin.json`))) return true;
  }
  return false;
}

async function maybeSkip(
  skips: SurveySkip[],
  rootPath: string,
  path: string,
  surface: string,
  reason: string,
  renderResult?: SkillsetRenderResult
): Promise<void> {
  const absolutePath = join(rootPath, path);
  if (!(await pathExists(absolutePath))) return;
  if (!(await stat(absolutePath)).isDirectory()) return;
  if (await isManagedCandidate(absolutePath)) return;
  const entries = await readdir(absolutePath);
  if (entries.filter((entry) => entry !== ".DS_Store").length === 0) return;
  skips.push({ ...(renderResult === undefined ? {} : { renderResult }), path, reason, surface });
}

function surveySkipOutcome(args: {
  readonly featureId: string;
  readonly path: string;
  readonly reason: string;
  readonly relativeTargetPath: string;
  readonly target: TargetName;
}): SkillsetRenderResult {
  return defineRenderResult({
    destination: "target-native-island",
    diagnostics: [
      {
        code: "adoption-survey-skip",
        message: args.reason,
        path: args.path,
      },
    ],
    featureId: args.featureId,
    policy: "default",
    reason: args.reason,
    sourcePath: args.path,
    sourceUnit: selectorForTargetNativeIsland(args.target, "project", args.relativeTargetPath),
    status: "intentionally_skipped",
    target: args.target,
  });
}

function foreignManifestSkipOutcome(path: string, reason: string): SkillsetRenderResult {
  return defineRenderResult({
    diagnostics: [{ code: "adoption-survey-skip", message: reason, path }],
    featureId: "runtime-adapters",
    policy: "default",
    reason,
    sourcePath: path,
    sourceUnit: `runtime-adapter:${foreignManifestRuntime(path)}`,
    status: "intentionally_skipped",
  });
}

function foreignManifestRuntime(path: string): string {
  return path.match(/^\.([a-z][a-z0-9]*)-plugin$/)?.[1] ?? path;
}

async function hasNonSkillCodexContent(rootPath: string): Promise<boolean> {
  const codexPath = join(rootPath, ".codex");
  if (!(await pathExists(codexPath))) return false;
  if (!(await stat(codexPath)).isDirectory()) return false;
  if (await isManagedCandidate(codexPath)) return false;
  const entries = await readdir(codexPath);
  return entries.some((entry) => entry !== "skills" && entry !== ".DS_Store");
}

/** Foreign `.<target>-plugin/` manifest directories (for example `.cursor-plugin/`). */
async function foreignPluginManifests(rootPath: string): Promise<readonly string[]> {
  const paths: string[] = [];
  for (const entry of (await readdir(rootPath)).sort()) {
    if (NATIVE_PLUGIN_MANIFEST_DIRS.has(entry)) continue;
    if (!/^\.[a-z][a-z0-9]*-plugin$/.test(entry)) continue;
    const absolutePath = join(rootPath, entry);
    if (!(await pathExists(absolutePath))) continue;
    if (!(await stat(absolutePath)).isDirectory()) continue;
    paths.push(entry);
  }
  return paths;
}

/**
 * A repo can be a Claude plugin marketplace instead of a single plugin:
 * `.claude-plugin/marketplace.json` lists plugins whose `source` points at a
 * repo-relative plugin directory. Surface each existing source directory as an
 * import candidate. Candidates are suggestions, so malformed manifests or
 * entries that point outside the repo are skipped rather than failing init.
 */
async function marketplacePluginSources(rootPath: string): Promise<readonly string[]> {
  const manifestPath = join(rootPath, ".claude-plugin/marketplace.json");
  if (!(await pathExists(manifestPath))) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  const plugins = (parsed as Record<string, unknown>).plugins;
  if (!Array.isArray(plugins)) return [];

  const realRoot = await realpath(rootPath);
  const sources: string[] = [];
  for (const plugin of plugins) {
    if (typeof plugin !== "object" || plugin === null || Array.isArray(plugin)) continue;
    const source = (plugin as Record<string, unknown>).source;
    if (typeof source !== "string" || source.trim().length === 0) continue;
    const absolutePath = resolve(rootPath, source);
    if (absolutePath === resolve(rootPath)) continue;
    if (!(await pathExists(absolutePath))) continue;
    if (!(await stat(absolutePath)).isDirectory()) continue;
    const realSource = await realpath(absolutePath);
    if (!isPathInside(realRoot, realSource, { allowEqual: true })) continue;
    const path = relative(realRoot, realSource);
    if (path.length === 0 || sources.includes(path)) continue;
    sources.push(path);
  }
  return sources;
}

async function maybeCandidate(
  candidates: SetupImportCandidate[],
  rootPath: string,
  path: string,
  kind: SetupImportCandidate["kind"]
): Promise<void> {
  const absolutePath = join(rootPath, path);
  if (!(await pathExists(absolutePath))) return;
  const stats = await stat(absolutePath);
  if (!stats.isDirectory()) return;
  const entries = await readdir(absolutePath);
  if (entries.filter((entry) => entry !== ".DS_Store").length === 0) return;
  candidates.push({ kind, path: relative(rootPath, absolutePath).replaceAll("\\", "/") });
}

/**
 * Provider-neutral skill repositories commonly publish direct child skills
 * under a root `skills/` directory. Only surface the collection when it
 * contains at least one actual skill so unrelated directories named `skills`
 * do not become failing adoption suggestions.
 */
async function maybeRootSkillsCandidate(
  candidates: SetupImportCandidate[],
  rootPath: string
): Promise<void> {
  const path = "skills";
  const absolutePath = join(rootPath, path);
  if (!(await pathExists(absolutePath))) return;
  if (!(await stat(absolutePath)).isDirectory()) return;
  for (const entry of (await readdir(absolutePath)).sort()) {
    if (entry === ".DS_Store") continue;
    const skillPath = join(absolutePath, entry);
    if (!(await pathExists(skillPath))) continue;
    if (!(await stat(skillPath)).isDirectory()) continue;
    if (!(await pathExists(join(skillPath, SKILL_FILE)))) continue;
    candidates.push({ kind: "skills", path });
    return;
  }
}

async function isManagedCandidate(path: string): Promise<boolean> {
  if (await pathExists(join(path, "skillset.lock"))) return true;
  return basename(path) === "plugins" && (await pathExists(join(dirname(path), "skillset.lock")));
}

function compareCandidate(left: SetupImportCandidate, right: SetupImportCandidate): number {
  return `${left.kind}:${left.path}` < `${right.kind}:${right.path}` ? -1 :
    `${left.kind}:${left.path}` > `${right.kind}:${right.path}` ? 1 : 0;
}

function setupFiles(
  options: Required<Pick<SetupOptions, "name" | "targets">> & SetupOptions & {
    readonly kind: SetupReport["kind"];
    readonly resolvedLayout: SetupLayout;
    readonly nativeAgents: boolean;
    readonly scaffoldUnsupportedDestination?: "warn";
    readonly workspaceManifestPath: string;
  }
): readonly PlannedFile[] {
  const sourceRoot = WORKSPACE_SOURCE_ROOT;
  const changesRoot = workspaceChangesDir(".skillset");
  const files: PlannedFile[] = [
    {
      path: options.workspaceManifestPath,
      content: workspaceManifest(
        options.name,
        options.targets,
        options.scaffoldUnsupportedDestination,
        options.nativeAgents
      ),
    },
    {
      path: `${sourceRoot}/.gitkeep`,
      content: "",
    },
    ...(options.nativeAgents ? [] : [{
      path: `${sourceRoot}/RULES.md`,
      content:
        options.kind === "create" && options.global !== true
          ? createRulesGuide(options.name)
          : `---\ncursor: false\n---\n\n# ${options.name}\n\nAdd rules here.\n`,
    }]),
    ...SETUP_SOURCE_PLACEHOLDERS.map((directory) => ({
      path: `${sourceRoot}/${directory}/.gitkeep`,
      content: "",
    })),
    {
      path: `${changesRoot}/.gitkeep`,
      content: "",
    },
  ];

  if (options.global !== true) {
    files.push(
      {
        path: ".skillset/.gitignore",
        content: OPERATIONAL_GITIGNORE,
      },
      {
        path: ".skillset/snapshots/.gitignore",
        content: OPERATIONAL_DIR_GITIGNORE,
      }
    );
  }

  if (options.kind === "create" && options.global !== true) {
    files.push(
      {
        path: ".gitignore",
        content: ROOT_OPERATIONAL_GITIGNORE,
      },
      {
        path: "skillset.lock",
        content: emptyWorkspaceLock(),
      }
    );
  }

  if (options.kind === "create" && options.global !== true) {
    files.unshift(
      {
        path: "README.md",
        content: createReadme(options.name, options.targets),
      },
    );
  }

  const include = options.include ?? [];
  if (include.includes("ci")) {
    files.push({ path: CI_WORKFLOW_PATH, content: renderCiWorkflow() });
  }

  return files;
}

async function setupGit(
  kind: SetupReport["kind"],
  rootPath: string,
  options: SetupOptions
): Promise<SetupGit | undefined> {
  if (kind !== "create" || options.global === true) return undefined;
  return {
    path: ".git",
    status: await pathExists(join(rootPath, ".git")) ? "exists" : "create",
  };
}

async function initializeGit(rootPath: string): Promise<void> {
  await mkdir(rootPath, { recursive: true });
  const proc = Bun.spawn({
    cmd: ["git", "init", "-q"],
    cwd: rootPath,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`skillset: failed to initialize Git repository at ${rootPath}\n${stdout}${stderr}`.trim());
  }
}

function rootConfig(
  targets: readonly TargetName[],
  unsupportedDestination?: "warn"
): string {
  const targetLines = targets.map((target) => `    - ${target}`).join("\n");
  return [
    "compile:",
    "  targets:",
    targetLines,
    ...(unsupportedDestination === undefined
      ? []
      : [`  unsupportedDestination: ${unsupportedDestination}`]),
    "",
  ].join("\n");
}

function workspaceManifest(
  name: string,
  targets: readonly TargetName[],
  unsupportedDestination?: "warn",
  nativeAgents = false
): string {
  return [
    `# yaml-language-server: $schema=${schemaUri("workspace-config")}`,
    "skillset:",
    `  name: ${name}`,
    rootConfig(targets, unsupportedDestination).trimEnd(),
    ...(nativeAgents ? ["workspace:", "  nativeAgents: true"] : []),
    "",
  ].join("\n");
}

function emptyWorkspaceLock(): string {
  return `${JSON.stringify(
    withLockProvenance({
      generatedBy: "skillset@0.1.0",
      items: [],
      outputRoot: ".",
      schemaVersion: 5,
      standardProfileEvidence: {},
      selectedStandards: [],
      selectedTargets: [],
      target: "workspace",
    }),
    null,
    2
  )}\n`;
}

function createReadme(name: string, targets: readonly TargetName[]): string {
  return [
    `# ${name}`,
    "",
    "This repository is a Skillset source repo. Edit authored source under `.skillset/`, then run Skillset commands to preview or write generated provider outputs.",
    "",
    "## Quick Start",
    "",
    "```bash",
    "skillset build",
    "skillset build --yes",
    "skillset check",
    "skillset check --only outputs",
    "skillset change status",
    "```",
    "",
    "## Layout",
    "",
    "- `skillset.yaml` names the source loadout and selects compile targets and destination settings.",
    "- `.skillset/` is the Skillset workspace for RULES.md, scoped rules, subagents, hooks, skills, plugins, shared files, provider source, and change state.",
    "- `.skillset/plugins/` holds plugin source when this repo authors marketplace plugins.",
    "- `.skillset/skills/` holds standalone skill source when this repo authors repo-local or user skill roots.",
    "- `.skillset/changes/` stores pending and applied Skillset change history.",
    "- Operational cache payloads resolve to Skillset's XDG cache bucket and are reported as logical `.skillset/cache/...` paths; `.skillset/snapshots/` holds ignored Git-backed recovery snapshots with a tracked `.gitignore` sentinel.",
    "",
    `Default compile targets: ${targets.join(", ")}.`,
    "",
  ].join("\n");
}

function createRulesGuide(name: string): string {
  return [
    "---",
    "cursor: false",
    "---",
    "",
    "# Working Rules",
    "",
    `This repo is the source of truth for the ${name} Skillset loadout.`,
    "",
    "- Treat `.skillset/` as editable Skillset source and source-adjacent state.",
    "- Treat `skillset.yaml` as workspace/build configuration and root source metadata.",
    "- Treat `.skillset/changes/` as Skillset-managed change and release state.",
    "- Treat generated target directories as outputs; do not hand-edit them as source truth.",
    "- Run `skillset build` to preview before writing generated outputs.",
    "- Run `skillset check` before committing source changes.",
    "- Add pending change entries with `skillset change add` when source units change and the repo uses Skillset release tracking.",
    "",
  ].join("\n");
}

function createRootPath(options: SetupOptions): string {
  if (options.rootPath !== undefined) return resolve(options.cwd ?? process.cwd(), options.rootPath);
  if (options.global === true) return defaultGlobalSourcePath(options.homeDir);
  return resolve(options.cwd ?? process.cwd(), DEFAULT_CREATE_NAME);
}

function defaultSetupName(kind: SetupReport["kind"], rootPath: string): string {
  if (kind === "create" && basename(rootPath) === "src" && basename(join(rootPath, "..")) === ".skillset") {
    return DEFAULT_CREATE_NAME;
  }
  const slug = slugifySetupName(basename(rootPath));
  return slug.length === 0 ? DEFAULT_CREATE_NAME : slug;
}

function slugifySetupName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeTargets(targets: readonly TargetName[] | undefined): readonly TargetName[] {
  if (targets === undefined || targets.length === 0) return targetNames();
  const seen = new Set<TargetName>();
  for (const target of targets) {
    if (!isTargetName(target)) {
      throw new Error(`skillset: unsupported setup target ${JSON.stringify(target)}; expected ${targetNames().join(", ")}`);
    }
    seen.add(target);
  }
  return [...seen];
}

async function readExistingFile(path: string): Promise<string | undefined> {
  try {
    const stats = await stat(path);
    if (!stats.isFile()) {
      throw new Error(`skillset: refusing to overwrite non-file setup path ${path}`);
    }
    return await readFile(path, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT")) return undefined;
    throw error;
  }
}

async function pathExists(path: string): Promise<boolean> {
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
