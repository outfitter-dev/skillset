import type { FormatterIgnoreSuggestion } from "./formatter-ignore-suggestions";
import { inspectAdoptionPluginPackages } from "@skillset/core/internal/adoption-managed-plugins";
import { REPORT_COALESCING_DECISION_LIMIT, type PluginCoalescingDecision } from "@skillset/schema";
import { isDeepStrictEqual } from "node:util";
import { preflightAdoptionSkills, type SkillCoalescingDecision } from "./adopt-skill-preflight";
import type { PreparedImportBatch } from "./import-prepared-batch";
import { qualifyMcpDependencySources, type McpDependencySource } from "@skillset/core/internal/adoption-mcp-dependencies";
import { qualifyRuntimeReferenceSources, type RuntimeReferenceSource } from "@skillset/core/internal/adoption-runtime-references";
import { qualifyManifestScopeSources, type ManifestScopeSource } from "@skillset/core/internal/adoption-manifest-scope";
import { manifestIdentityComparison, qualifyManifestIdentityRoundTrips, type ManifestIdentityCandidate } from "@skillset/core/internal/import-manifest-roundtrip";
import { buildSkillsetResultWithAuthority } from "@skillset/core/internal/build";
import { isPathInside } from "@skillset/core/internal/path";
import { prepareRepositoryMutationPath } from "@skillset/core/internal/repository-mutation";
import type { BuildGraph } from "@skillset/core/internal/types";
import { renderImportCapabilityAssessments } from "@skillset/core/internal/import-capability-report";
import type { ImportNormalization, ImportCapabilityAssessment } from "@skillset/schema";
import { renderImportNormalizations } from "@skillset/core/internal/import-normalization-report";
import { renderAdoptionBehavior, summarizeAdoptionBehavior, type AdoptionBehaviorLine } from "@skillset/core/internal/adoption-behavior";
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, parse, relative, resolve } from "node:path";

import {
  lowerTransform,
  type TransformMatch,
} from "@skillset/transforms";
import {
  type SkillsetRenderResult,
} from "@skillset/core";

import type { MigrationFlag } from "@skillset/schema";
import { recognizeAdoptionBody } from "@skillset/core/internal/adoption-body-findings";
import { recordImportedFindings } from "@skillset/core/internal/adoption-findings";
import type { FrontmatterFindingSource } from "@skillset/core/internal/adoption-frontmatter-findings";
import type { NativeHookFindingSource } from "@skillset/core/internal/adoption-native-findings";
import type { ReleaseBaselineEntry } from "./adoption";
import {
  diffSkillsetResult,
  ISOLATED_OUT_ROOT,
  SkillsetBuildBlockedError,
} from "@skillset/core";
import { gitSafeEnv } from "./git-env";
import { ImportBatchError, type ImportReport, importSources } from "./import";
import { inspectSkillset } from "@skillset/core";
import { targetNames } from "@skillset/core/internal/config";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import {
  adoptCandidateId,
  initSkillset,
  initSkillsetForAdoption,
  type SetupFile,
  type SetupImportCandidate,
  type SetupInclude,
  type SurveySkip,
} from "./setup";
import type { PluginAdoptionDiagnostic } from "./plugin-adoption";
import { adoptExistingMarketplace, type AdoptedMarketplace } from "./marketplace-adoption";
import {
  preparePluginAdoptionSource,
  preparedPluginOriginPath,
  removePreparedPluginAdoptionSource,
} from "./plugin-adoption-source";
import type { LintIssue, SkillsetOptions, TargetName } from "@skillset/core/internal/types";
import { parseMarkdown } from "@skillset/core/internal/yaml";
import type { ImportProvider } from "./source-arg-values";
import { LEGACY_CODEX_SKILLS_DIRECTORY, providerSkillsDirectory, SKILL_FILE } from "@skillset/provider-evidence";

export interface AdoptOptions extends SkillsetOptions {
  readonly candidates?: readonly string[];
  readonly include?: readonly SetupInclude[];
  readonly cwd?: string;
  readonly destination?: string;
  readonly name?: string;
  readonly targets?: readonly TargetName[];
  readonly write?: boolean;
}

export interface AdoptAcquisition {
  readonly input: string;
  readonly kind: "path";
  readonly rootPath: string;
}

/** Refuse new reports that exceed the finite retention contract. Receipt validation intentionally remains more permissive so legacy reports remain readable. */
function assertAdoptionCoalescingCapacity(
  skillDecisions: readonly SkillCoalescingDecision[],
  pluginDecisions: readonly PluginCoalescingDecision[]
): void {
  for (const [kind, decisions] of [["skill", skillDecisions], ["plugin", pluginDecisions]] as const) {
    if (decisions.length > REPORT_COALESCING_DECISION_LIMIT) {
      const recovery = kind === "skill"
        ? "Select fewer skill candidates with --adopt <id>; --adopt limits selected skill imports only and does not exclude managed plugins."
        : `Managed plugins are always surveyed and --adopt cannot exclude them. Create an isolated copy with at most ${REPORT_COALESCING_DECISION_LIMIT} managed plugin packages, run adoption there, and merge the reviewed authored-source changes back in batches.`;
      throw new Error(`skillset: ${kind} coalescing requires ${decisions.length} decisions. The limit is ${REPORT_COALESCING_DECISION_LIMIT}. ${recovery}`);
    }
  }
}

/** A plugin or skill landed in `.skillset/` by one candidate import. */
export interface AdoptImportedUnit {
  readonly kind: "plugin" | "skill";
  readonly name: string;
  /** Original path relative to the adopted root (`.` for a root plugin). */
  readonly sourcePath: string;
}

export interface AdoptImportResult {
  readonly manifestIdentityCandidates?: readonly ManifestIdentityCandidate[];
  readonly capabilityAssessments?: readonly ImportCapabilityAssessment[];
  readonly normalizations?: readonly ImportNormalization[];
  readonly migrationFlags?: readonly MigrationFlag[];
  readonly migrationWritePaths?: readonly string[];
  readonly frontmatterSources?: readonly FrontmatterFindingSource[];
  readonly mcpDependencySources?: readonly McpDependencySource[];
  readonly nativeHookSources?: readonly NativeHookFindingSource[];
  readonly runtimeReferenceSources?: readonly RuntimeReferenceSource[];
  readonly manifestScopeSources?: readonly ManifestScopeSource[];
  readonly baselinePaths: readonly string[];
  readonly candidate: SetupImportCandidate;
  /** Rule destination relative to the root (e.g. `.skillset/rules/agents.md`). */
  readonly destination?: string;
  readonly detail: string;
  readonly renderResults: readonly SkillsetRenderResult[];
  readonly ok: boolean;
  readonly units: readonly AdoptImportedUnit[];
  readonly warnings: readonly string[];
}

/** One recognized construct in an imported markdown file, preview only. */
export interface TransformPreviewMatch {
  /** Codex surface form a future transform slice would write, if faithful. */
  readonly codexForm?: string;
  readonly intent: string;
  readonly lowering: TransformMatch["lowering"];
  /** Why this entry is preserved for review without automatic translation. */
  readonly reason?: string;
  readonly text: string;
}

/** Per-file transform recognition over content the import just landed. */
export interface TransformPreview {
  /** Compatibility field: adoption never grants a whole-document dialect opt-in. */
  readonly dialectDeclared: boolean;
  readonly matches: readonly TransformPreviewMatch[];
  /** Repo-relative path of the imported file that was scanned. */
  readonly path: string;
}

export interface AdoptReport {
  readonly formatterSuggestions?: readonly FormatterIgnoreSuggestion[];
  readonly pluginCoalescing?: readonly PluginCoalescingDecision[];
  readonly skillCoalescing?: readonly SkillCoalescingDecision[];
  readonly skillPreparationErrors?: readonly { readonly path: string; readonly message: string }[];
  readonly acquisition: AdoptAcquisition;
  readonly alreadyAdopted: boolean;
  readonly baselinePath?: string;
  readonly baselinePaths: readonly string[];
  readonly baselines: readonly ReleaseBaselineEntry[];
  readonly buildError?: string;
  readonly builtFiles: number;
  readonly candidates: readonly SetupImportCandidate[];
  /**
   * Original paths a live (non-isolated) build would own. While they sit in
   * place, live builds refuse to overwrite them as unmanaged files — that
   * protection is the cutover safety net.
   */
  readonly cutover: readonly string[];
  /** Live inspection failed; the collision inventory is unknown. */
  readonly cutoverError?: string;
  readonly imports: readonly AdoptImportResult[];
  readonly lintIssues: readonly LintIssue[];
  /** The repo's existing Claude catalog, and what adoption kept of it. */
  readonly marketplace?: AdoptedMarketplace;
  readonly migrationFlags?: readonly MigrationFlag[];
  readonly migrationError?: string;
  readonly migrationErrorPhase?: "before-build" | "after-build";
  readonly renderResults: readonly SkillsetRenderResult[];
  readonly ok: boolean;
  readonly rootPath: string;
  readonly setupFiles: readonly SetupFile[];
  readonly surveyDiagnostics: readonly PluginAdoptionDiagnostic[];
  readonly surveySkips: readonly SurveySkip[];
  /** Per-file recognition evidence; no match authorizes whole-document translation. */
  readonly transformPreviews: readonly TransformPreview[];
  readonly write: boolean;
  /** Logical paths actually written by this adoption attempt, including audit artifacts. */
  readonly writtenPaths: readonly string[];
}

export { adoptCandidateId } from "./setup";

function selectAdoptCandidates(
  candidates: readonly SetupImportCandidate[],
  selection: readonly string[] | undefined
): readonly SetupImportCandidate[] {
  if (selection === undefined || selection.includes("all")) return candidates;
  const available = new Map(candidates.map((candidate) => [adoptCandidateId(candidate), candidate]));
  return selection.map((id) => {
    const candidate = available.get(id);
    if (candidate === undefined) {
      throw new Error(`skillset: unknown adoption candidate ${id}; expected all or ${[...available.keys()].join(", ")}`);
    }
    return candidate;
  });
}

/**
 * One-action repo adoption: survey via `init`, import every candidate
 * (plugins, skills, and verbatim instruction files), lint without throwing,
 * and build isolated so the generated projection reports under the logical
 * `.skillset/cache/latest/` mirror backed by XDG cache instead of the repo's
 * live surfaces. Write mode only ever creates source paths under `.skillset/`;
 * plan mode (the default) runs the survey alone and writes nothing.
 */
export async function adoptSkillset(
  source: string,
  options: AdoptOptions = {}
): Promise<AdoptReport> {
  const basePath = options.cwd ?? process.cwd();
  return adoptAcquiredSkillset({
    input: source,
    kind: "path",
    rootPath: resolve(basePath, source),
  }, options);
}

/** Reuses one surveyed acquisition so an interactive plan and write cannot drift. */
export async function adoptAcquiredSkillset(
  acquired: AdoptAcquisition,
  options: AdoptOptions = {}
): Promise<AdoptReport> {
  await assertLocalAdoptSource(acquired);
  const { cwd, destination, targets, write, ...buildOptions } = options;
  const basePath = cwd ?? process.cwd();
  if (destination !== undefined && write === true) {
    const preflight = await adoptResolvedRoot(acquired, {
      ...buildOptions,
      ...(targets === undefined ? {} : { targets }),
      write: false,
    });
    if (!preflight.ok) return preflight;
  }
  const copied = destination === undefined || write !== true
    ? { acquisition: acquired, writtenPaths: [] }
    : await copyAdoptAcquisition(acquired, basePath, destination);
  return adoptResolvedRoot(copied.acquisition, {
    ...buildOptions,
    ...(targets === undefined ? {} : { targets }),
    ...(write === undefined ? {} : { write }),
  }, copied.writtenPaths);
}

async function copyAdoptAcquisition(
  acquisition: AdoptAcquisition,
  cwd: string,
  destination: string
): Promise<{ readonly acquisition: AdoptAcquisition; readonly writtenPaths: readonly string[] }> {
  const rootPath = resolve(cwd, destination);
  // The explicitly supplied caller root can itself be aliased. An external
  // destination has no workspace yet, so inspect it from its filesystem root.
  const mutationRoot = isPathInside(cwd, rootPath, { allowEqual: true })
    ? resolve(cwd)
    : parse(rootPath).root;
  const destinationIsNested = isPathInside(acquisition.rootPath, rootPath);
  const excludesGitMetadata = (source: string) =>
    relative(acquisition.rootPath, source).split(/[\\/]/u)[0] !== ".git";
  let copyRoot = acquisition.rootPath;
  let stagedRoot: string | undefined;
  try {
    if (destinationIsNested) {
      stagedRoot = await mkdtemp(join(tmpdir(), "skillset-adopt-copy-"));
      await cp(acquisition.rootPath, stagedRoot, {
        // An existing empty destination would otherwise be copied into itself.
        filter: (source) => excludesGitMetadata(source) && !isPathInside(rootPath, source, { allowEqual: true }),
        recursive: true,
      });
      copyRoot = stagedRoot;
    }
    // Create missing destination directories only after the source snapshot.
    await prepareRepositoryMutationPath(mutationRoot, join(rootPath, ".git"));
    if ((await readdir(rootPath)).length > 0) {
      throw new Error(`skillset: init acquisition destination must be empty: ${rootPath}`);
    }
    await cp(copyRoot, rootPath, {
      ...(!destinationIsNested
        ? { filter: excludesGitMetadata }
        : {}),
      recursive: true,
    });
  } finally {
    if (stagedRoot !== undefined) await rm(stagedRoot, { force: true, recursive: true });
  }
  const writtenPaths = await listAcquisitionFiles(rootPath);
  await initializeAdoptGit(rootPath);
  return {
    acquisition: { ...acquisition, rootPath },
    writtenPaths: [...writtenPaths, ".git"],
  };
}

async function listAcquisitionFiles(rootPath: string, currentPath = rootPath): Promise<readonly string[]> {
  const paths: string[] = [];
  const entries = (await readdir(currentPath, { withFileTypes: true }))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const path = join(currentPath, entry.name);
    if (entry.isDirectory()) paths.push(...await listAcquisitionFiles(rootPath, path));
    else paths.push(relative(rootPath, path).replaceAll("\\", "/"));
  }
  return paths;
}

async function initializeAdoptGit(rootPath: string): Promise<void> {
  const proc = Bun.spawn(["git", "init", "-q"], {
    cwd: rootPath,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) throw new Error(`skillset: failed to initialize Git repository at ${rootPath}: ${stderr.trim()}`);
}

async function adoptResolvedRoot(
  acquisition: AdoptAcquisition,
  options: AdoptOptions = {},
  acquisitionWrittenPaths: readonly string[] = []
): Promise<AdoptReport> {
  const { candidates: selectedCandidates, include, name, targets, write, ...buildOptions } = options;
  const writeMode = write === true;
  const resolvedRoot = acquisition.rootPath;
  // Captured before init scaffolds source: an existing workspace marker means
  // the repo was already adopted. Init tolerates valid existing workspaces, but
  // the report should still say so honestly.
  const alreadyAdopted = await adoptedWorkspaceExists(resolvedRoot);

  const survey = await initSkillset({
    cwd: resolvedRoot,
    useGitRoot: false,
    write: false,
    ...(include === undefined ? {} : { include }),
    ...(name === undefined ? {} : { name }),
    ...(targets === undefined ? {} : { targets }),
  });
  const candidates = selectAdoptCandidates(survey.importCandidates, selectedCandidates);
  const managedPackagePaths = (survey.pluginCoalescing ?? []).flatMap((entry) => entry.sources);
  const packageProof = managedPackagePaths.length === 0 ? [] : await inspectAdoptionPluginPackages(resolvedRoot, managedPackagePaths);
  if (managedPackagePaths.some((path) => !packageProof.some((entry) => entry.path === path && entry.kind === "managed"))) throw new Error("skillset: managed package ownership changed after survey");
  const preflight = await preflightAdoptionSkills(resolvedRoot, candidates, async (candidate) => {
    const providers = await providersForAdoptCandidate(resolvedRoot, candidate);
    return {
      kind: candidate.kind, rootPath: resolvedRoot, sourcePath: join(resolvedRoot, candidate.path),
      mergeTargetNativeSkill: true,
      ...(providers.length === 0 ? {} : { providers }),
      sourceOrigin: (sourcePath, copiedFile) => ({ path: relativeOriginPath(resolvedRoot, sourcePath, copiedFile) }),
    };
  });
  try {
  const skillPreflightBlocked = preflight.decisions.some((decision) => decision.status === "conflict") || preflight.errors.length > 0;
  assertAdoptionCoalescingCapacity(preflight.decisions, survey.pluginCoalescing ?? []);
  await preflight.assertUnchanged();
  if (managedPackagePaths.length > 0 && !isDeepStrictEqual(packageProof, await inspectAdoptionPluginPackages(resolvedRoot, managedPackagePaths))) throw new Error("skillset: managed package evidence changed before adoption");


  if (!writeMode) {
    return {
      acquisition,
      alreadyAdopted,
      baselinePaths: [],
      baselines: survey.baselines,
      builtFiles: 0,
      candidates,
      pluginCoalescing: survey.pluginCoalescing ?? [],
      skillCoalescing: preflight.decisions,
      skillPreparationErrors: preflight.errors,
      cutover: [],
      imports: [],
      lintIssues: [],
      renderResults: surveySkipRenderResults(survey.surveySkips),
      ok: !skillPreflightBlocked && !hasBlockingSurveyDiagnostic(survey.surveyDiagnostics),
      rootPath: survey.rootPath,
      setupFiles: survey.files,
      surveyDiagnostics: survey.surveyDiagnostics,
      surveySkips: survey.surveySkips,
      formatterSuggestions: survey.formatterSuggestions ?? [],
      transformPreviews: [],
      write: false,
      writtenPaths: [],
    };
  }

  if (skillPreflightBlocked || hasBlockingSurveyDiagnostic(survey.surveyDiagnostics)) {
    const report: AdoptReport = {
      acquisition,
      alreadyAdopted,
      baselinePaths: [],
      baselines: survey.baselines,
      builtFiles: 0,
      candidates,
      pluginCoalescing: survey.pluginCoalescing ?? [],
      skillCoalescing: preflight.decisions,
      skillPreparationErrors: preflight.errors,
      cutover: [],
      imports: [],
      lintIssues: [],
      renderResults: surveySkipRenderResults(survey.surveySkips),
      ok: false,
      rootPath: survey.rootPath,
      setupFiles: survey.files,
      surveyDiagnostics: survey.surveyDiagnostics,
      surveySkips: survey.surveySkips,
      formatterSuggestions: survey.formatterSuggestions ?? [],
      transformPreviews: [],
      write: false,
      writtenPaths: [...new Set(acquisitionWrittenPaths)],
    };
    return report;
  }

  const initialize = candidates.length > 0 ? initSkillsetForAdoption : initSkillset;
  const init = await initialize({
    cwd: resolvedRoot,
    useGitRoot: false,
    write: true,
    ...(include === undefined ? {} : { include }),
    ...(name === undefined ? {} : { name }),
    ...(targets === undefined ? {} : { targets }),
  });

  const imports: AdoptImportResult[] = [];
  const cutover: string[] = [];
  const previewSources: string[] = [];
  for (const candidate of candidates) {
    imports.push(
      await importCandidate(
        init.rootPath,
        candidate,
        survey.importCandidates,
        previewSources,
        preflight.batches.get(candidate)
      )
    );
  }
  // Builds own the Claude catalog, so an existing one's identity has to land in
  // skillset.yaml before the build below renders it. Live inspection below
  // determines which catalog and plugin paths require cutover.
  const marketplace = await adoptExistingMarketplace(
    init.rootPath,
    imports.flatMap((result) =>
      result.units.flatMap((unit) => (unit.kind === "plugin" ? [unit.name] : []))
    )
  );
  // Recognition is report evidence, not authority to enable a document dialect.
  let transformPreviews: readonly TransformPreview[] = [];

  let migrationFlags: readonly MigrationFlag[] = imports.flatMap((result) => result.migrationFlags ?? []);
  let migrationWritePaths: readonly string[] = imports.flatMap((result) => result.migrationWritePaths ?? []);
  let migrationError: string | undefined;
  let migrationErrorPhase: "before-build" | "after-build" = "before-build";
  try {
    transformPreviews = await buildTransformPreviews(init.rootPath, previewSources);
    const recordedPaths = new Set(migrationFlags.map((flag) => flag.source.path));
    const recorded = await recordImportedFindings(init.rootPath, {
      bodyPaths: previewSources.filter((path) => !recordedPaths.has(path)),
      frontmatter: imports.flatMap((result) => result.frontmatterSources ?? []).filter((source) => !recordedPaths.has(source.path)),
      nativeHooks: imports.flatMap((result) => result.nativeHookSources ?? []),
    });
    migrationFlags = [...migrationFlags, ...recorded.flags];
    migrationWritePaths = [...new Set([...migrationWritePaths, ...recorded.writtenPaths])];
  } catch (error) {
    migrationError = errorMessage(error);
  }

  let lintIssues: readonly LintIssue[] = [];
  let buildError: string | undefined;
  if (migrationError === undefined) try {
    const graph = await loadBuildGraph(init.rootPath, buildOptions);
    lintIssues = (await inspectSkillset(graph)).issues;
  } catch (error) {
    buildError = errorMessage(error);
  }

  let cutoverError: string | undefined;
  let builtFiles = 0;
  let buildWritePaths: readonly string[] = [];
  let renderResults: readonly SkillsetRenderResult[] = [
    ...surveySkipRenderResults(survey.surveySkips),
    ...imports.flatMap((result) => result.renderResults),
  ];
  if (buildError === undefined && migrationError === undefined) {
    try {
      let projectionGraph: BuildGraph | undefined;
      const build = await buildSkillsetResultWithAuthority(init.rootPath, { ...buildOptions, isolated: true }, {}, [], {
        afterRender: (graph) => { projectionGraph = graph; },
      });
      renderResults = [
        ...renderResults,
        ...build.renderResults,
      ];
      if (!build.ok) throw new SkillsetBuildBlockedError(build);
      builtFiles = build.writes.writtenPaths.length;
      buildWritePaths = build.writes.paths;
      if (projectionGraph !== undefined) {
        try {
          const recorded = await recordImportedFindings(init.rootPath, {
            mcpDependencies: qualifyMcpDependencySources(imports.flatMap((entry) => entry.mcpDependencySources ?? []), projectionGraph, build),
            runtimeReferences: qualifyRuntimeReferenceSources(imports.flatMap((entry) => entry.runtimeReferenceSources ?? []), projectionGraph, build),
            manifestScopes: qualifyManifestScopeSources(imports.flatMap((entry) => entry.manifestScopeSources ?? []), projectionGraph, build),
          });
          migrationFlags = [...migrationFlags, ...recorded.flags];
          migrationWritePaths = [...new Set([...migrationWritePaths, ...recorded.writtenPaths])];
        } catch (error) {
          migrationError = errorMessage(error);
          migrationErrorPhase = "after-build";
        }
        const comparison = manifestIdentityComparison();
        for (const [index, imported] of imports.entries()) {
          imports[index] = { ...imported, normalizations: qualifyManifestIdentityRoundTrips(imported.normalizations ?? [], imported.manifestIdentityCandidates ?? [], projectionGraph, build, comparison) };
        }
      }
      if (migrationError === undefined) try {
        const live = await diffSkillsetResult(init.rootPath, buildOptions);
        cutover.push(...live.diagnostics.flatMap((diagnostic) =>
          diagnostic.code === "unmanaged-output-collision" && diagnostic.outputPath !== undefined
            ? [diagnostic.outputPath] : []
        ));
      } catch (error) {
        cutoverError = errorMessage(error);
      }
    } catch (error) {
      buildError = errorMessage(error);
    }
  }

  const lintErrors = lintIssues.filter((issue) => issue.severity === "error");
  const baselinePaths = [...new Set([
    ...(init.baselinePath === undefined ? [] : [init.baselinePath]),
    ...imports.flatMap((result) => result.baselinePaths),
  ])];
  const setupFiles = init.files.map((file): SetupFile =>
    file.path === "skillset.yaml" && file.status === "exists" && marketplace?.catalog !== undefined
      ? { ...file, status: "update" }
      : file
  );
  const writtenPaths = [...new Set([
    ...acquisitionWrittenPaths,
    ...setupFiles.filter((file) => file.status !== "exists").map((file) => file.path),
    ...imports.flatMap((entry) => [
      ...(entry.destination === undefined ? [] : [entry.destination]),
      ...entry.units.map((unit) => `.skillset/${unit.kind === "skill" ? "skills" : "plugins"}/${unit.name}`),
    ]),
    ...baselinePaths,
    ...migrationWritePaths,
    ...buildWritePaths,
  ])];
  const report: AdoptReport = {
    acquisition,
    alreadyAdopted,
    ...(init.baselinePath === undefined ? {} : { baselinePath: init.baselinePath }),
    baselinePaths,
    baselines: init.baselines,
    ...(buildError === undefined ? {} : { buildError }),
    builtFiles,
    candidates,
    pluginCoalescing: survey.pluginCoalescing ?? [],
    skillCoalescing: preflight.decisions,
    skillPreparationErrors: preflight.errors,
    cutover: [...new Set(cutover)].sort(),
    ...(cutoverError === undefined ? {} : { cutoverError }),
    imports,
    lintIssues,
    migrationFlags,
    ...(migrationError === undefined ? {} : { migrationError, migrationErrorPhase }),
    ...(marketplace === undefined ? {} : { marketplace }),
    renderResults,
    ok:
      imports.every((result) => result.ok) &&
      lintErrors.length === 0 &&
      buildError === undefined && cutoverError === undefined && migrationError === undefined,
    rootPath: init.rootPath,
    setupFiles,
    surveyDiagnostics: survey.surveyDiagnostics,
    surveySkips: survey.surveySkips,
    formatterSuggestions: survey.formatterSuggestions ?? [],
    transformPreviews,
    write: true,
    writtenPaths,
  };

  return report;
  } finally {
    await preflight.dispose();
  }
}

function hasBlockingSurveyDiagnostic(
  diagnostics: readonly PluginAdoptionDiagnostic[]
): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === "error");
}

async function adoptedWorkspaceExists(rootPath: string): Promise<boolean> {
  const currentOrdinary = await exists(join(rootPath, "skillset.yaml"));
  const legacyOrdinary = await exists(join(rootPath, "skillset.yaml"));
  const dedicated =
    (await exists(join(rootPath, "skillset.yaml"))) && (await exists(join(rootPath, "skillset")));
  return currentOrdinary || legacyOrdinary || dedicated;
}

function surveySkipRenderResults(
  skips: readonly SurveySkip[]
): readonly SkillsetRenderResult[] {
  return skips.flatMap((skip) => skip.renderResult === undefined ? [] : [skip.renderResult]);
}

async function assertLocalAdoptSource(acquired: AdoptAcquisition): Promise<void> {
  const invalidSource = () => new Error(
    `skillset: adoption requires an existing local directory: ${acquired.input}`
  );
  // Keep the exported acquisition entry local-only for untyped callers too.
  if (acquired.kind !== "path") throw invalidSource();
  try {
    if (!(await stat(acquired.rootPath)).isDirectory()) throw invalidSource();
  } catch (error) {
    if (error instanceof Error && "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")) throw invalidSource();
    throw error;
  }
}

/**
 * Import one survey candidate. Failures are recorded on the result, never
 * thrown: a single bad candidate must not abort the rest of the migration.
 */
async function importCandidate(
  rootPath: string,
  candidate: SetupImportCandidate,
  allCandidates: readonly SetupImportCandidate[],
  previewSources: string[],
  prepared?: PreparedImportBatch | Error
): Promise<AdoptImportResult> {
  try {
    if (prepared instanceof Error) throw prepared;
    const batch = prepared === undefined ? await importCandidateSources(rootPath, candidate, allCandidates) : await prepared.commit();
    const units = adoptedUnits(rootPath, candidate, batch.imports);
    for (const report of batch.imports) {
      for (const file of importedPrimarySkillFiles(report)) {
        previewSources.push(
          relative(rootPath, join(report.targetPath, file)).replaceAll("\\", "/")
        );
      }
    }
    return {
      baselinePaths: [...new Set(batch.imports.flatMap((report) =>
        report.baselinePath === undefined ? [] : [report.baselinePath]
      ))],
      candidate,
      detail: `${units.map((unit) => `${unit.kind} ${unit.name}`).join(", ")} (${batch.files} files)`,
      renderResults: batch.renderResults,
      manifestIdentityCandidates: batch.imports.flatMap((report) => report.manifestIdentityCandidates ?? []),
      normalizations: batch.imports.flatMap((report) => report.normalizations ?? []),
      capabilityAssessments: batch.imports.flatMap((report) => report.capabilityAssessments ?? []),
      migrationFlags: batch.imports.flatMap((report) => report.migrationFlags ?? []),
      migrationWritePaths: batch.imports.flatMap((report) => report.migrationWritePaths ?? []),
      frontmatterSources: batch.imports.flatMap((report) => report.frontmatterSources ?? []),
      mcpDependencySources: batch.imports.flatMap((report) => report.mcpDependencySources ?? []),
      runtimeReferenceSources: batch.imports.flatMap((report) => report.runtimeReferenceSources ?? []),
      manifestScopeSources: batch.imports.flatMap((report) => report.manifestScopeSources ?? []),
      nativeHookSources: batch.imports.flatMap((report) => report.nativeHookSources ?? []),
      ok: true,
      units,
      warnings: batch.warnings,
    };
  } catch (error) {
    const partialImports = error instanceof ImportBatchError ? error.imports : [];
    for (const report of partialImports) {
      for (const file of importedPrimarySkillFiles(report)) {
        previewSources.push(relative(rootPath, join(report.targetPath, file)).replaceAll("\\", "/"));
      }
    }
    return {
      baselinePaths: [...new Set(partialImports.flatMap((report) =>
        report.baselinePath === undefined ? [] : [report.baselinePath]
      ))],
      candidate,
      detail: errorMessage(error),
      renderResults: partialImports.flatMap((report) => report.renderResults),
      manifestIdentityCandidates: partialImports.flatMap((report) => report.manifestIdentityCandidates ?? []),
      normalizations: partialImports.flatMap((report) => report.normalizations ?? []),
      capabilityAssessments: partialImports.flatMap((report) => report.capabilityAssessments ?? []),
      migrationFlags: partialImports.flatMap((report) => report.migrationFlags ?? []),
      migrationWritePaths: partialImports.flatMap((report) => report.migrationWritePaths ?? []),
      frontmatterSources: partialImports.flatMap((report) => report.frontmatterSources ?? []),
      mcpDependencySources: partialImports.flatMap((report) => report.mcpDependencySources ?? []),
      runtimeReferenceSources: partialImports.flatMap((report) => report.runtimeReferenceSources ?? []),
      manifestScopeSources: partialImports.flatMap((report) => report.manifestScopeSources ?? []),
      nativeHookSources: partialImports.flatMap((report) => report.nativeHookSources ?? []),
      ok: false,
      units: adoptedUnits(rootPath, candidate, partialImports),
      warnings: partialImports.flatMap((report) => report.warnings),
    };
  }
}

/** A nested SKILL.md below a discovered skill is a companion, not another source unit. */
function importedPrimarySkillFiles(report: ImportReport): readonly string[] {
  const files = report.copiedFiles.map((file) => file.replaceAll("\\", "/"));
  if (report.kind === "skill") return files.filter((file) => file === SKILL_FILE);
  const candidates = files.filter((file) => file.startsWith("skills/") && basename(file) === SKILL_FILE);
  return candidates.filter((file) => !candidates.some((other) =>
    other !== file && file.startsWith(`${dirname(other)}/`)
  ));
}

function adoptedUnits(
  rootPath: string,
  candidate: SetupImportCandidate,
  imports: readonly ImportReport[]
): readonly AdoptImportedUnit[] {
  return imports.map((report) => {
    const sourcePath = candidate.kind === "plugin"
      ? candidate.path
      : relative(rootPath, report.sourcePath).replaceAll("\\", "/");
    return {
      kind: report.kind,
      name: report.name,
      sourcePath: sourcePath.length === 0 ? "." : sourcePath,
    };
  });
}

async function importCandidateSources(
  rootPath: string,
  candidate: SetupImportCandidate,
  allCandidates: readonly SetupImportCandidate[]
) {
  const providers = await providersForAdoptCandidate(rootPath, candidate);
  const prepared = await preparePluginAdoptionSource(
    rootPath,
    candidate,
    allCandidates
  );
  if (candidate.kind === "plugin" && prepared !== undefined) {
    try {
      return await importSources({
        kind: "plugin",
        ...(candidate.plugin?.relation === "equivalent"
          ? { name: candidate.plugin.identity }
          : {}),
        ...(providers.length === 0 ? {} : { providers }),
        rootPath,
        sourceOrigin: (_sourcePath, copiedFile) => ({
          path: preparedPluginOriginPath(prepared, candidate, copiedFile),
        }),
        sourcePath: prepared.sourcePath,
      });
    } finally {
      await removePreparedPluginAdoptionSource(prepared);
    }
  }

  return importSources({
    kind: candidate.kind,
    ...(candidate.kind === "skills" && providers.length > 0
      ? { mergeTargetNativeSkill: true }
      : {}),
    ...(providers.length === 0 ? {} : { providers }),
    rootPath,
    sourceOrigin: (sourcePath, copiedFile) => ({
      path: relativeOriginPath(rootPath, sourcePath, copiedFile),
    }),
    sourcePath: join(rootPath, candidate.path),
  });
}

async function providersForAdoptCandidate(
  rootPath: string,
  candidate: SetupImportCandidate
): Promise<readonly ImportProvider[]> {
  if (candidate.kind === "skills") {
    if (candidate.path === LEGACY_CODEX_SKILLS_DIRECTORY) return ["codex"];
    return targetNames().filter((target) => candidate.path === providerSkillsDirectory(target));
  }
  if (candidate.kind !== "plugin") return [];

  if (candidate.plugin?.standardProfile === "agent-plugins-1.0") {
    return ["agents"];
  }

  const declaredProviders = candidate.plugin?.providers;
  if (declaredProviders !== undefined) return declaredProviders;

  const providers = (
    await Promise.all(
      targetNames().map(async (target) =>
        (await exists(
          join(rootPath, candidate.path, `.${target}-plugin`, "plugin.json")
        ))
          ? target
          : undefined
      )
    )
  ).filter((target): target is TargetName => target !== undefined);
  return providers;
}

function relativeOriginPath(rootPath: string, sourcePath: string, copiedFile?: string): string {
  const sourceFile = copiedFile === undefined
    ? sourcePath
    : basename(sourcePath) === copiedFile
      ? sourcePath
      : join(sourcePath, copiedFile);
  const path = relative(rootPath, sourceFile).replaceAll("\\", "/");
  return path.length === 0 ? "." : path;
}

/** Recognize imported body constructs without changing the authored dialect. */
async function buildTransformPreviews(
  rootPath: string,
  paths: readonly string[]
): Promise<readonly TransformPreview[]> {
  const previews: TransformPreview[] = [];
  for (const path of paths) {
    const raw = await readFile(join(rootPath, path), "utf8");
    const body = basename(path) === SKILL_FILE ? markdownBody(raw, path) : raw;
    const matches = recognizeAdoptionBody(body);
    if (matches.length === 0) continue;
    previews.push({
      dialectDeclared: false,
      matches: matches.map((match) => {
        const codexForm = lowerTransform(match, "codex");
        return {
          ...(codexForm === undefined ? {} : { codexForm }),
          intent: match.intent,
          lowering: match.lowering,
          ...(match.reason === undefined ? {} : { reason: match.reason }),
          text: match.text,
        };
      }),
      path,
    });
  }
  return previews;
}



function markdownBody(raw: string, label: string): string {
  try {
    return parseMarkdown(raw, label).body;
  } catch {
    // Unparseable frontmatter still deserves a preview; scan the raw text.
    return raw;
  }
}

/** Every import normalization the adoption recorded, marketplace included. */
export function adoptReportNormalizations(report: AdoptReport): readonly ImportNormalization[] {
  return [...report.imports.flatMap((entry) => entry.normalizations ?? []), ...(report.marketplace?.normalizations ?? [])];
}

/** Adoption records counted by behavior, for the report and its receipt. */
export function adoptReportBehavior(report: AdoptReport): readonly AdoptionBehaviorLine[] {
  return summarizeAdoptionBehavior({
    migrationFlags: report.migrationFlags ?? [],
    normalizations: adoptReportNormalizations(report),
    preservedTokens: report.transformPreviews.reduce((sum, preview) => sum + preview.matches.length, 0),
    renderResults: report.renderResults,
  });
}

export function renderAdoptReportMarkdown(
  report: AdoptReport,
  opts: { readonly rootPath: string }
): string {
  const migrationBlockedBuild = report.migrationError !== undefined && report.migrationErrorPhase !== "after-build";
  const lintErrors = report.lintIssues.filter((issue) => issue.severity === "error");
  const lintWarnings = report.lintIssues.filter((issue) => issue.severity === "warn");
  const succeeded = report.imports.filter((result) => result.ok);
  const failed = report.imports.filter((result) => !result.ok);
  const importWarnings = report.imports.flatMap((result) =>
    result.warnings.map((warning) => ({ result, warning }))
  );
  const blockedBeforeWrite = !report.write && (hasBlockingSurveyDiagnostic(report.surveyDiagnostics) || report.skillCoalescing?.some((decision) => decision.status === "conflict") === true || (report.skillPreparationErrors?.length ?? 0) > 0);

  const lines: string[] = ["# Skillset adoption report", ""];

  lines.push("## Summary", "");
  lines.push(`- root: \`${opts.rootPath}\``);
  lines.push(`- result: ${report.ok ? (report.migrationFlags?.some((flag) => flag.severity === "error" && flag.state === "open") ? "completed; review required" : "pass") : "fail"}`);
  if (report.alreadyAdopted) {
    lines.push("- note: the repo already had a Skillset workspace marker; adoption proceeded against the existing source tree");
  }
  lines.push(
    `- imports: ${succeeded.length} succeeded, ${failed.length} failed`,
    `- plugin candidate diagnostics: ${report.surveyDiagnostics.filter((diagnostic) => diagnostic.severity === "error").length} error(s), ${report.surveyDiagnostics.filter((diagnostic) => diagnostic.severity === "warning").length} warning(s)`,
    migrationBlockedBuild
      ? "- lint: not run; migration finding recording failed"
      : `- lint: ${lintErrors.length} error(s), ${lintWarnings.length} warning(s)`,
    blockedBeforeWrite
      ? "- build (isolated): not run; adoption blocked before source writes"
      : migrationBlockedBuild
      ? "- build (isolated): not run; migration finding recording failed"
      : report.buildError === undefined
      ? `- build (isolated): ${report.builtFiles} generated files`
      : "- build (isolated): failed",
    `- render results: ${report.renderResults.length}`,
    ...((report.migrationFlags?.length ?? 0) === 0 ? [] : [`- review findings: ${report.migrationFlags!.length}`]),
    ""
  );

  lines.push(...renderAdoptionBehavior(adoptReportBehavior(report), "The sections below hold the evidence for each count."));
  lines.push(...renderImportNormalizations(adoptReportNormalizations(report)));
  lines.push(...renderImportCapabilityAssessments(report.imports.flatMap((entry) => entry.capabilityAssessments ?? [])));
  if ((report.pluginCoalescing?.length ?? 0) > 0) {
    lines.push("", "## Verified plugin packages", "");
    for (const decision of report.pluginCoalescing ?? []) lines.push(`- ${decision.sources.join(", ")} → ${decision.selectedSource}. ${decision.reason}`);
  }
  if ((report.skillCoalescing?.length ?? 0) > 0 || (report.skillPreparationErrors?.length ?? 0) > 0) {
    lines.push("## Skill candidate preflight", "");
    for (const decision of report.skillCoalescing ?? []) lines.push(`- ${decision.status}: ${decision.sources.join(", ")} → ${decision.destination}. ${decision.reason}${decision.selectedSource === undefined ? "" : ` Retained source: ${decision.selectedSource}.`}`);
    for (const error of report.skillPreparationErrors ?? []) lines.push(`- blocked: ${error.path}: ${error.message}`);
    lines.push("");
  }
  lines.push("## Acquisition", "");
  lines.push(
    "- source: local path",
    `- input: \`${report.acquisition.input}\``,
    ""
  );

  lines.push("## Setup", "");
  for (const file of report.setupFiles) {
    const status = file.status === "create"
      ? report.write ? "created" : "planned"
      : file.status === "update"
        ? report.write ? "updated" : "planned update"
        : "already present";
    lines.push(`- ${status}: \`${file.path}\``);
  }
  for (const baseline of report.baselines) {
    if (baseline.status !== "create") continue;
    lines.push(`- baseline: ${baseline.scope} ${baseline.version}`);
  }
  lines.push("");

  if (report.surveyDiagnostics.length > 0) {
    lines.push("## Plugin candidate diagnostics", "");
    for (const diagnostic of report.surveyDiagnostics) {
      lines.push(
        `- ${diagnostic.severity} \`${diagnostic.code}\` (${diagnostic.providers.join(", ")}): ${diagnostic.message}`,
        `  Resolution: ${diagnostic.recommendation}`,
        `  Evidence: ${diagnostic.evidence.join("; ")}`
      );
    }
    lines.push("");
  }

  lines.push("## Imported", "");
  if (succeeded.length === 0) {
    lines.push("Nothing imported.", "");
  } else {
    for (const result of succeeded) {
      if (result.destination !== undefined) {
        lines.push(`- ${result.candidate.kind}: \`${result.candidate.path}\` -> \`${result.destination}\` (body copy with provenance metadata)`);
        continue;
      }
      lines.push(`- ${result.candidate.kind}: \`${result.candidate.path}\` -> ${result.detail}`);
    }
    lines.push("");
  }

  if (report.surveySkips.length > 0) {
    lines.push("## Skipped surfaces", "");
    for (const skip of report.surveySkips) {
      lines.push(`- ${skip.surface} \`${skip.path}\`: ${skip.reason}`);
    }
    lines.push("");
  }

  if (importWarnings.length > 0) {
    lines.push("## Import warnings", "");
    for (const { result, warning } of importWarnings) {
      lines.push(`- \`${result.candidate.path}\`: ${warning}`);
    }
    lines.push("");
  }

  if (failed.length > 0) {
    lines.push("## Failed imports", "");
    for (const result of failed) {
      lines.push(`- ${result.candidate.kind} \`${result.candidate.path}\`: ${result.detail}`);
    }
    lines.push("");
  }

  if (report.migrationError !== undefined) {
    lines.push("## Migration findings", "", "Recording failed:", "", "```", report.migrationError.trimEnd(), "```", "");
  }

  if ((report.migrationFlags?.length ?? 0) > 0) {
    lines.push("## Review findings", "", "Review these findings before cutover; successful import and isolated build do not establish migration readiness. Full evidence is in `.skillset/adopt/state.json`.", "");
    for (const flag of report.migrationFlags ?? []) {
      lines.push(`- ${inlineCode(flag.id)}: ${inlineCode(flag.code)}; ${flag.severity}; ${flag.disposition}; ${inlineCode(flag.source.path)} (${flag.placement.kind}). ${flag.message}`);
    }
    lines.push("");
  }

  lines.push("## Lint", "");
  if (migrationBlockedBuild) {
    lines.push("Not run because migration finding recording failed.", "");
  } else if (report.lintIssues.length === 0) {
    lines.push("No lint issues.", "");
  } else {
    for (const issue of lintErrors) {
      lines.push(`- error \`${issue.path}\`: ${issue.code}: ${issue.message}`);
    }
    for (const issue of lintWarnings) {
      lines.push(`- warning \`${issue.path}\`: ${issue.code}: ${issue.message}`);
    }
    lines.push(
      "",
      "Lint errors fail adoption and need source fixes; warnings are advisory.",
      ""
    );
  }

  if (report.transformPreviews.length > 0) {
    lines.push("## Transforms (preview)", "");
    lines.push(
      "Raw argument tokens and other recognized constructs are preserved for review. Recognition does not establish portable runtime behavior or enable a document dialect; any translation requires evidence and an explicit authored source decision.",
      ""
    );
    for (const preview of report.transformPreviews) {
      lines.push(`### \`${preview.path}\``, "");
      if (preview.dialectDeclared) {
        lines.push("`dialect: claude` declared.", "");
      }
      const transformable = aggregatePreviewMatches(
        preview.matches.filter((match) => match.lowering !== "none")
      );
      const preserved = aggregatePreviewMatches(
        preview.matches.filter((match) => match.lowering === "none")
      );
      if (transformable.length > 0) {
        lines.push("Transformable to Codex:", "");
        for (const item of transformable) {
          const target = item.codexForm === undefined ? "(no Codex form)" : inlineCode(item.codexForm);
          lines.push(`- ${inlineCode(item.text)} -> ${target} (${item.intent}${countSuffix(item.count)})`);
        }
        lines.push("");
      }
      if (preserved.length > 0) {
        lines.push("Preserved for review (no automatic translation):", "");
        for (const item of preserved) {
          lines.push(
            `- ${inlineCode(item.text)} (${item.intent}${countSuffix(item.count)}): ${item.reason ?? "no reason recorded"}`
          );
        }
        lines.push("");
      }
    }
  }

  lines.push("## Build (isolated)", "");
  if (blockedBeforeWrite) {
    lines.push("Not run. Adoption stopped before source writes because candidate diagnostics must be resolved.", "");
  } else if (migrationBlockedBuild) {
    lines.push("Not run because migration finding recording failed.", "");
  } else if (report.buildError === undefined) {
    lines.push(
      `Wrote ${report.builtFiles} generated files into the mirror under \`${ISOLATED_OUT_ROOT}/\`, laid out as the repo root would be. The live tree is untouched.`,
      ""
    );
  } else {
    lines.push("```", report.buildError.trimEnd(), "```", "");
  }
  lines.push("### Render results", "");
  if (report.renderResults.length === 0) {
    lines.push("No render results recorded.", "");
  } else {
    for (const summary of summarizeRenderResults(report.renderResults)) {
      lines.push(`- ${summary}`);
    }
    lines.push("");
    lines.push(
      "Full structured render results are in `report.json` and in the isolated `skillset.lock` files when the isolated build completes.",
      ""
    );
  }

  if (report.marketplace !== undefined) {
    lines.push("## Marketplace", "");
    lines.push(
      report.marketplace.catalog === undefined
        ? `- \`${report.marketplace.path}\` was not declared in \`skillset.yaml\``
        : `- declared \`${report.marketplace.path}\` as marketplace \`${report.marketplace.catalog}\`; field assignments are recorded under Import normalizations`
    );
    for (const warning of report.marketplace.warnings) lines.push(`- warning: ${warning}`);
    lines.push("");
  }

  lines.push("## Cutover", "");
  if (report.migrationError !== undefined) {
    lines.push("Live cutover inspection was not run; the collision inventory is unknown. Resolve the migration finding error and rerun adoption before planning live writes.", "");
  } else if (report.cutoverError !== undefined) {
    lines.push(
      "Live cutover inspection failed; the collision inventory is unknown. Resolve the inspection error and rerun `skillset diff` before planning live writes.",
      "", "```", report.cutoverError.trimEnd(), "```", ""
    );
  } else {
    lines.push(
      `1. Review the generated mirror under \`${ISOLATED_OUT_ROOT}/\` against the originals.`
    );
    if (report.cutover.length > 0) {
      lines.push("2. Remove or relocate these originals — a live build owns their paths:");
      for (const path of report.cutover) {
        lines.push(`   - \`${path}\``);
      }
    } else {
      lines.push("2. No original paths need to move before a live build.");
    }
    lines.push(
      "3. Run `skillset build --yes` to write live output.",
      "",
      "Until the originals move, live builds refuse to overwrite them as unmanaged files — that protection is the safety net; nothing is lost by building too early.",
      ""
    );
  }

  lines.push(
    "## Next steps",
    "",
    "- `skillset check`",
    "- `skillset check --only outputs --isolated`",
    "- `skillset check --ci`",
    ""
  );

  return `${lines.join("\n").trimEnd()}\n`;
}

interface AggregatedPreviewMatch extends TransformPreviewMatch {
  readonly count: number;
}

function summarizeRenderResults(
  outcomes: readonly SkillsetRenderResult[]
): readonly string[] {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    const key = `${outcome.target ?? "workspace"} ${outcome.status}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, count]) => `${key}: ${count}`);
}

/** Collapse repeated (intent, text, codexForm) hits into one counted line. */
function aggregatePreviewMatches(
  matches: readonly TransformPreviewMatch[]
): readonly AggregatedPreviewMatch[] {
  const aggregated = new Map<string, AggregatedPreviewMatch>();
  for (const match of matches) {
    const key = JSON.stringify([match.intent, match.text, match.codexForm ?? ""]);
    const existing = aggregated.get(key);
    aggregated.set(
      key,
      existing === undefined ? { ...match, count: 1 } : { ...existing, count: existing.count + 1 }
    );
  }
  return [...aggregated.values()];
}

function countSuffix(count: number): string {
  return count === 1 ? "" : `, x${count}`;
}

/** Inline code that survives constructs containing backticks (!`cmd`). */
function inlineCode(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
