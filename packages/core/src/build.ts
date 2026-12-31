import { MCP_OUTPUT_ROOTS } from "./mcp-output";
import { createProjectCopyPlan } from "./project-copy-plan";
import { diagnosePreprocessSizes } from "./preprocess-size-advisories";
import { GENERATED_LOCK_TOP_LEVEL_KEYS, GENERATED_LOCK_FEATURE_KEYS, GENERATED_LOCK_ITEM_KEYS } from "@skillset/schema";
import { existsSync, readdir, readFile, stat } from "./workspace-fs";
import { assertNativeRootRuleSource, type NativeRootRuleSource } from "./native-root-rules";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";

import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { codexAgentsMdFormat, isCodexAgentsMdPath, providerSkillsDirectory } from "@skillset/provider-evidence";

import { compareStrings, isPathInside, toLogicalDiagnosticPath } from "./path";
import { resolveWorkspaceMutationRoot } from "./repository-mutation";
import { isPluginOwnedSelector, selectorForPluginFeature, selectorForPluginSkill } from "./source-unit-selector";
import { targetNames } from "./targets";
import type { PlannedRenderedFile } from "./output-plan";
import { ISOLATED_OUT_ROOT, mapPlannedOutputPaths, stalePlannedOutputPaths } from "./output-plan";
import {
  hasLockProvenanceFields,
  hasValidLockProvenance,
  usesPerEntryProvenance,
  withLockProvenance,
} from "./lock-provenance";
import {
  applyGeneratedFileMode,
  formatGeneratedFileMode,
  generatedFileOnDiskMatchesMode,
  supportsGeneratedFileModes,
} from "./generated-file-mode";
import { parseGeneratedLock } from "./generated-lock";
import { readCurrentGeneratedLockFromDisk, WORKSPACE_LOCK_LOGICAL_PATH } from "./generated-lock-read";
import { isInsideOutputRoot, scopeForPath } from "./output-scope";
import {
  DEFAULT_PLUGIN_OUTPUT_ROOT,
  isLegacyCodexPluginManifestPath,
  isPluginManifestOutputPath,
  isTargetPluginManifestPath,
} from "./plugin-output";
import { collectRenderResults } from "./render-result-collector";
import { enforceRenderResultPolicy } from "./render-result-policy";
import {
  discardOutputBackup,
  diagnoseOutputBackupPreflight,
  diagnoseOutputBackupPlan,
  persistOutputBackupPlan,
  planOutputBackups,
  readManagedOutputState,
  WORKSPACE_LOCK_FILE,
  withBackupSummary,
  type ManagedOutputProvenancePolicy,
  type ManagedOutputState,
  type OutputBackupSummary,
  type OutputPathResolver,
  type OutputWritePreimage,
} from "./output-safety";
import {
  createOperationalPathContext,
  logicalOperationalPath,
  resolveOperationalPath,
  type OperationalPathContext,
} from "./operational-cache";
import { renderBuildGraph } from "./render";
import type { RenderDestination } from "./build-destination";
import { claudeMarketplaceSourcePlugins } from "./render-marketplaces";
import { CLAUDE_PROJECT_INSTRUCTION_PATHS, planRuleInstructionProjections, readRulePaths } from "./render-rules";
import { loadBuildGraph } from "./resolver";
import {
  standardProfileStatuses,
  type StandardProfileStatus,
} from "./standard-profile-status";
import {
  AGENT_SKILLS_OUTPUT_ROOT,
  standardProjectionKnownManagedOutputRoots,
  standardProjectionManagedRootScope,
} from "./standard-projections";
import { renderValidatedJson } from "./structured-output";
import {
  SkillsetFeatureDiagnosticError,
  skillsetDiagnostic,
  sourceWarningDiagnostic,
  type SkillsetDiagnostic,
  type SkillsetOperationResult,
  type SkillsetWriteSummary,
} from "./operation-result";
import { classifySkillsetOutputState, type SkillsetOutputStateEvidence } from "./output-state";
import type { SkillsetRepairPlan } from "./output-repair";
import {
  expandOutputRepairScope,
  inspectOutputRepairPlan,
  scopeOutputRepairWrite,
} from "./output-repair-plan";
import { SkillsetRenderResultError, defineRenderResult, parseRenderResult, type SkillsetRenderResult, type SkillsetRenderResultPolicy } from "./render-result";
import type { BuildGraph, BuildScope, CheckResult, JsonRecord, JsonValue, OutputConfig, RenderedFile, SkillsetOptions, SkillsetRepairOptions, SourceRule, UnsupportedDestinationPolicy } from "./types";
import { isJsonRecord, parseMarkdown } from "./yaml";
import { applyWorkspaceTransaction } from "./workspace-transaction";
import type { WorkspaceTransactionOptions } from "./workspace-transaction";

export { ISOLATED_OUT_ROOT } from "./output-plan";

/** Maps a repo-relative generated path to its on-disk location. */
type OutPath = (path: string) => string;

const livePath: OutPath = (path) => toLogicalDiagnosticPath(path);

function managedOutputProvenancePolicy(
  rendered: readonly RenderedFile[]
): ManagedOutputProvenancePolicy {
  return {
    activeRenderedPaths: new Set(rendered.map((file) => file.path)),
    renderedByPath: new Map(rendered.map((file) => [file.path, file])),
  };
}

async function assertBuildProjection(
  graph: BuildGraph,
  options: SkillsetOptions
): Promise<void> {
  const { scopes } = options;
  if (graph.root.compile.targets.length > 0) return;
  if (scopedOutputRoots(graph, scopes).length > 0) return;
  // Instruction files are managed individually; the workspace is not a managed root.
  // Count only destinations the scoped render will keep, using the same owner-aware
  // scope as rendering: workspace instructions are project output wherever they sit.
  const projections = await planRuleInstructionProjections(graph);
  if (projections.some(({ destination, outputProjection }) =>
    outputProjection.consumer.phase === "baseline" &&
    outputProjection.consumer.standardProfile === "agent-instructions" &&
    (scopes === undefined ||
      scopes.includes(scopeForPath(graph, destination, { standardProfile: "agent-instructions" })))
  )) return;
  // A project-scoped build must still retire instructions the workspace lock owns
  // after their final rule is removed; a clean workspace keeps the diagnostic.
  if (includesProjectScope(scopes) && await workspaceLockOwnsInstructions(graph, options)) return;

  throw new SkillsetFeatureDiagnosticError({
    code: "no-projections",
    featureId: "standard-projections",
    message: [
      "skillset: no eligible build projection is selected",
      "compile.targets: [] requires at least one applicable adopted Agent standards profile; enable a provider target or add source applicable to an adopted profile",
    ].join("\n"),
  });
}

/** Read the lock this operation will inspect: the live lock, or the isolated mirror's. */
async function workspaceLockOwnsInstructions(graph: BuildGraph, options: SkillsetOptions): Promise<boolean> {
  const resolveOutputPath = outputPathResolver(operationalPathContextForGraph(graph.rootPath, graph, options));
  const lockPath = resolveOutputPath(outPathMapper(options)(WORKSPACE_LOCK_LOGICAL_PATH));
  const inspected = await readCurrentGeneratedLockFromDisk(lockPath, {
    logicalPath: WORKSPACE_LOCK_LOGICAL_PATH,
    expectedOutputRoot: ".",
    missing: "absent",
    provenance: "inspect",
  });
  return inspected.kind === "present" &&
    inspected.lock.items.some(({ owner }) =>
      owner !== undefined && "standardProfile" in owner && owner.standardProfile === "agent-instructions");
}

function outPathMapper(options: SkillsetOptions): OutPath {
  if (options.isolated !== true) return livePath;
  return (path) => posix.join(ISOLATED_OUT_ROOT, livePath(path));
}

function normalizeRepairOptions(
  repair: SkillsetRepairOptions | undefined,
  outPath: OutPath
): SkillsetRepairOptions | undefined {
  if (repair?.paths === undefined) return repair;
  const paths = repair.paths.map((path) => {
    const normalized = posix
      .normalize(path.trim().replaceAll("\\", "/"))
      .replace(/^\.\/+/, "");
    if (
      outPath === livePath ||
      normalized === ISOLATED_OUT_ROOT ||
      normalized.startsWith(`${ISOLATED_OUT_ROOT}/`)
    ) {
      return normalized;
    }
    return outPath(normalized).replaceAll("\\", "/");
  });
  return {
    ...repair,
    paths: [...new Set(paths)].sort(compareStrings),
  };
}

function renderDestination(outPath: OutPath, resolveOutputPath: OutputPathResolver): RenderDestination {
  return { mapPath: outPath, resolvePath: resolveOutputPath };
}

function mirroredRenderedFiles(
  rendered: readonly RenderedFile[],
  outPath: OutPath
): readonly RenderedFile[] {
  if (outPath === livePath) return rendered;
  return mapPlannedOutputPaths(rendered, outPath);
}

function mirroredOutputRoots(outputRoots: readonly string[], outPath: OutPath): readonly string[] {
  if (outPath === livePath) return outputRoots;
  return outputRoots.map((outputRoot) => outPath(outputRoot));
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const LOCK_TOP_LEVEL_KEYS = new Set<string>(GENERATED_LOCK_TOP_LEVEL_KEYS);
const LOCK_FEATURE_KEYS = new Set<string>(GENERATED_LOCK_FEATURE_KEYS);
const LOCK_ITEM_KEYS = new Set<string>(GENERATED_LOCK_ITEM_KEYS);

/**
 * Codex silently truncates AGENTS.md content beyond `project_doc_max_bytes`.
 * Warn before a generated AGENTS.md crosses the registry-pinned default.
 */
const CODEX_AGENTS_MAX_BYTES = codexAgentsMdFormat().projectDocMaxBytes;

function diagnoseLargeInstructionFiles(rendered: readonly RenderedFile[]): readonly SkillsetDiagnostic[] {
  const diagnostics: SkillsetDiagnostic[] = [];
  for (const file of rendered) {
    if (!isCodexAgentsMdPath(file.path)) continue;
    if (file.content.byteLength <= CODEX_AGENTS_MAX_BYTES) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "codex-agents-size",
      featureId: "project-instructions",
      message:
        `generated ${file.path} is ${file.content.byteLength} bytes, over Codex's default ` +
        `project_doc_max_bytes (${CODEX_AGENTS_MAX_BYTES}); Codex silently truncates beyond it. ` +
        "Split instructions across nested directories or raise project_doc_max_bytes.",
      outputPath: file.path,
      severity: "warning",
      target: "codex",
    }));
  }
  return diagnostics;
}

/**
 * Rule-scope warnings: an unmanaged `AGENTS.override.md` that Codex would read
 * instead of a generated `AGENTS.md` beside it, a scoped rule whose `paths:`
 * still repeats its scope directory from the old root-relative meaning, and a
 * scope directory that does not exist yet (often a typo).
 */
function diagnoseRuleScopes(graph: BuildGraph, rendered: readonly RenderedFile[]): readonly SkillsetDiagnostic[] {
  const diagnostics: SkillsetDiagnostic[] = [];
  if (graph.nativeRootRuleSource !== undefined && graph.root.targets.codex.enabled &&
      existsSync(join(graph.rootPath, "AGENTS.override.md"))) {
    diagnostics.push(skillsetDiagnostic({
      code: "codex-agents-override-shadow",
      featureId: "project-instructions",
      message: "unmanaged AGENTS.override.md shadows authored AGENTS.md; Codex reads only the first instruction file in a directory, so the authored guidance is ignored. Review and reconcile the two files.",
      outputPath: "AGENTS.md",
      severity: "warning",
      target: "codex",
    }));
  }
  for (const file of rendered) {
    if (file.path !== "AGENTS.md" && !file.path.endsWith("/AGENTS.md")) continue;
    const override = posix.join(posix.dirname(file.path), "AGENTS.override.md");
    if (!existsSync(join(graph.rootPath, override))) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "codex-agents-override-shadow",
      featureId: "project-instructions",
      message:
        `unmanaged ${override} shadows generated ${file.path}; Codex reads only the first instruction file ` +
        "in a directory, so the generated guidance is ignored. Fold the override into .skillset/rules/ or delete it.",
      outputPath: file.path,
      severity: "warning",
      target: "codex",
    }));
  }
  for (const file of rendered) {
    if (file.path !== "AGENTS.md" && !file.path.endsWith("/AGENTS.md")) continue;
    const frontPage = file.path === "AGENTS.md" ? graph.rules.find((rule) => rule.rootFrontPage) : undefined;
    const sources = reviewRuleSectionSources(
      new TextDecoder().decode(file.content),
      frontPage === undefined ? undefined : posix.normalize(relative(graph.rootPath, frontPage.sourcePath).replaceAll("\\", "/"))
    );
    if (sources.length < 2) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "codex-code-review-rules-duplicate",
      featureId: "project-instructions",
      message:
        `${file.path} gets a ## Code Review Rules section from each of ${sources.join(", ")}; ` +
        "Codex looks for one such section, and Skillset keeps them separate so each stays traceable to its source. " +
        "Move the review rules into one of these files.",
      outputPath: file.path,
      severity: "warning",
      target: "codex",
    }));
  }
  return [...diagnostics, ...diagnoseAuthoredScopes(graph)];
}

/** The rule-scope warnings that need no render, so lint can report them when it fails. */
export function diagnoseAuthoredScopes(graph: BuildGraph): readonly SkillsetDiagnostic[] {
  const diagnostics: SkillsetDiagnostic[] = [];
  for (const rule of graph.rules) {
    if (rule.scopeDir === "") continue;
    const sourcePath = posix.normalize(relative(graph.rootPath, rule.sourcePath).replaceAll("\\", "/"));
    for (const path of readablePaths(rule)) {
      if (path !== rule.scopeDir && !path.startsWith(`${rule.scopeDir}/`)) continue;
      diagnostics.push(skillsetDiagnostic({
        code: "rule-scope-path-double-prefix",
        message:
          `${sourcePath} paths: entry ${path} repeats its scope directory ${rule.scopeDir}; paths: is relative to the ` +
          `rule's directory, so this matches ${rule.scopeDir}/${path}. Drop the ${rule.scopeDir}/ prefix.`,
        path: sourcePath,
        severity: "warning",
      }));
    }
    if (rule.segments?.some((segment) => segment.classification !== "literal") === true) {
      if (rule.expandedScopes?.length === 0) diagnostics.push(skillsetDiagnostic({
        code: "rule-wildcard-scope-no-match",
        featureId: "rule-wildcard-scope-no-match",
        message: `${sourcePath} wildcard scope ${rule.scopeDir} matched no eligible directories; no AGENTS.md or root fallback was written`,
        path: sourcePath, severity: "warning",
      }));
      continue;
    }
    if (existsSync(join(graph.rootPath, rule.scopeDir))) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "rule-scope-directory-missing",
      message:
        `${sourcePath} governs ${rule.scopeDir}/, which does not exist yet; ${rule.scopeDir}/AGENTS.md is still ` +
        "written. Check the directory name if you did not mean to create it.",
      path: sourcePath,
      severity: "warning",
    }));
  }
  return diagnostics;
}

/** A `paths:` value the compiler cannot read fails the render, which reports it. */
function readablePaths(rule: SourceRule): readonly string[] {
  try {
    return readRulePaths(rule);
  } catch {
    return [];
  }
}

/** Every advisory read from a finished render; `skillset build` and lint share it. */
export async function diagnoseRenderedOutput(
  graph: BuildGraph,
  rendered: readonly RenderedFile[]
): Promise<readonly SkillsetDiagnostic[]> {
  return [
    ...rendered.flatMap((file) => file.mcpDiagnostics ?? []),
    ...diagnoseLargeInstructionFiles(rendered),
    ...await diagnosePreprocessSizes(graph, rendered),
    ...diagnoseRuleScopes(graph, rendered),
  ];
}

const AGENTS_SECTION_PATTERN =
  /^<([a-z_][a-z0-9_]*)\n {2}source="([^"]*)"\n {2}applies_to="[^"]*" >\n\n([\s\S]*?)\n\n<\/\1>$/gmu;

/**
 * Sources of the contributions to one generated AGENTS.md (the bare front page
 * and each rule section) that have a `## Code Review Rules` ATX heading outside
 * fenced code.
 */
function reviewRuleSectionSources(content: string, frontPageSource?: string): readonly string[] {
  const sources: string[] = [];
  // The RULES.md front page renders bare ahead of the sections in root AGENTS.md.
  const firstSection = content.search(/^<[a-z_][a-z0-9_]*\n {2}source="/mu);
  const frontPage = firstSection === -1 ? content : content.slice(0, firstSection);
  if (frontPageSource !== undefined && hasCodeReviewRulesHeading(frontPage)) sources.push(frontPageSource);
  for (const match of content.matchAll(AGENTS_SECTION_PATTERN)) {
    const [, , source = "", body = ""] = match;
    if (hasCodeReviewRulesHeading(body)) sources.push(unescapeXmlAttribute(source));
  }
  return sources;
}

function hasCodeReviewRulesHeading(markdown: string): boolean {
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    if (/^ {0,3}##[ \t]+Code Review Rules(?:[ \t]+#+)?[ \t]*$/u.test(line)) return true;
  }
  return false;
}

function unescapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

export type SkillsetBuildResult = SkillsetOperationResult<readonly RenderedFile[]> & {
  readonly outputState: SkillsetOutputStateEvidence;
  /** Per-path drift verdicts; present only when repair was requested. */
  readonly repair?: SkillsetRepairPlan;
};

/** @internal Renders the full live projection with the outcome metadata persisted by normal builds. */
export async function renderBuildGraphWithOutcomeMetadata(
  graph: BuildGraph
): Promise<readonly RenderedFile[]> {
  const projectCopies = createProjectCopyPlan(graph);
  const rendered = await renderBuildGraph(graph, undefined, undefined, projectCopies);
  const renderResults = collectRenderResults(graph, rendered, {
    projectCopies,
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(rendered.map((file) => file.path)),
    mapOutputPath: livePath,
  });
  const policyAdjustedRenderResults = applyUnsupportedDestinationPolicy(
    renderResults,
    graph.root.compile.unsupportedDestination
  );
  const instructionDiagnostics = [...diagnoseLargeInstructionFiles(rendered), ...diagnoseRuleScopes(graph, rendered), ...await diagnosePreprocessSizes(graph, rendered)];
  return withPersistedRenderResults(
    graph.root.outputs.skills,
    rendered,
    attachDiagnosticsToRenderResults(
      policyAdjustedRenderResults,
      instructionDiagnostics
    )
  );
}

export class SkillsetBuildBlockedError extends Error {
  readonly result: SkillsetBuildResult;

  constructor(result: SkillsetBuildResult) {
    super(`skillset: build blocked by ${result.outputState.blockers.map((blocker) => blocker.code).join(", ")}`);
    this.name = "SkillsetBuildBlockedError";
    this.result = result;
  }
}

export async function buildSkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<readonly RenderedFile[]> {
  const result = await buildSkillsetResult(rootPath, options);
  if (!result.ok) throw new SkillsetBuildBlockedError(result);
  return result.data;
}

export async function buildSkillsetResult(
  rootPath: string,
  options: SkillsetOptions = {},
  inspectionOptions: SkillsetBuildInspectionOptions = {}
): Promise<SkillsetBuildResult> {
  return buildSkillsetResultInternal(rootPath, options, {
    ...(inspectionOptions.sourceDrivenOutputPaths === undefined
      ? {}
      : { sourceDrivenOutputPaths: inspectionOptions.sourceDrivenOutputPaths }),
    ...(inspectionOptions.transactionOptions === undefined
      ? {}
      : { transactionOptions: inspectionOptions.transactionOptions }),
  });
}

/** @internal Write-authority seam used by source readiness after app analysis. */
export interface SkillsetBuildAuthorityHooks {
  readonly afterBackupPersistence?: () => Promise<void> | void;
  readonly afterBackupPlanning?: () => Promise<void> | void;
  /** Observe the exact projection graph; also supports deterministic output-race tests. */
  readonly afterRender?: (graph: BuildGraph) => Promise<void> | void;
  readonly beforeFinalWriteInspection?: () => Promise<void> | void;
}

/** Both sides of one output-wins edit must still match at build commit. */
interface ReconciliationInputs {
  readonly generated: { readonly path: string; readonly content: string };
  readonly sources: readonly { readonly path: string; readonly content: string }[];
}

export async function buildSkillsetResultWithAuthority(
  rootPath: string,
  options: SkillsetOptions,
  inspectionOptions: SkillsetBuildInspectionOptions & {
    readonly reconciliation?: ReconciliationInputs;
  },
  managedLockRepairPaths?: readonly string[],
  hooks: SkillsetBuildAuthorityHooks = {}
): Promise<SkillsetBuildResult> {
  return buildSkillsetResultInternal(rootPath, options, {
    ...(hooks.afterBackupPersistence === undefined
      ? {}
      : { afterBackupPersistence: hooks.afterBackupPersistence }),
    ...(hooks.afterBackupPlanning === undefined
      ? {}
      : { afterBackupPlanning: hooks.afterBackupPlanning }),
    ...(hooks.afterRender === undefined
      ? {}
      : { afterRender: hooks.afterRender }),
    ...(hooks.beforeFinalWriteInspection === undefined
      ? {}
      : { beforeFinalWriteInspection: hooks.beforeFinalWriteInspection }),
    ...(managedLockRepairPaths === undefined ? {} : { managedLockRepairPaths }),
    ...(inspectionOptions.reconciliation === undefined
      ? {}
      : { reconciliation: inspectionOptions.reconciliation }),
    ...(inspectionOptions.sourceDrivenOutputPaths === undefined
      ? {}
      : { sourceDrivenOutputPaths: inspectionOptions.sourceDrivenOutputPaths }),
    ...(inspectionOptions.transactionOptions === undefined
      ? {}
      : { transactionOptions: inspectionOptions.transactionOptions }),
  });
}

interface SkillsetBuildInternalOptions extends SkillsetBuildInspectionOptions {
  /** @internal Deterministic race injection after backup persistence. */
  readonly afterBackupPersistence?: () => Promise<void> | void;
  /** @internal Deterministic race injection after backup planning. */
  readonly afterBackupPlanning?: () => Promise<void> | void;
  readonly afterRender?: (graph: BuildGraph) => Promise<void> | void;
  /** @internal Deterministic race injection immediately before final inspection. */
  readonly beforeFinalWriteInspection?: () => Promise<void> | void;
  readonly managedLockRepairPaths?: readonly string[];
  readonly reconciliation?: ReconciliationInputs;
}

async function buildSkillsetResultInternal(
  rootPath: string,
  options: SkillsetOptions,
  inspectionOptions: SkillsetBuildInternalOptions
): Promise<SkillsetBuildResult> {
  if (options.isolated === true && inspectionOptions.reconciliation !== undefined) {
    throw new Error("skillset: exact write authority is unavailable for isolated builds");
  }
  // The projection has many exits; the repair plan is reported on every one of
  // them, so it is collected out of band rather than threaded through each.
  const collected: { repair?: SkillsetRepairPlan } = {};
  const result = await runBuildProjection(rootPath, options, inspectionOptions, collected);
  return collected.repair === undefined
    ? result
    : { ...result, repair: collected.repair };
}

async function runBuildProjection(
  rootPath: string,
  options: SkillsetOptions,
  inspectionOptions: SkillsetBuildInternalOptions,
  collected: { repair?: SkillsetRepairPlan }
): Promise<SkillsetBuildResult> {
  const graph = await loadBuildGraph(rootPath, options);
  await assertBuildProjection(graph, options);
  const diagnostics = [...graph.warnings.map(sourceWarningDiagnostic)];
  const pathContext = operationalPathContextForGraph(rootPath, graph, options);
  const resolveOutputPath = outputPathResolver(pathContext);
  const outPath = outPathMapper(options);
  const repair = normalizeRepairOptions(options.repair, outPath);
  const projectCopies = createProjectCopyPlan(graph);
  const allRendered = await renderBuildGraph(graph, renderDestination(outPath, resolveOutputPath), options.scopes, projectCopies);
  await inspectionOptions.afterRender?.(graph);
  const scopedRendered = scopedRenderedFiles(graph, allRendered, options.scopes);
  const renderResults = collectRenderResults(graph, allRendered, {
    projectCopies,
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(scopedRendered.map((file) => file.path)),
    mapOutputPath: outPath,
    scopes: options.scopes,
  });
  const policyAdjustedRenderResults = applyUnsupportedDestinationPolicy(renderResults, graph.root.compile.unsupportedDestination);
  enforceSoftPolicyHasUsableOutput(scopedRendered, policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
  enforceRenderResultPolicy(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
  diagnostics.push(...unsupportedDestinationPolicyDiagnostics(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination));
  const renderedWithoutOutcomeMetadata = mirroredRenderedFiles(scopedRendered, outPath);
  const instructionDiagnostics = await diagnoseRenderedOutput(graph, renderedWithoutOutcomeMetadata);
  diagnostics.push(...instructionDiagnostics);
  const renderResultsWithDiagnostics = attachDiagnosticsToRenderResults(policyAdjustedRenderResults, instructionDiagnostics);
  const rendered = withPersistedRenderResults(
    graph.root.outputs.skills,
    renderedWithoutOutcomeMetadata,
    renderResultsWithDiagnostics
  );
  const managedRoots = await managedOutputRootsForOperation(
    graph,
    options.scopes,
    rendered,
    outPath,
    resolveOutputPath
  );
  const liveOutputRoots = managedRoots.roots;
  const outputRoots = mirroredOutputRoots(liveOutputRoots, outPath);
  const includeWorkspaceLock = includesProjectScope(options.scopes);
  const expectedPaths = new Set(rendered.map((file) => file.path));
  const previousManagedState = await readManagedOutputState(rootPath, liveOutputRoots, includeWorkspaceLock, outPath, resolveOutputPath, displayPathMapper(pathContext), managedRoots.strictRoots, managedOutputProvenancePolicy(rendered));
  diagnostics.push(...await diagnoseDuplicateClaudeInstructions(rendered, previousManagedState.paths, outPath, resolveOutputPath, graph.nativeRootRuleSource !== undefined));
  diagnostics.push(...await diagnoseMissingManagedOutputs(rendered, previousManagedState.paths, resolveOutputPath));
  const inspectionArgs = {
    diagnostics,
    expected: new Map(rendered.map((file) => [file.path, file])),
    outputRoots,
    pathContext,
    previousManagedState,
    rendered,
    ...(repair === undefined ? {} : { repair }),
    resolveOutputPath,
    rootPath,
    ...(inspectionOptions.managedLockRepairPaths === undefined
      ? {}
      : { managedLockRepairPaths: inspectionOptions.managedLockRepairPaths }),
    ...(inspectionOptions.sourceDrivenOutputPaths === undefined
      ? {}
      : { sourceDrivenOutputPaths: inspectionOptions.sourceDrivenOutputPaths }),
  };
  const inspection = await inspectOutputPlan(inspectionArgs);
  if (inspection.repair !== undefined) collected.repair = inspection.repair;
  if (inspection.outputState.state === "blocked") {
    diagnostics.push(...inspection.preflightDiagnostics);
    return blockedBuildResult(
      rendered,
      diagnostics,
      inspection.outputState,
      renderResultsWithDiagnostics
    );
  }

  let writeInspection = inspection;
  if (inspectionOptions.managedLockRepairPaths !== undefined) {
    await inspectionOptions.beforeFinalWriteInspection?.();
    const finalManagedState = await readManagedOutputState(
      rootPath,
      liveOutputRoots,
      includeWorkspaceLock,
      outPath,
      resolveOutputPath,
      displayPathMapper(pathContext),
      managedRoots.strictRoots,
      managedOutputProvenancePolicy(rendered)
    );
    writeInspection = await inspectOutputPlan({
      ...inspectionArgs,
      previousManagedState: finalManagedState,
    });
    if (writeInspection.outputState.state === "blocked") {
      diagnostics.push(...writeInspection.preflightDiagnostics);
      return blockedBuildResult(
        rendered,
        diagnostics,
        writeInspection.outputState,
        renderResultsWithDiagnostics
      );
    }
  }

  // The full projection is inspected, but a path-scoped repair must also scope
  // every write-side effect: preimages, invalidation gates, backups, and the
  // final transaction. Unrelated managed edits remain visible to inspection
  // without being treated as if this repair would overwrite them.
  const scopedWrite = await scopeOutputRepairWrite({
    rendered,
    repairScope: writeInspection.repairScope,
    resolveOutputPath,
    staleManagedPaths: writeInspection.staleManagedPaths,
  });
  const writeRendered = scopedWrite.rendered;
  const writeStale = scopedWrite.staleManagedPaths;
  const backupPlan = await planOutputBackups(
    rootPath,
    writeRendered,
    writeStale,
    writeInspection.managedState,
    resolveOutputPath
  );
  await inspectionOptions.afterBackupPlanning?.();
  const writePreimages = new Map(
    backupPlan.preimages.map((preimage) => [preimage.targetPath, preimage])
  );
  const partialPreimageInvalidations = invalidatedPartialPreimages(writeRendered, writePreimages);
  if (partialPreimageInvalidations.length > 0) {
    const partialDiagnostics = partialPreimageInvalidations.map(outputWriteInvalidatedDiagnostic);
    diagnostics.push(...partialDiagnostics);
    return blockedBuildResult(
      rendered,
      diagnostics,
      classifyWriteSafety(
        writeInspection.outputState,
        partialDiagnostics,
        writeInspection.managedState.paths.size,
        inspectionOptions.sourceDrivenOutputPaths ?? []
      ),
      renderResultsWithDiagnostics
    );
  }
  const planInvalidationDiagnostics = (
    await invalidatedOutputWritePaths(writePreimages, resolveOutputPath)
  ).map(outputWriteInvalidatedDiagnostic);
  if (planInvalidationDiagnostics.length > 0) {
    diagnostics.push(...planInvalidationDiagnostics);
    return blockedBuildResult(
      rendered,
      diagnostics,
      classifyWriteSafety(
        writeInspection.outputState,
        planInvalidationDiagnostics,
        writeInspection.managedState.paths.size,
        inspectionOptions.sourceDrivenOutputPaths ?? []
      ),
      renderResultsWithDiagnostics
    );
  }
  const plannedSafetyDiagnostics = diagnoseOutputBackupPlan(backupPlan);
  const plannedWriteOutputState = classifyWriteSafety(
    writeInspection.outputState,
    plannedSafetyDiagnostics,
    writeInspection.managedState.paths.size,
    inspectionOptions.sourceDrivenOutputPaths ?? []
  );
  if (plannedWriteOutputState.state === "blocked") {
    diagnostics.push(...plannedSafetyDiagnostics);
    return blockedBuildResult(
      rendered,
      diagnostics,
      plannedWriteOutputState,
      renderResultsWithDiagnostics
    );
  }
  const safety = await persistOutputBackupPlan(rootPath, backupPlan);
  await inspectionOptions.afterBackupPersistence?.();
  const persistedPlanInvalidationDiagnostics = (
    await invalidatedOutputWritePaths(writePreimages, resolveOutputPath)
  ).map(outputWriteInvalidatedDiagnostic);
  if (persistedPlanInvalidationDiagnostics.length > 0) {
    if (safety.backup !== undefined) {
      await discardOutputBackup(rootPath, safety.backup);
    }
    diagnostics.push(...persistedPlanInvalidationDiagnostics);
    return blockedBuildResult(
      rendered,
      diagnostics,
      classifyWriteSafety(
        writeInspection.outputState,
        persistedPlanInvalidationDiagnostics,
        writeInspection.managedState.paths.size,
        inspectionOptions.sourceDrivenOutputPaths ?? []
      ),
      renderResultsWithDiagnostics
    );
  }
  diagnostics.push(...safety.diagnostics);
  const writeOutputState = classifyWriteSafety(
    writeInspection.outputState,
    safety.diagnostics,
    writeInspection.managedState.paths.size,
    inspectionOptions.sourceDrivenOutputPaths ?? []
  );
  if (writeOutputState.state === "blocked") {
    return blockedBuildResult(
      rendered,
      diagnostics,
      writeOutputState,
      renderResultsWithDiagnostics,
      safety.backup
    );
  }

  const writeAll = graph.root.compile.build === "all";
  let summary: SkillsetWriteSummary;
  if (options.isolated !== true) {
    const { deletedPaths, writtenPaths } = await applyRenderedFileTransaction(
      rootPath,
      writeRendered,
      writeStale,
      writePreimages,
      resolveOutputPath,
      writeAll,
      inspectionOptions.transactionOptions,
      graph.nativeRootRuleSource,
      preservesAuthoredConfig(writeInspection.repairScope, options.scopes),
      inspectionOptions.reconciliation
    );
    summary = writeSummary(writtenPaths, deletedPaths);
  } else if (writeRendered.some((file) =>
    file.partialOwnership === "settings-entry" && writePreimages.get(file.path)?.state === "present"
  )) {
    // An existing mirror entry can be hard-linked to a second settings path
    // or the live tree. Stage replacements and the lock in one transaction,
    // keeping the mirror prefix on reports but outside the transaction root.
    const mirrorRoot = resolveOutputPath(ISOLATED_OUT_ROOT);
    const local = (path: string) => relative(mirrorRoot, resolveOutputPath(path)).split(sep).join("/");
    const { deletedPaths, writtenPaths } = await applyRenderedFileTransaction(
      mirrorRoot,
      writeRendered.map((file) => ({ ...file, path: local(file.path) })),
      writeStale.map(local),
      new Map([...writePreimages].map(([path, before]) => [local(path), before])),
      (path) => resolveOutputPath(outPath(path)),
      writeAll,
      inspectionOptions.transactionOptions
    );
    summary = writeSummary(writtenPaths.map(outPath), deletedPaths.map(outPath));
  } else {
    const deletedPaths = await removeStaleGeneratedFiles(
      new Set(writeStale), expectedPaths, writePreimages, resolveOutputPath
    );
    const writtenPaths = writeAll
      ? await writeRenderedFiles(writeRendered, writePreimages, resolveOutputPath)
      : await writeChangedRenderedFiles(writeRendered, writeInspection.actualPaths, writePreimages, resolveOutputPath);
    summary = writeSummary(writtenPaths, deletedPaths);
  }
  return buildResult(rendered, diagnostics, writeOutputState, renderResultsWithDiagnostics, withBackupSummary(summary, safety.backup));
}

/**
 * A named repair, or a build scoped away from repo output, writes only its
 * selected generated files, never the authored manifest. Native discovery
 * still applies; the next repo-scoped build records it.
 */
function preservesAuthoredConfig(
  repairScope: unknown,
  scopes: readonly BuildScope[] | undefined
): boolean {
  return repairScope !== undefined || (scopes !== undefined && !scopes.includes("repo"));
}

function invalidatedPartialPreimages(
  rendered: readonly RenderedFile[],
  preimages: ReadonlyMap<string, OutputWritePreimage>
): readonly string[] {
  return rendered
    .filter((file) => file.partialOwnership === "settings-entry" && file.partialSourceHash !== undefined)
    .filter((file) => {
      const preimage = preimages.get(file.path);
      if (preimage === undefined) return true;
      const currentHash = preimage.state === "absent" ? "absent" : hashBytes(preimage.content);
      return currentHash !== file.partialSourceHash;
    })
    .map((file) => file.path)
    .sort(compareStrings);
}

function hashBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export interface SkillsetDiff {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly missing: readonly string[];
  readonly removed: readonly string[];
}

interface OutputPlanInspection {
  readonly actualPaths: ReadonlySet<string>;
  readonly diff: SkillsetDiff;
  readonly managedState: ManagedOutputState;
  readonly outputState: SkillsetOutputStateEvidence;
  readonly preflightDiagnostics: readonly SkillsetDiagnostic[];
  /** Per-path drift verdicts; present only when repair was requested. */
  readonly repair?: SkillsetRepairPlan;
  /** Normalized, lock-item-expanded paths a scoped repair may write. */
  readonly repairScope?: ReadonlySet<string>;
  readonly staleManagedPaths: readonly string[];
}

async function inspectOutputPlan(args: {
  readonly diagnostics: readonly SkillsetDiagnostic[];
  readonly expected: ReadonlyMap<string, RenderedFile>;
  readonly managedLockRepairPaths?: readonly string[];
  readonly outputRoots: readonly string[];
  readonly pathContext: OperationalPathContext;
  readonly previousManagedState: ManagedOutputState;
  readonly rendered: readonly RenderedFile[];
  readonly repair?: SkillsetRepairOptions;
  readonly resolveOutputPath: OutputPathResolver;
  readonly rootPath: string;
  readonly sourceDrivenOutputPaths?: readonly string[];
}): Promise<OutputPlanInspection> {
  const actualPathList = await listGeneratedFiles(args.pathContext, args.outputRoots, args.rendered, args.previousManagedState.paths, args.resolveOutputPath);
  const actualPaths = new Set(actualPathList);
  const staleManagedPaths = stalePlannedOutputPaths(args.previousManagedState.paths, args.rendered)
    .filter((path) => !args.previousManagedState.partialPaths.has(path))
    .filter((path) => actualPaths.has(path));
  // Read from managed roots or written by this render, never told by name: a skill can ship a lock as an example.
  const lockPaths = new Set([
    ...args.previousManagedState.lockPaths,
    ...args.rendered.filter((file) => file.isGeneratedLock === true).map((file) => file.path),
  ]);
  const added: string[] = [];
  const changed: string[] = [];
  const missing: string[] = [];
  const removed: string[] = [];
  const changedLocks = new Map<
    string,
    { readonly current: Uint8Array; readonly expected: Uint8Array }
  >();

  for (const file of args.rendered) {
    if (!actualPaths.has(file.path)) {
      if (args.previousManagedState.paths.has(file.path)) {
        missing.push(file.path);
      } else {
        added.push(file.path);
      }
      continue;
    }
    const current = await readFile(args.resolveOutputPath(file.path));
    if (!bytesEqual(current, file.content) || !(await generatedFileOnDiskMatchesMode(args.resolveOutputPath(file.path), file))) {
      changed.push(file.path);
      if (file.isGeneratedLock === true) {
        changedLocks.set(file.path, { current, expected: file.content });
      }
    }
  }
  for (const path of actualPathList) {
    if (!args.previousManagedState.paths.has(path)) continue;
    if (!args.expected.has(path)) removed.push(path);
  }

  const diff: SkillsetDiff = {
    added: added.sort(compareStrings),
    changed: changed.sort(compareStrings),
    missing: missing.sort(compareStrings),
    removed: removed.sort(compareStrings),
  };
  const sourceDrivenPayloadChanges = new Set([
    ...diff.added.filter((path) => !lockPaths.has(path)),
    ...diff.changed.filter((path) =>
      !lockPaths.has(path) && !args.previousManagedState.editedPaths.has(path)
    ),
    ...diff.removed.filter((path) =>
      !lockPaths.has(path) && !args.previousManagedState.editedPaths.has(path)
    ),
  ]);
  const removedPayloadChanges = new Set(
    diff.removed.filter((path) => !lockPaths.has(path))
  );
  const lockProvenanceStates = new Map(
    [...changedLocks].map(([path, contents]) => [
      path,
      args.previousManagedState.hasBaseline
        ? classifyLockProvenance(
            path,
            contents.current,
            contents.expected,
            sourceDrivenPayloadChanges,
            removedPayloadChanges,
            args.previousManagedState.editedPaths
          )
        : "trusted",
    ] as const)
  );
  const untrustedLockPaths = new Set(
    [...lockProvenanceStates]
      .filter(([, state]) => state !== "trusted")
      .map(([path]) => path)
  );
  const repairableLockPaths = [...lockProvenanceStates]
    .filter(([, state]) => isRepairableLockProvenance(state))
    .map(([path]) => path)
    .sort(compareStrings);
  const driftPathSet = new Set([
    ...diff.added,
    ...diff.changed,
    ...diff.missing,
    ...diff.removed,
  ]);
  const requestedLockRepairPaths = new Set(
    (args.managedLockRepairPaths ?? []).filter((path) => lockPaths.has(path))
  );
  const approvedLockRepairPaths = new Set(
    [...requestedLockRepairPaths].filter(
      (path) => isRepairableLockProvenance(lockProvenanceStates.get(path))
    )
  );
  const invalidatedLockRepairPaths = [
    ...requestedLockRepairPaths,
  ]
    .filter(
      (path) =>
        driftPathSet.has(path) &&
        !isRepairableLockProvenance(lockProvenanceStates.get(path))
    )
    .sort(compareStrings);
  const allManagedEditPaths = new Set([
    ...args.previousManagedState.editedPaths,
    ...untrustedLockPaths,
  ]);
  const invalidatedLockRepairSet = new Set(invalidatedLockRepairPaths);
  const unexpectedManagedEditPaths = args.managedLockRepairPaths === undefined
    ? []
    : [...allManagedEditPaths]
        .filter(
          (path) =>
            driftPathSet.has(path) &&
            !approvedLockRepairPaths.has(path) &&
            !invalidatedLockRepairSet.has(path)
        )
        .sort(compareStrings);
  const effectiveManagedEditPaths = new Set(allManagedEditPaths);
  if (args.managedLockRepairPaths !== undefined) {
    for (const path of approvedLockRepairPaths) {
      effectiveManagedEditPaths.delete(path);
    }
  }
  const managedState = {
    ...args.previousManagedState,
    editedPaths: effectiveManagedEditPaths,
  };
  const selectableRepairPaths = new Set(
    [...managedState.paths, ...args.expected.keys()].filter(
      (path) => !lockPaths.has(path)
    )
  );
  const unmatchedRepairPaths = (args.repair?.paths ?? []).filter(
    (path) => !selectableRepairPaths.has(path)
  );
  const repairScope =
    args.repair?.paths === undefined
      ? undefined
      : await expandOutputRepairScope({
          rendered: args.rendered,
          repairPaths: args.repair.paths,
          resolveOutputPath: args.resolveOutputPath,
        });
  const repair = args.repair === undefined
    ? undefined
    : inspectOutputRepairPlan({
        actualPaths,
        changedPaths: diff.changed,
        expected: args.expected,
        managedState,
        repair: args.repair,
        scope: repairScope,
      });
  const backupScope = await scopeOutputRepairWrite({
    rendered: args.rendered,
    repairScope,
    resolveOutputPath: args.resolveOutputPath,
    staleManagedPaths,
  });
  const preflightDiagnostics = [
    ...await diagnoseOutputBackupPreflight(
      args.rootPath,
      backupScope.rendered,
      backupScope.staleManagedPaths,
      managedState,
      args.resolveOutputPath
    ),
    ...(repair?.refused ?? []).map(managedOutputDivergedDiagnostic),
    ...(repair?.preserved ?? []).map(managedOutputEditPreservedDiagnostic),
    ...(repair?.lockUntrusted ?? []).map(managedLockUntrustedDiagnostic),
    ...unmatchedRepairPaths.map(unmanagedRepairPathDiagnostic),
    ...repairableLockPaths.map((path) =>
      lockProvenanceStates.get(path) === "migration"
        ? managedLockIntegrityMigrationDiagnostic(path)
        : managedLockProvenanceStaleDiagnostic(path)
    ),
    ...invalidatedLockRepairPaths.map(
      managedLockRepairInvalidatedDiagnostic
    ),
    ...unexpectedManagedEditPaths.map(
      managedOutputWriteInvalidatedDiagnostic
    ),
  ];
  const outputChanges = new Set([
    ...diff.missing,
    ...diff.changed.filter((path) => managedState.editedPaths.has(path)),
    ...diff.removed.filter((path) => managedState.editedPaths.has(path)),
  ]);
  const candidateSourceChanges = [...diff.added, ...diff.changed, ...diff.removed]
    .filter((path) => !outputChanges.has(path));
  const blockers = outputBlockers(
    [...args.diagnostics, ...preflightDiagnostics],
    managedState.paths.size,
    args.sourceDrivenOutputPaths ?? []
  );
  const blockedPaths = new Set(blockers.flatMap((blocker) => blocker.path === undefined ? [] : [blocker.path]));
  const sourceChanges = candidateSourceChanges.filter((path) => !blockedPaths.has(path));

  return {
    actualPaths,
    diff,
    managedState,
    outputState: classifySkillsetOutputState({
      blockers,
      hasBaseline: managedState.hasBaseline,
      outputChanges: [...outputChanges],
      sourceChanges,
    }),
    preflightDiagnostics,
    ...(repair === undefined ? {} : { repair }),
    ...(repairScope === undefined ? {} : { repairScope }),
    staleManagedPaths,
  };
}

function unmanagedRepairPathDiagnostic(outputPath: string): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "repair-path-unmanaged",
    featureId: "output-repair",
    message:
      "the requested repair path does not resolve to a managed generated output",
    outputPath,
    severity: "error",
  });
}

function managedOutputDivergedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-output-diverged",
    featureId: "output-repair",
    message:
      "generated output and its source both changed since the lock; port the output edit into source, rebuild, and rerun",
    outputPath,
    severity: "error",
  });
}

function managedLockUntrustedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-lock-untrusted",
    featureId: "output-repair",
    message:
      "the lock records no verdict for this output, so a repair cannot tell a stale output from a hand-edited one; rebuild the lock with skillset build --yes, then rerun the repair",
    outputPath,
    severity: "error",
  });
}

function managedOutputEditPreservedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-output-edit-preserved",
    featureId: "output-repair",
    message:
      "generated output was hand-edited and its source was not; carry the edit into the authoring source with skillset explain, or rerun with --discard-edits to overwrite it",
    outputPath,
    severity: "error",
  });
}


function outputBlockers(
  diagnostics: readonly SkillsetDiagnostic[],
  managedOutputCount: number,
  sourceDrivenOutputPaths: readonly string[]
): SkillsetOutputStateEvidence["blockers"] {
  return diagnostics
    .filter((diagnostic) =>
      diagnostic.severity === "error" ||
      (diagnostic.code === "unmanaged-output-collision" &&
        !isEstablishedSourceDrivenOutput(
          diagnostic.outputPath ?? diagnostic.path,
          managedOutputCount,
          sourceDrivenOutputPaths
        ))
    )
    .map((diagnostic) => ({
      code: diagnostic.code,
      ...(diagnostic.outputPath === undefined && diagnostic.path === undefined ? {} : { path: diagnostic.outputPath ?? diagnostic.path }),
    }));
}

function classifyWriteSafety(
  inspected: SkillsetOutputStateEvidence,
  diagnostics: readonly SkillsetDiagnostic[],
  managedOutputCount: number,
  sourceDrivenOutputPaths: readonly string[]
): SkillsetOutputStateEvidence {
  const blockers = [
    ...inspected.blockers,
    ...outputBlockers(
      diagnostics,
      managedOutputCount,
      sourceDrivenOutputPaths
    ),
  ];
  const blockedPaths = new Set(
    blockers.flatMap((blocker) => blocker.path === undefined ? [] : [blocker.path])
  );
  return classifySkillsetOutputState({
    blockers,
    hasBaseline: inspected.hasBaseline,
    outputChanges: inspected.outputChanges,
    sourceChanges: inspected.sourceChanges.filter((path) => !blockedPaths.has(path)),
  });
}

type LockProvenanceState = "migration" | "repairable" | "trusted" | "unsafe";

function isRepairableLockProvenance(
  state: LockProvenanceState | undefined
): boolean {
  return state === "migration" || state === "repairable";
}

function classifyLockProvenance(
  path: string,
  current: Uint8Array,
  expected: Uint8Array,
  sourceDrivenPayloadChanges: ReadonlySet<string>,
  removedPayloadChanges: ReadonlySet<string>,
  editedOutputPaths: ReadonlySet<string>
): LockProvenanceState {
  const currentLock = JSON.parse(textDecoder.decode(current)) as unknown;
  const expectedLock = JSON.parse(textDecoder.decode(expected)) as unknown;
  if (!isJsonRecord(currentLock) || !isJsonRecord(expectedLock)) return "unsafe";
  try {
    parseGeneratedLock(currentLock, `generated lock ${path}`, {
      provenance: "inspect",
    });
    parseGeneratedLock(expectedLock, `generated lock ${path}`);
  } catch {
    return "unsafe";
  }
  if (currentLock.generatedBy !== expectedLock.generatedBy) return "unsafe";
  if (Object.keys(currentLock).some((key) => !LOCK_TOP_LEVEL_KEYS.has(key))) {
    return "unsafe";
  }
  if (hasUnknownFixedShapeLockFields(currentLock)) return "unsafe";
  const legacySchemaMigration =
    (currentLock.schemaVersion === 1 || currentLock.schemaVersion === 2) &&
    expectedLock.schemaVersion === 3 &&
    hasCoherentLegacyIntegrity(path, currentLock, editedOutputPaths);
  // Adding or dropping a shared bundle can switch between v5 and v6.
  // Both carry per-entry provenance and replace a verified v4 lock in place.
  const perEntryProvenanceMigration =
    (currentLock.schemaVersion === 4 || usesPerEntryProvenance(currentLock)) &&
    usesPerEntryProvenance(expectedLock);
  if (
    !legacySchemaMigration &&
    !perEntryProvenanceMigration &&
    currentLock.schemaVersion !== expectedLock.schemaVersion
  ) {
    return "unsafe";
  }
  // A v5 or newer lock always carries per-entry provenance; one stripped of it is
  // damaged, never an unhashed legacy lock awaiting migration.
  if (usesPerEntryProvenance(currentLock) && !hasLockProvenanceFields(currentLock)) {
    return "repairable";
  }
  if (hasLockProvenanceFields(currentLock)) {
    if (!hasValidLockProvenance(currentLock)) return "repairable";
    return bytesEqual(
      current,
      textEncoder.encode(renderValidatedJson(currentLock, path))
    )
      ? "trusted"
      : "repairable";
  }
  if (
    !legacySchemaMigration &&
    (currentLock.schemaVersion === 2 ||
      currentLock.schemaVersion === 3 ||
      currentLock.schemaVersion === 4)
  ) {
    return "migration";
  }
  if (
    legacySchemaMigration &&
    hasLegacyTopLevelChanges(currentLock, expectedLock)
  ) {
    return "repairable";
  }

  // Top-level fields are derived from config, render results, or target
  // topology. Item provenance may also change from source, but only alongside
  // a tracked payload change; otherwise the lock itself is the untrusted side.
  if (JSON.stringify(currentLock.items) === JSON.stringify(expectedLock.items)) {
    return "trusted";
  }
  if (
    legacySchemaMigration &&
    lockItemsWithoutGeneratedIntegrity(currentLock) ===
      lockItemsWithoutGeneratedIntegrity(expectedLock)
  ) {
    return "trusted";
  }
  const outputRoot = outputRootForLockPath(path);
  const currentItems = lockItemsByIdentity(currentLock);
  const expectedItems = lockItemsByIdentity(expectedLock);
  for (const identity of new Set([...currentItems.keys(), ...expectedItems.keys()])) {
    const currentGroup = currentItems.get(identity) ?? [];
    const expectedGroup = expectedItems.get(identity) ?? [];
    if (JSON.stringify(currentGroup) === JSON.stringify(expectedGroup)) continue;
    const trackedPaths = new Set(
      [...currentGroup, ...expectedGroup]
        .flatMap((item) => [...outputPathsForLockItem(outputRoot, item)])
    );
    if (
      expectedGroup.length === 0 &&
      currentGroup.length > 0 &&
      [...removedPayloadChanges].some((payloadPath) => trackedPaths.has(payloadPath))
    ) {
      continue;
    }
    if (![...sourceDrivenPayloadChanges].some((payloadPath) => trackedPaths.has(payloadPath))) {
      return "repairable";
    }
  }
  return "trusted";
}

function managedLockProvenanceStaleDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-lock-provenance-stale",
    featureId: "output-safety",
    message:
      "managed lock differs only in recognized generated provenance; an explicit repair may rebuild it",
    outputPath,
    severity: "warning",
  });
}

function managedLockIntegrityMigrationDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-lock-integrity-migration",
    featureId: "output-safety",
    message:
      "managed v2 lock does not include verifiable lock integrity provenance; run skillset build --yes to migrate it, with the previous lock backed up before writing",
    outputPath,
    severity: "warning",
  });
}

function managedLockRepairInvalidatedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-lock-repair-invalidated",
    featureId: "output-safety",
    message:
      "managed lock no longer matches the approved repair evidence; rerun inspection before writing",
    outputPath,
    severity: "error",
  });
}

function managedOutputWriteInvalidatedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "managed-output-write-invalidated",
    featureId: "output-safety",
    message:
      "managed output changed after write safety approval; rerun inspection before writing",
    outputPath,
    severity: "error",
  });
}

function outputWriteInvalidatedDiagnostic(
  outputPath: string
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: "output-write-preimage-invalidated",
    featureId: "output-safety",
    message:
      "output changed after final write approval; rerun inspection before writing",
    outputPath,
    severity: "error",
  });
}

function hasUnknownFixedShapeLockFields(lock: JsonRecord): boolean {
  if (
    !isJsonRecord(lock.features) ||
    Object.keys(lock.features).some((key) => !LOCK_FEATURE_KEYS.has(key))
  ) {
    return true;
  }
  if (!Array.isArray(lock.items)) return true;
  return lock.items.some(
    (item) =>
      !isJsonRecord(item) ||
      Object.keys(item).some((key) => !LOCK_ITEM_KEYS.has(key))
  );
}

function hasCoherentLegacyIntegrity(
  path: string,
  lock: JsonRecord,
  editedOutputPaths: ReadonlySet<string>
): boolean {
  if (lock.schemaVersion === 2) {
    return hasCoherentLegacyV2Integrity(path, lock, editedOutputPaths);
  }
  return hasCoherentLegacyV1Integrity(path, lock, editedOutputPaths);
}

function hasCoherentLegacyV1Integrity(
  path: string,
  lock: JsonRecord,
  editedOutputPaths: ReadonlySet<string>
): boolean {
  const items = Array.isArray(lock.items) ? lock.items : [];
  if (items.length === 0) return false;
  const outputRoot = outputRootForLockPath(path);
  for (const item of items) {
    if (
      !isJsonRecord(item) ||
      item.fileModes !== undefined ||
      typeof item.outputHash !== "string"
    ) {
      return false;
    }
    if (
      [...outputPathsForLockItem(outputRoot, item)]
        .some((outputPath) => editedOutputPaths.has(outputPath))
    ) {
      return false;
    }
  }
  return true;
}

function hasCoherentLegacyV2Integrity(
  path: string,
  lock: JsonRecord,
  editedOutputPaths: ReadonlySet<string>
): boolean {
  const items = Array.isArray(lock.items) ? lock.items : [];
  const outputRoot = outputRootForLockPath(path);
  for (const item of items) {
    if (
      !isJsonRecord(item) ||
      !hasCoherentLegacyV2FileModes(item) ||
      typeof item.outputHash !== "string"
    ) {
      return false;
    }
    if (
      [...outputPathsForLockItem(outputRoot, item)]
        .some((outputPath) => editedOutputPaths.has(outputPath))
    ) {
      return false;
    }
  }
  return true;
}

function hasCoherentLegacyV2FileModes(item: JsonRecord): boolean {
  const { fileModes, files } = item;
  if (!Array.isArray(files) || !isJsonRecord(fileModes)) return false;
  if (!files.every((file): file is string => typeof file === "string" && file.length > 0)) {
    return false;
  }
  return files.every((file) => {
    const mode = fileModes[file];
    return mode === "0644" || mode === "0755";
  });
}

function lockItemsWithoutGeneratedIntegrity(lock: JsonRecord): string {
  const items = Array.isArray(lock.items) ? lock.items : [];
  return JSON.stringify(
    items.map((item) => {
      if (!isJsonRecord(item)) return item;
      return Object.fromEntries(
        Object.entries(item).filter(
          ([key]) => key !== "fileModes" && key !== "outputHash"
        )
      );
    })
  );
}

function hasLegacyTopLevelChanges(
  current: JsonRecord,
  expected: JsonRecord
): boolean {
  const legacyComparableMetadata = (lock: JsonRecord): string =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(lock)
          .filter(
          ([key]) =>
            key !== "items" &&
            key !== "provenanceHash" &&
            key !== "schemaVersion" &&
            key !== "standardProfileEvidence" &&
            key !== "selectedStandards"
          )
          .map(([key, value]) => [
            key,
            key === "renderResults" ? normalizeLegacyRenderResultSchemas(value) : value,
          ])
      )
    );
  return legacyComparableMetadata(current) !== legacyComparableMetadata(expected);
}

function normalizeLegacyRenderResultSchemas(value: JsonValue | undefined): JsonValue | undefined {
  if (!Array.isArray(value)) return value;
  return value.map((result) => parseRenderResult(result) as unknown as JsonValue);
}

function lockItemsByIdentity(
  lock: JsonRecord
): ReadonlyMap<string, readonly JsonRecord[]> {
  const groups = new Map<string, JsonRecord[]>();
  const items = Array.isArray(lock.items) ? lock.items : [];
  for (const item of items) {
    if (!isJsonRecord(item)) continue;
    const identity = JSON.stringify([
      item.kind,
      item.name,
      item.sourcePath,
      item.outputPath,
    ]);
    const group = groups.get(identity) ?? [];
    group.push(item);
    groups.set(identity, group);
  }
  return groups;
}

function isEstablishedSourceDrivenOutput(
  path: string | undefined,
  managedOutputCount: number,
  sourceDrivenOutputPaths: readonly string[]
): boolean {
  return path !== undefined &&
    managedOutputCount > 0 &&
    sourceDrivenOutputPaths.includes(path);
}

export type SkillsetDiffResult = SkillsetOperationResult<SkillsetDiff> & {
  readonly outputState: SkillsetOutputStateEvidence;
  /** Per-path drift verdicts; present only when repair was requested. */
  readonly repair?: SkillsetRepairPlan;
  readonly standardProfiles: readonly StandardProfileStatus[];
};

export interface SkillsetDiffInspectionOptions {
  readonly enforceRenderPolicy?: boolean;
  /** Paths proven source-driven by the calling analysis or operation. */
  readonly sourceDrivenOutputPaths?: readonly string[];
}

export interface SkillsetBuildInspectionOptions
  extends SkillsetDiffInspectionOptions {
  /** Deterministic fault injection for ordinary output transaction tests. @internal */
  readonly transactionOptions?: WorkspaceTransactionOptions;
}

/**
 * Compute the generated changes a build would make, without writing anything.
 * Backs `skillset diff` and `skillset status`.
 */
export async function diffSkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<SkillsetDiff> {
  return (await diffSkillsetResult(rootPath, options)).data;
}

export async function diffSkillsetResult(
  rootPath: string,
  options: SkillsetOptions = {},
  inspection: SkillsetDiffInspectionOptions = {}
): Promise<SkillsetDiffResult> {
  const graph = await loadBuildGraph(rootPath, options);
  await assertBuildProjection(graph, options);
  const diagnostics = [...graph.warnings.map(sourceWarningDiagnostic)];
  const pathContext = operationalPathContextForGraph(rootPath, graph, options);
  const resolveOutputPath = outputPathResolver(pathContext);
  const outPath = outPathMapper(options);
  const projectCopies = createProjectCopyPlan(graph);
  const allRendered = await renderBuildGraph(graph, renderDestination(outPath, resolveOutputPath), options.scopes, projectCopies);
  const scopedRendered = scopedRenderedFiles(graph, allRendered, options.scopes);
  const renderResults = collectRenderResults(graph, allRendered, {
    projectCopies,
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(scopedRendered.map((file) => file.path)),
    mapOutputPath: outPath,
    scopes: options.scopes,
  });
  const policyAdjustedRenderResults = applyUnsupportedDestinationPolicy(renderResults, graph.root.compile.unsupportedDestination);
  if (inspection.enforceRenderPolicy !== false) {
    enforceSoftPolicyHasUsableOutput(scopedRendered, policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
    enforceRenderResultPolicy(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
  }
  diagnostics.push(...unsupportedDestinationPolicyDiagnostics(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination));
  const renderedWithoutOutcomeMetadata = mirroredRenderedFiles(scopedRendered, outPath);
  const instructionDiagnostics = await diagnoseRenderedOutput(graph, renderedWithoutOutcomeMetadata);
  diagnostics.push(...instructionDiagnostics);
  const renderResultsWithDiagnostics = attachDiagnosticsToRenderResults(policyAdjustedRenderResults, instructionDiagnostics);
  const rendered = withPersistedRenderResults(
    graph.root.outputs.skills,
    renderedWithoutOutcomeMetadata,
    renderResultsWithDiagnostics
  );
  const expected = new Map(rendered.map((file) => [file.path, file]));
  const managedRoots = await managedOutputRootsForOperation(
    graph,
    options.scopes,
    rendered,
    outPath,
    resolveOutputPath
  );
  const liveOutputRoots = managedRoots.roots;
  const outputRoots = mirroredOutputRoots(liveOutputRoots, outPath);
  const includeWorkspaceLock = includesProjectScope(options.scopes);
  const previousManagedState = await readManagedOutputState(rootPath, liveOutputRoots, includeWorkspaceLock, outPath, resolveOutputPath, displayPathMapper(pathContext), managedRoots.strictRoots, managedOutputProvenancePolicy(rendered));
  diagnostics.push(...await diagnoseDuplicateClaudeInstructions(rendered, previousManagedState.paths, outPath, resolveOutputPath, graph.nativeRootRuleSource !== undefined));
  const inspectionResult = await inspectOutputPlan({
    diagnostics,
    expected,
    outputRoots,
    pathContext,
    previousManagedState,
    rendered,
    ...(options.repair === undefined ? {} : { repair: options.repair }),
    resolveOutputPath,
    rootPath,
    ...(inspection.sourceDrivenOutputPaths === undefined
      ? {}
      : { sourceDrivenOutputPaths: inspection.sourceDrivenOutputPaths }),
  });
  diagnostics.push(...inspectionResult.preflightDiagnostics);
  return {
    data: inspectionResult.diff,
    diagnostics,
    outputState: inspectionResult.outputState,
    ...(inspectionResult.repair === undefined
      ? {}
      : { repair: inspectionResult.repair }),
    renderResults: renderResultsWithDiagnostics,
    standardProfiles: standardProfileStatuses(
      graph.standardProjections,
      options.scopes
    ),
    ok: inspectionResult.outputState.state !== "blocked",
    operation: "diff",
    writes: {
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    },
  };
}

export async function verifySkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<CheckResult> {
  const result = await verifySkillsetResult(rootPath, options);
  if (!result.ok) {
    throw new Error(`skillset: generated output is not current\n${result.data.failures.join("\n")}`);
  }
  return result.data;
}

export type SkillsetVerifyResult = SkillsetOperationResult<CheckResult> & {
  readonly outputState: SkillsetOutputStateEvidence;
};

export async function verifySkillsetResult(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<SkillsetVerifyResult> {
  const graph = await loadBuildGraph(rootPath, options);
  await assertBuildProjection(graph, options);
  const diagnostics = [...graph.warnings.map(sourceWarningDiagnostic)];
  const pathContext = operationalPathContextForGraph(rootPath, graph, options);
  const resolveOutputPath = outputPathResolver(pathContext);
  const outPath = outPathMapper(options);
  const projectCopies = createProjectCopyPlan(graph);
  const allRendered = await renderBuildGraph(graph, renderDestination(outPath, resolveOutputPath), options.scopes, projectCopies);
  const scopedRendered = scopedRenderedFiles(graph, allRendered, options.scopes);
  const renderResults = collectRenderResults(graph, allRendered, {
    projectCopies,
    claudeMarketplacePlugins: await claudeMarketplaceSourcePlugins(graph),
    includedPaths: new Set(scopedRendered.map((file) => file.path)),
    mapOutputPath: outPath,
    scopes: options.scopes,
  });
  const policyAdjustedRenderResults = applyUnsupportedDestinationPolicy(renderResults, graph.root.compile.unsupportedDestination);
  enforceSoftPolicyHasUsableOutput(scopedRendered, policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
  enforceRenderResultPolicy(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination);
  diagnostics.push(...unsupportedDestinationPolicyDiagnostics(policyAdjustedRenderResults, graph.root.compile.unsupportedDestination));
  const renderedWithoutOutcomeMetadata = mirroredRenderedFiles(scopedRendered, outPath);
  const instructionDiagnostics = await diagnoseRenderedOutput(graph, renderedWithoutOutcomeMetadata);
  diagnostics.push(...instructionDiagnostics);
  const renderResultsWithDiagnostics = attachDiagnosticsToRenderResults(policyAdjustedRenderResults, instructionDiagnostics);
  const rendered = withPersistedRenderResults(
    graph.root.outputs.skills,
    renderedWithoutOutcomeMetadata,
    renderResultsWithDiagnostics
  );
  const expected = new Map(rendered.map((file) => [file.path, file]));
  const managedRoots = await managedOutputRootsForOperation(
    graph,
    options.scopes,
    rendered,
    outPath,
    resolveOutputPath
  );
  const liveOutputRoots = managedRoots.roots;
  const outputRoots = mirroredOutputRoots(liveOutputRoots, outPath);
  const includeWorkspaceLock = includesProjectScope(options.scopes);
  const previousManagedState = await readManagedOutputState(rootPath, liveOutputRoots, includeWorkspaceLock, outPath, resolveOutputPath, displayPathMapper(pathContext), managedRoots.strictRoots, managedOutputProvenancePolicy(rendered));
  diagnostics.push(...await diagnoseDuplicateClaudeInstructions(rendered, previousManagedState.paths, outPath, resolveOutputPath, graph.nativeRootRuleSource !== undefined));
  const inspection = await inspectOutputPlan({
    diagnostics,
    expected,
    outputRoots,
    pathContext,
    previousManagedState,
    rendered,
    resolveOutputPath,
    rootPath,
  });
  diagnostics.push(...inspection.preflightDiagnostics);
  const actualPaths = [...inspection.actualPaths];
  const actual = inspection.actualPaths;
  const failures: string[] = [];
  const driftDiagnostics: SkillsetDiagnostic[] = [];

  for (const file of rendered) {
    if (!actual.has(file.path)) {
      failures.push(
        previousManagedState.paths.has(file.path)
          ? `missing managed generated file: ${file.path}`
          : `missing generated file: ${file.path}`
      );
      driftDiagnostics.push(generatedDriftDiagnostic(
        previousManagedState.paths.has(file.path) ? "missing-managed" : "missing",
        file.path
      ));
      continue;
    }

    const outputPath = resolveOutputPath(file.path);
    const current = await readFile(outputPath);
    if (!bytesEqual(current, file.content)) {
      const message = versionDriftMessage(
        graph,
        file.path,
        current,
        file.content
      ) ?? `stale generated file: ${file.path}`;
      failures.push(message);
      driftDiagnostics.push(generatedDriftDiagnostic("changed", file.path, message));
      continue;
    }
    if (!(await generatedFileOnDiskMatchesMode(outputPath, file))) {
      const actualMode = supportsGeneratedFileModes()
        ? ((await stat(outputPath)).mode & 0o777).toString(8).padStart(4, "0")
        : formatGeneratedFileMode(file.mode);
      const message =
        `stale generated file mode: ${file.path}; expected ${formatGeneratedFileMode(file.mode)}, found ${actualMode}`;
      failures.push(message);
      driftDiagnostics.push(generatedDriftDiagnostic("changed", file.path, message));
    }
  }

  for (const path of actualPaths) {
    if (!previousManagedState.paths.has(path)) continue;
    if (!expected.has(path)) {
      failures.push(`stale generated file: ${path}`);
      driftDiagnostics.push(generatedDriftDiagnostic("removed", path));
    }
  }

  return {
    data: { checkedFiles: rendered.length, failures },
    diagnostics: [...diagnostics, ...driftDiagnostics],
    outputState: inspection.outputState,
    renderResults: renderResultsWithDiagnostics,
    ok: failures.length === 0 && inspection.outputState.state !== "blocked",
    operation: "verify",
    writes: {
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    },
  };
}

function generatedDriftDiagnostic(
  kind: "changed" | "missing" | "missing-managed" | "removed",
  path: string,
  message = generatedDriftMessage(kind, path)
): SkillsetDiagnostic {
  return skillsetDiagnostic({
    code: `generated-output-${kind}`,
    message,
    outputPath: path,
    severity: "error",
  });
}

function generatedDriftMessage(
  kind: "changed" | "missing" | "missing-managed" | "removed",
  path: string
): string {
  if (kind === "changed") return `stale generated file: ${path}`;
  if (kind === "missing") return `missing generated file: ${path}`;
  if (kind === "missing-managed") return `missing managed generated file: ${path}`;
  return `stale generated file: ${path}`;
}

function applyUnsupportedDestinationPolicy(
  renderResults: readonly SkillsetRenderResult[],
  unsupportedPolicy: UnsupportedDestinationPolicy
): readonly SkillsetRenderResult[] {
  if (unsupportedPolicy === "error") return renderResults;
  const policy = unsupportedDestinationRenderPolicy(unsupportedPolicy);
  return renderResults.map((outcome) => {
    if (!isSoftUnsupportedDestinationOutcome(outcome)) return outcome;
    return defineRenderResult({ ...outcome, policy });
  });
}

function unsupportedDestinationPolicyDiagnostics(
  renderResults: readonly SkillsetRenderResult[],
  unsupportedPolicy: UnsupportedDestinationPolicy
): readonly SkillsetDiagnostic[] {
  if (unsupportedPolicy === "error") return [];
  return renderResults
    .filter(isSoftUnsupportedDestinationOutcome)
    .map((outcome) => skillsetDiagnostic({
      code: `unsupported-destination-${unsupportedPolicy}`,
      featureId: outcome.featureId,
      message: unsupportedDestinationPolicyMessage(outcome, unsupportedPolicy),
      ...(outcome.sourcePath === undefined ? {} : { path: outcome.sourcePath }),
      severity: "warning",
      sourceUnit: outcome.sourceUnit,
      ...(outcome.target === undefined ? {} : { target: outcome.target }),
    }));
}

function unsupportedDestinationPolicyMessage(
  outcome: SkillsetRenderResult,
  unsupportedPolicy: UnsupportedDestinationPolicy
): string {
  const target = outcome.target ?? "workspace";
  const destination = outcome.destination === undefined ? "" : ` ${outcome.destination}`;
  const reason = outcome.reason ?? "no reason recorded";
  if (unsupportedPolicy === "warn") {
    return `unsupported destination warning: ${target}${destination} ${outcome.featureId} ${outcome.status}; ${reason}`;
  }
  if (unsupportedPolicy === "skip") {
    return `unsupported destination skipped: ${target}${destination} ${outcome.featureId} ${outcome.status}; ${reason}`;
  }
  return `unsupported destination forced: ${target}${destination} ${outcome.featureId} ${outcome.status}; ${reason}`;
}

function unsupportedDestinationRenderPolicy(
  unsupportedPolicy: UnsupportedDestinationPolicy
): SkillsetRenderResultPolicy {
  return `unsupported:${unsupportedPolicy}`;
}

function isSoftUnsupportedDestinationOutcome(outcome: SkillsetRenderResult): boolean {
  return outcome.status === "lossy" || outcome.status === "unsupported";
}

/**
 * Render results that block output derivation, using the same two rules the
 * build enforces (hard policy blocks, and soft policies with no usable output).
 */
export function renderPolicyBlockingResults(
  rendered: readonly RenderedFile[],
  renderResults: readonly SkillsetRenderResult[],
  unsupportedPolicy: UnsupportedDestinationPolicy
): readonly SkillsetRenderResult[] {
  const adjusted = applyUnsupportedDestinationPolicy(renderResults, unsupportedPolicy);
  try {
    enforceSoftPolicyHasUsableOutput(rendered, adjusted, unsupportedPolicy);
    enforceRenderResultPolicy(adjusted, unsupportedPolicy);
    return [];
  } catch (error) {
    if (error instanceof SkillsetRenderResultError) return error.renderResults;
    throw error;
  }
}

function enforceSoftPolicyHasUsableOutput(
  rendered: readonly RenderedFile[],
  renderResults: readonly SkillsetRenderResult[],
  unsupportedPolicy: UnsupportedDestinationPolicy
): void {
  if (unsupportedPolicy === "error") return;
  const softened = renderResults.filter(isSoftUnsupportedDestinationOutcome);
  if (softened.length === 0) return;
  if (rendered.some((file) => file.isGeneratedLock !== true)) return;
  throw new SkillsetRenderResultError(
    [
      `skillset: unsupported destination policy ${unsupportedPolicy} produced no usable target output`,
      "at least one non-lock output must remain so unsupported source cannot look synchronized",
    ].join("\n"),
    softened,
    "no-usable-output"
  );
}

function buildResult(
  rendered: readonly RenderedFile[],
  diagnostics: readonly SkillsetDiagnostic[],
  outputState: SkillsetOutputStateEvidence,
  renderResults: readonly SkillsetRenderResult[],
  writes: SkillsetWriteSummary
): SkillsetBuildResult {
  return {
    data: rendered,
    diagnostics,
    outputState,
    renderResults,
    ok: true,
    operation: "build",
    writes,
  };
}

function blockedBuildResult(
  rendered: readonly RenderedFile[],
  diagnostics: readonly SkillsetDiagnostic[],
  outputState: SkillsetOutputStateEvidence,
  renderResults: readonly SkillsetRenderResult[],
  backup?: OutputBackupSummary
): SkillsetBuildResult {
  return {
    data: rendered,
    diagnostics,
    outputState,
    renderResults,
    ok: false,
    operation: "build",
    writes: withBackupSummary(
      {
        deletedPaths: [],
        mode: "read",
        paths: [],
        writtenPaths: [],
      },
      backup
    ),
  };
}

function attachDiagnosticsToRenderResults(
  renderResults: readonly SkillsetRenderResult[],
  diagnostics: readonly SkillsetDiagnostic[]
): readonly SkillsetRenderResult[] {
  const outputDiagnostics = diagnostics.filter((diagnostic) => diagnostic.outputPath !== undefined);
  if (outputDiagnostics.length === 0) return renderResults;

  return renderResults.map((outcome) => {
    const outputPaths = new Set((outcome.outputs ?? []).map((output) => output.path));
    if (outputPaths.size === 0) return outcome;
    const matching = outputDiagnostics.filter((diagnostic) => {
      if (diagnostic.outputPath === undefined || !outputPaths.has(diagnostic.outputPath)) return false;
      if (diagnostic.target !== undefined && diagnostic.target !== outcome.target) return false;
      return diagnostic.featureId === undefined || diagnostic.featureId === outcome.featureId;
    });
    if (matching.length === 0) return outcome;
    return defineRenderResult({
      ...outcome,
      diagnostics: [
        ...(outcome.diagnostics ?? []),
        ...matching.map((diagnostic) => diagnosticRefForOutput(diagnostic)),
      ],
    });
  });
}

function diagnosticRefForOutput(diagnostic: SkillsetDiagnostic): {
  readonly code: string;
  readonly message: string;
  readonly path: string;
} {
  if (diagnostic.outputPath === undefined) {
    throw new Error("skillset: render result diagnostic ref requires an output path");
  }
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    path: diagnostic.outputPath,
  };
}

function withPersistedRenderResults(
  skillRoots: OutputConfig["skills"],
  rendered: readonly RenderedFile[],
  renderResults: readonly SkillsetRenderResult[]
): readonly RenderedFile[] {
  return rendered.map((file) => {
    if (file.isGeneratedLock !== true) return file;
    const lock = parseLockFile(file);
    const lockOutcomes = renderResultsForLock(file.path, lock, renderResults, skillRoots);
    const withoutHash: JsonRecord = {
      ...lock,
      ...(lockOutcomes.length === 0 ? {} : { renderResults: lockOutcomes as unknown as JsonValue }),
    };
    const value = withLockProvenance(withoutHash);
    return {
      ...file,
      content: textEncoder.encode(renderValidatedJson(value, file.path)),
    };
  });
}

function parseLockFile(file: RenderedFile): JsonRecord {
  const parsed = JSON.parse(textDecoder.decode(file.content)) as unknown;
  if (!isJsonRecord(parsed)) {
    throw new Error(`skillset: generated lock ${file.path} must be a JSON object`);
  }
  return parsed;
}

/** @internal Selects persisted outcomes using a lock's logical output identity. */
export function renderResultsForLock(
  lockPath: string,
  lock: JsonRecord,
  renderResults: readonly SkillsetRenderResult[],
  skillRoots?: OutputConfig["skills"]
): readonly SkillsetRenderResult[] {
  const target = typeof lock.target === "string" ? lock.target : undefined;
  const outputRoot = outputRootForLockPath(lockPath);
  const logicalOutputRoot =
    typeof lock.outputRoot === "string"
      ? lock.outputRoot.replaceAll("\\", "/")
      : outputRoot;
  const lockOutputs = outputPathsForLock(outputRoot, lock);
  return renderResults
    .filter((outcome) => {
      if (target !== undefined && target !== "workspace" && (outcome.target ?? "workspace") !== target) return false;
      const outputPaths = outcome.outputs?.map((output) => output.path) ?? [];
      if (outputPaths.length === 0) {
        if (outcome.outputRoot !== undefined) return outcome.outputRoot === logicalOutputRoot;
        if (logicalOutputRoot === ".") return true;
        return noOutputOutcomeBelongsToLock(outcome, logicalOutputRoot, lock, skillRoots);
      }
      return outputPaths.some((path) => lockOutputs.has(path));
    })
    .sort((left, right) =>
      compareStrings(
        `${left.sourceUnit}\0${left.target ?? ""}\0${left.featureId}\0${left.destination ?? ""}\0${left.status}\0${left.sourcePath ?? ""}`,
        `${right.sourceUnit}\0${right.target ?? ""}\0${right.featureId}\0${right.destination ?? ""}\0${right.status}\0${right.sourcePath ?? ""}`
      )
    );
}

function noOutputOutcomeBelongsToLock(
  outcome: SkillsetRenderResult,
  outputRoot: string,
  lock: JsonRecord,
  skillRoots: OutputConfig["skills"] | undefined
): boolean {
  if (
    outputRoot === DEFAULT_PLUGIN_OUTPUT_ROOT &&
    outcome.standardProfile === "agent-plugins-1.0" &&
    Array.isArray(lock.selectedStandards) &&
    lock.selectedStandards.includes("agent-plugins-1.0")
  ) {
    return true;
  }
  if (outcome.sourceUnit.startsWith("plugin.")) {
    // Scope exclusion describes this invocation, not the output root: an
    // unscoped build never emits it, so persisting it here would make scoped
    // and unscoped locks disagree.
    if (outcome.policy === "scope:excluded") return false;
    // A project copy owns just its selected skill. Only a package item can
    // claim omissions across the whole plugin, including unrendered features.
    return Array.isArray(lock.items) && lock.items.some((item) => {
      if (!isJsonRecord(item)) return false;
      if (item.kind === "plugin" && typeof item.name === "string") {
        return isPluginOwnedSelector(outcome.sourceUnit, item.name);
      }
      if (typeof item.plugin !== "string") return false;
      if (item.kind === "plugin-skill" && typeof item.name === "string") {
        return outcome.sourceUnit === selectorForPluginSkill(item.plugin, item.name);
      }
      return item.kind === "plugin-feature" && typeof item.feature === "string" &&
        outcome.sourceUnit === selectorForPluginFeature(item.plugin, item.feature);
    });
  }
  if (outcome.sourceUnit.startsWith("skill:")) {
    if (outcome.standardProfile === "agent-skills") {
      return outputRoot === AGENT_SKILLS_OUTPUT_ROOT;
    }
    return outcome.target !== undefined &&
      outputRoot === (skillRoots?.[outcome.target] ?? providerSkillsDirectory(outcome.target));
  }
  // Project agents use the workspace lock, already handled by the caller.
  return false;
}

function outputPathsForLock(outputRoot: string, lock: JsonRecord): ReadonlySet<string> {
  const items = Array.isArray(lock.items) ? lock.items : [];
  const paths = new Set<string>();
  for (const item of items) {
    if (!isJsonRecord(item)) continue;
    for (const path of outputPathsForLockItem(outputRoot, item)) paths.add(path);
  }
  return paths;
}

function outputPathsForLockItem(
  outputRoot: string,
  item: JsonRecord
): ReadonlySet<string> {
  let files: readonly string[] = [];
  if (Array.isArray(item.files) && item.files.every((entry) => typeof entry === "string")) {
    files = item.files;
  } else if (typeof item.outputPath === "string") {
    files = [item.outputPath];
  }
  return new Set(
    files.map((file) => join(outputRoot, file).replaceAll("\\", "/"))
  );
}

function outputRootForLockPath(lockPath: string): string {
  if (lockPath === "skillset.lock") return ".";
  return dirname(lockPath).replaceAll("\\", "/");
}

/**
 * Claude loads both project instruction placements and concatenates them, so
 * an unmanaged file at the placement Skillset did not render doubles the
 * generated guidance. Warn rather than fail: the unmanaged file is the
 * author's, and the build leaves it untouched.
 */
async function diagnoseDuplicateClaudeInstructions(
  rendered: readonly RenderedFile[],
  previousManagedPaths: ReadonlySet<string>,
  outPath: OutPath,
  resolveOutputPath: OutputPathResolver,
  nativeRootGuidance: boolean
): Promise<readonly SkillsetDiagnostic[]> {
  const renderedPaths = new Set(rendered.map((file) => file.path));
  const placements = Object.values(CLAUDE_PROJECT_INSTRUCTION_PATHS);
  // Native mode rejects RULES.md, so point at the authored root file instead.
  const frontPage = nativeRootGuidance ? "authored root AGENTS.md" : "RULES.md front page";
  const generated = placements.find((path) => renderedPaths.has(outPath(path)));
  if (generated === undefined) return [];
  const diagnostics: SkillsetDiagnostic[] = [];
  for (const other of placements) {
    const otherPath = outPath(other);
    if (other === generated || renderedPaths.has(otherPath)) continue;
    if (previousManagedPaths.has(otherPath)) continue;
    if (!(await exists(resolveOutputPath(otherPath)))) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "claude-instructions-duplicate-root",
      featureId: "project-instructions",
      message:
        `unmanaged ${other} sits beside generated ${generated}; Claude loads both and ` +
        `concatenates them, so the guidance is doubled. Remove ${other} or fold its content ` +
        `into the ${frontPage}.`,
      outputPath: otherPath,
      severity: "warning",
      target: "claude",
    }));
  }
  return diagnostics;
}

async function diagnoseMissingManagedOutputs(
  rendered: readonly RenderedFile[],
  previousManagedPaths: ReadonlySet<string>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly SkillsetDiagnostic[]> {
  const diagnostics: SkillsetDiagnostic[] = [];
  for (const file of rendered) {
    if (!previousManagedPaths.has(file.path)) continue;
    if (await exists(resolveOutputPath(file.path))) continue;
    diagnostics.push(skillsetDiagnostic({
      code: "managed-output-missing",
      featureId: "output-safety",
      message: `managed output is missing and will be regenerated: ${file.path}`,
      outputPath: file.path,
      severity: "warning",
    }));
  }
  return diagnostics;
}

async function writeRenderedFiles(
  rendered: readonly RenderedFile[],
  writePreimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const writtenPaths: string[] = [];
  for (const file of rendered) {
    const outputPath = resolveOutputPath(file.path);
    const preimage = await assertOutputWritePreimage(file.path, writePreimages, resolveOutputPath);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, file.content, {
      flag: preimage.state === "absent" ? "wx" : "w",
    });
    await applyGeneratedFileMode(outputPath, file);
    writtenPaths.push(file.path);
  }
  return writtenPaths.sort(compareStrings);
}

async function applyRenderedFileTransaction(
  rootPath: string,
  rendered: readonly RenderedFile[],
  staleManagedPaths: readonly string[],
  writePreimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver,
  writeAll: boolean,
  transactionOptions: WorkspaceTransactionOptions | undefined,
  nativeSource?: NativeRootRuleSource,
  /** A named repair writes only selected generated output, never authored configuration. */
  preserveAuthoredConfig = false,
  reconciliation?: ReconciliationInputs
): Promise<{
  readonly deletedPaths: readonly string[];
  readonly writtenPaths: readonly string[];
}> {
  const caseOnlyMoves: { readonly from: string; readonly to: string }[] = [];
  const missingCaseOnlyMoveSources = new Set<string>();
  for (const from of staleManagedPaths) {
    const target = rendered.find(
      (file) =>
        file.path !== from &&
        file.path.toLowerCase() === from.toLowerCase()
    );
    if (target === undefined) continue;
    if (await exists(resolveOutputPath(from))) {
      caseOnlyMoves.push({ from, to: target.path });
    } else {
      missingCaseOnlyMoveSources.add(from);
    }
  }
  const caseOnlyMoveSources = new Set(caseOnlyMoves.map((move) => move.from));
  const caseOnlyMoveTargets = new Set(caseOnlyMoves.map((move) => move.to));
  const writes: RenderedFile[] = [];
  for (const file of rendered) {
    const outputPath = resolveOutputPath(file.path);
    const existingEntry = !writeAll && !caseOnlyMoveTargets.has(file.path)
      ? await stat(outputPath).catch((error: unknown) => {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ENOTDIR")
          ) {
            return;
          }
          throw error;
        })
      : undefined;
    if (existingEntry?.isFile() === true) {
      const current = await readFile(outputPath);
      if (
        bytesEqual(current, file.content) &&
        await generatedFileOnDiskMatchesMode(outputPath, file)
      ) {
        continue;
      }
    }
    writes.push(file);
  }
  const configWrite = nativeSource !== undefined && !preserveAuthoredConfig &&
    nativeSource.configContent !== nativeSource.effectiveConfigContent
    ? [{ path: relative(rootPath, nativeSource.configPath), content: nativeSource.effectiveConfigContent, expectedContent: nativeSource.configContent }]
    : [];
  if (nativeSource !== undefined) await assertNativeRootRuleSource(rootPath, nativeSource);
  // A matching output may be skipped as already current. It must still
  // authorize the edit, either as a write preimage or as a read-only input.
  const selectedRoot = resolve(rootPath);
  const canonicalRoot = reconciliation === undefined
    ? undefined
    : await resolveWorkspaceMutationRoot(rootPath);
  const selectedGeneratedPath = reconciliation === undefined
    ? undefined
    : resolve(reconciliation.generated.path);
  const selectedGeneratedRelative =
    canonicalRoot !== undefined &&
      selectedGeneratedPath !== undefined &&
      isPathInside(canonicalRoot, selectedGeneratedPath)
      ? relative(canonicalRoot, selectedGeneratedPath)
      : undefined;
  const selectedWrite = reconciliation === undefined ? undefined : writes.find((file) => {
    const outputPath = resolveOutputPath(file.path);
    return selectedGeneratedPath === outputPath || (
      selectedGeneratedRelative !== undefined &&
      isPathInside(selectedRoot, outputPath) &&
      relative(selectedRoot, outputPath) === selectedGeneratedRelative
    );
  });
  const readOnlyInputs = nativeSource === undefined ? [] : [
    { path: "AGENTS.md", content: nativeSource.sourceContent },
    { path: ".skillset/RULES.md" },
    ...(configWrite.length === 0 ? [{ path: relative(rootPath, nativeSource.configPath), content: nativeSource.configContent }] : []),
    ...(!writes.some((file) => file.path === "skillset.lock")
      ? [{ path: "skillset.lock", ...(nativeSource.lockContent === undefined ? {} : { content: nativeSource.lockContent }) }]
      : []),
  ];
  if (reconciliation !== undefined) {
    readOnlyInputs.push(...reconciliation.sources);
    if (selectedWrite === undefined) readOnlyInputs.push(reconciliation.generated);
  }
  if (writes.length === 0 && staleManagedPaths.length === 0 && configWrite.length === 0 && reconciliation === undefined) {
    return { deletedPaths: [], writtenPaths: [] };
  }
  await assertOutputWritePreimages(writePreimages, resolveOutputPath);
  const transactionReport = await applyWorkspaceTransaction(
    rootPath,
    {
      ...(nativeSource === undefined ? {} : {
        absentDirectoryFiles: [{ directory: ".skillset/rules", suffix: ".md" }],
      }),
      ...(readOnlyInputs.length === 0 ? {} : { readOnlyInputs }),
      deletes: staleManagedPaths.filter(
        (path) =>
          !caseOnlyMoveSources.has(path) &&
          !missingCaseOnlyMoveSources.has(path)
      ),
      moves: caseOnlyMoves,
      writes: [...configWrite, ...writes.map((file) => ({
        content: file.content,
        ...settingsTransitionWrite(file, writePreimages.get(file.path)),
        ...(file === selectedWrite && reconciliation !== undefined
          ? { expectedContent: reconciliation.generated.content }
          : file.path === "skillset.lock" && nativeSource?.lockContent !== undefined
          ? { expectedContent: nativeSource.lockContent }
          : {}),
        ...(writePreimages.get(file.path)?.state === "absent"
          ? { expectedAbsent: true }
          : {}),
        mode: file.mode,
        path: file.path,
      }))],
    },
    transactionOptions
  );
  // A delete target recreated after preimage staging survives on disk; the
  // report must not claim it was deleted. The transaction reports platform
  // separators while target paths use "/".
  const supersededDeletePaths = new Set(
    transactionReport.supersededDeletePaths.map((path) =>
      path.split(sep).join("/")
    )
  );
  const deletedPaths = staleManagedPaths.filter(
    (path) =>
      !missingCaseOnlyMoveSources.has(path) && !supersededDeletePaths.has(path)
  );
  return {
    deletedPaths: deletedPaths.sort(compareStrings),
    writtenPaths: [...configWrite.map((file) => file.path), ...writes.map((file) => file.path)].sort(compareStrings),
  };
}

async function assertOutputWritePreimages(
  preimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<void> {
  for (const targetPath of [...preimages.keys()].sort(compareStrings)) {
    await assertOutputWritePreimage(targetPath, preimages, resolveOutputPath);
  }
}

/** Each side of a case-only hook move retains its own foreign bytes. */
function settingsTransitionWrite(file: RenderedFile, before: OutputWritePreimage | undefined) {
  if (file.settingsCaseRole === undefined) return {};
  if (file.partialOwnership !== "settings-entry" || before === undefined) {
    throw new Error(`skillset: missing settings preimage for ${file.path}`);
  }
  return {
    settingsCaseRole: file.settingsCaseRole,
    ...(before.state === "present" ? { expectedContent: Buffer.from(before.content).toString("utf8") } : {}),
  };
}

async function writeChangedRenderedFiles(
  rendered: readonly RenderedFile[],
  actualPaths: ReadonlySet<string>,
  writePreimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const writtenPaths: string[] = [];
  for (const file of rendered) {
    const outputPath = resolveOutputPath(file.path);
    const preimage = await assertOutputWritePreimage(file.path, writePreimages, resolveOutputPath);
    if (actualPaths.has(file.path)) {
      const current = await readFile(outputPath);
      if (bytesEqual(current, file.content)) {
        if (await generatedFileOnDiskMatchesMode(outputPath, file)) continue;
        await applyGeneratedFileMode(outputPath, file);
        writtenPaths.push(file.path);
        continue;
      }
    }
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, file.content, {
      flag: preimage.state === "absent" ? "wx" : "w",
    });
    await applyGeneratedFileMode(outputPath, file);
    writtenPaths.push(file.path);
  }
  return writtenPaths.sort(compareStrings);
}

async function removeStaleGeneratedFiles(
  actualPaths: ReadonlySet<string>,
  expectedPaths: ReadonlySet<string>,
  writePreimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const deletedPaths: string[] = [];
  for (const path of actualPaths) {
    if (expectedPaths.has(path)) continue;
    await assertOutputWritePreimage(path, writePreimages, resolveOutputPath);
    await rm(resolveOutputPath(path), { force: true });
    deletedPaths.push(path);
  }
  return deletedPaths.sort(compareStrings);
}

async function readOutputWritePreimage(
  targetPath: string,
  resolveOutputPath: OutputPathResolver
): Promise<OutputWritePreimage> {
  const absolutePath = resolveOutputPath(targetPath);
  if (!(await exists(absolutePath))) return { state: "absent", targetPath };
  const content = await readFile(absolutePath);
  const currentStats = await stat(absolutePath);
  return {
    content,
    ...(supportsGeneratedFileModes()
      ? { mode: formatDiskMode(currentStats.mode) }
      : {}),
    state: "present",
    targetPath,
  };
}

async function invalidatedOutputWritePaths(
  preimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const invalidated: string[] = [];
  for (const [targetPath, preimage] of preimages) {
    const current = await readOutputWritePreimage(targetPath, resolveOutputPath);
    if (!outputWritePreimagesEqual(preimage, current)) invalidated.push(targetPath);
  }
  return invalidated.sort(compareStrings);
}

async function assertOutputWritePreimage(
  targetPath: string,
  preimages: ReadonlyMap<string, OutputWritePreimage>,
  resolveOutputPath: OutputPathResolver
): Promise<OutputWritePreimage> {
  const preimage = preimages.get(targetPath);
  if (preimage === undefined) {
    throw new Error(`skillset: missing write preimage for ${targetPath}`);
  }
  const current = await readOutputWritePreimage(targetPath, resolveOutputPath);
  if (!outputWritePreimagesEqual(preimage, current)) {
    throw new Error(
      `skillset: output changed after final write approval: ${targetPath}`
    );
  }
  return preimage;
}

function outputWritePreimagesEqual(
  left: OutputWritePreimage,
  right: OutputWritePreimage
): boolean {
  if (left.state !== right.state) return false;
  if (left.state === "absent" || right.state === "absent") return true;
  return bytesEqual(left.content, right.content) && left.mode === right.mode;
}

function formatDiskMode(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, "0");
}

async function listOutputFiles(
  context: OperationalPathContext,
  outputRoots: readonly string[],
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const paths: string[] = [];
  for (const outputRoot of outputRoots) {
    const absoluteTarget = resolveOutputPath(outputRoot);
    if (!(await exists(absoluteTarget))) continue;
    for (const file of await collectFiles(absoluteTarget)) {
      paths.push(logicalOperationalPath(context, file));
    }
  }
  return paths.sort();
}

async function listGeneratedFiles(
  context: OperationalPathContext,
  outputRoots: readonly string[],
  rendered: readonly RenderedFile[],
  previousManagedPaths: ReadonlySet<string>,
  resolveOutputPath: OutputPathResolver
): Promise<readonly string[]> {
  const paths = new Set(await listOutputFiles(context, outputRoots, resolveOutputPath));

  for (const path of previousManagedPaths) {
    if (isInsideAnyOutputRoot(path, outputRoots)) continue;
    if (await exists(resolveOutputPath(path))) paths.add(path);
  }

  for (const file of rendered) {
    if (isInsideAnyOutputRoot(file.path, outputRoots)) continue;
    if (await exists(resolveOutputPath(file.path))) paths.add(file.path);
  }

  return [...paths].sort();
}

function outputPathResolver(context: OperationalPathContext): OutputPathResolver {
  return (path) => resolveOperationalPath(context, path);
}

function displayPathMapper(context: OperationalPathContext): (absolutePath: string) => string {
  return (absolutePath) => logicalOperationalPath(context, absolutePath);
}

function operationalPathContextForGraph(
  rootPath: string,
  graph: BuildGraph,
  options: SkillsetOptions
): OperationalPathContext {
  return createOperationalPathContext(rootPath, {
    ...(graph.root.workspace.cacheKey === undefined ? {} : { workspaceCacheKey: graph.root.workspace.cacheKey }),
    ...(options.xdg?.env === undefined ? {} : { env: options.xdg.env }),
    ...(options.xdg?.homeDir === undefined ? {} : { homeDir: options.xdg.homeDir }),
  });
}

async function collectFiles(root: string): Promise<readonly string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) => compareStrings(left.name, right.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

function writeSummary(
  writtenPaths: readonly string[],
  deletedPaths: readonly string[]
): SkillsetWriteSummary {
  const written = [...writtenPaths].sort(compareStrings);
  const deleted = [...deletedPaths].sort(compareStrings);
  return {
    deletedPaths: deleted,
    mode: "write",
    paths: sortedUnique([...written, ...deleted]),
    writtenPaths: written,
  };
}

function sortedUnique(paths: readonly string[]): readonly string[] {
  return [...new Set(paths)].sort(compareStrings);
}

function isInsideAnyOutputRoot(path: string, outputRoots: readonly string[]): boolean {
  return outputRoots.some(
    (outputRoot) => path === outputRoot || path.startsWith(`${outputRoot}/`)
  );
}

export function scopedRenderedFiles(
  graph: BuildGraph,
  rendered: readonly PlannedRenderedFile[],
  scopes: readonly BuildScope[] | undefined
): readonly RenderedFile[] {
  if (scopes === undefined) return rendered;
  return rendered.filter((file) => scopes.includes(scopeForPath(graph, file.path, file.outputPlan?.owner)));
}

export function scopedOutputRoots(
  graph: BuildGraph,
  scopes: readonly BuildScope[] | undefined
): readonly string[] {
  if (scopes === undefined) return graph.outputRoots;
  return graph.outputRoots.filter((outputRoot) => isPathInScopes(graph, outputRoot, scopes));
}

async function managedOutputRootsForOperation(
  graph: BuildGraph,
  scopes: readonly BuildScope[] | undefined,
  rendered: readonly RenderedFile[],
  outPath: OutPath,
  resolveOutputPath: OutputPathResolver
): Promise<{
  readonly roots: readonly string[];
  readonly strictRoots: ReadonlySet<string>;
}> {
  const roots = new Set(scopedOutputRoots(graph, scopes));
  const strictRoots = new Set<string>();
  for (const candidate of [...standardProjectionKnownManagedOutputRoots(), ...MCP_OUTPUT_ROOTS]) {
    const scope = standardProjectionManagedRootScope(candidate.path) ??
      MCP_OUTPUT_ROOTS.find(({ path }) => path === candidate.path)?.scope;
    if (scope === undefined || (scopes !== undefined && !scopes.includes(scope))) {
      continue;
    }
    const lockPath = outPath(join(candidate.path, WORKSPACE_LOCK_FILE));
    if (!(await exists(resolveOutputPath(lockPath)))) continue;
    roots.add(candidate.path);
    const mappedRoot = outPath(candidate.path);
    if (!rendered.some((file) => isInsideOutputRoot(file.path, mappedRoot))) {
      strictRoots.add(candidate.path);
    }
  }
  return { roots: [...roots].sort(compareStrings), strictRoots };
}

function isPathInScopes(
  graph: BuildGraph,
  path: string,
  scopes: readonly BuildScope[]
): boolean {
  return scopes.includes(scopeForPath(graph, path));
}

export function includesProjectScope(scopes: readonly BuildScope[] | undefined): boolean {
  return scopes === undefined || scopes.includes("project");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function versionDriftMessage(
  graph: BuildGraph,
  path: string,
  current: Uint8Array,
  expected: Uint8Array
): string | undefined {
  const expectedVersion = generatedVersion(graph, path, expected, "expected");
  if (expectedVersion === undefined) return undefined;

  const currentVersion = generatedVersion(graph, path, current, "current");
  if (currentVersion === expectedVersion) return undefined;

  const field = path.endsWith("/SKILL.md") ? "metadata.version" : "version";
  return `version drift: ${path} ${field} is ${currentVersion ?? "missing"}, expected ${expectedVersion}`;
}

function generatedVersion(
  graph: BuildGraph,
  path: string,
  content: Uint8Array,
  label: string
): string | undefined {
  if (path.endsWith("/SKILL.md")) {
    return generatedSkillVersion(path, content, label);
  }
  if (
    targetNames().some((target) => isTargetPluginManifestPath(path, target)) ||
    isLegacyCodexPluginManifestPath(path) ||
    isPluginManifestOutputPath(graph, path, "codex")
  ) {
    return generatedPluginVersion(content);
  }
  return undefined;
}

function generatedSkillVersion(
  path: string,
  content: Uint8Array,
  label: string
): string | undefined {
  let frontmatter;
  try {
    frontmatter = parseMarkdown(textDecoder.decode(content), `${label} ${path}`).frontmatter;
  } catch {
    return undefined;
  }
  const metadata = frontmatter.metadata;
  if (!isJsonRecord(metadata)) return undefined;
  const version = metadata.version;
  return typeof version === "string" && version.trim().length > 0 ? version.trim() : undefined;
}

function generatedPluginVersion(content: Uint8Array): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(content)) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const version = parsed.version;
  return typeof version === "string" && version.trim().length > 0 ? version.trim() : undefined;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return false;
    }
    throw error;
  }
}
