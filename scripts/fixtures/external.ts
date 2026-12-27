#!/usr/bin/env bun
/**
 * Maintainer harness for external fixture repos: real published repos that
 * `skillset init --adopt all` should migrate cleanly, compile, and round-trip into
 * substantially similar generated output.
 *
 * The committed manifest (fixtures/external/repos.yaml) pins each repo to an
 * exact commit. Clones live gitignored under fixtures/external/repos/ and are
 * never scanned as this repo's own source. Runs are a thin wrapper over the
 * product command: each clone is adopted in place with adoptSkillset (survey,
 * imports, lint, isolated build under the logical .skillset/cache/latest/),
 * then the harness checks purity and round-trips and writes reports under the
 * logical .skillset/cache/fixtures/ path backed by the repo's XDG cache bucket.
 *
 *   bun scripts/fixtures/external.ts sync   [name]   # reset clones pristine at pinned refs
 *   bun scripts/fixtures/external.ts update [name]   # re-pin to upstream HEAD, then sync
 *   bun scripts/fixtures/external.ts run    [name]   # adopt -> purity -> round-trip report
 *
 * Run failures (init/import/lint/build/purity errors) exit non-zero, unless
 * the entry pins an `expect` block that the run matches (see
 * external-expectation.ts): a pinned known failure then reports "matched", and
 * any other outcome, including an unexpected pass, is drift and exits
 * non-zero. `update` keeps expectations, so a re-pin shows what moved. The
 * purity stage is the hard invariant: after a run, `git status` in the clone
 * may only show root skillset.yaml and paths under .skillset/ — anything else
 * is a toolchain defect.
 * The round-trip comparison fails only when a non-documentation generated
 * file still names a file the projection dropped; other differences are
 * report-only until per-repo expectations harden into assertions.
 */
import { escapeTerminalText } from "@skillset/core/internal/workspace-transaction-leftover";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import type { SkillsetRenderResult } from "@skillset/core";
import type { MigrationFlag, SkillsetAdoptionBehaviorCounts, SkillsetReportRenderResultCounts } from "@skillset/schema";

import { adoptReportBehavior, adoptSkillset, type AdoptReport } from "../../apps/skillset/src/adopt";
import { adoptionBehaviorCounts } from "../../packages/core/src/adoption-behavior";
import { gitSafeEnv } from "../../apps/skillset/src/git-env";
import type { PluginAdoptionDiagnostic } from "../../apps/skillset/src/plugin-adoption";
import type {
  SetupImportCandidate,
  SurveySkip,
} from "../../apps/skillset/src/setup";
import { ISOLATED_OUT_ROOT } from "../../packages/core/src/build";
import { compareNormalizedOutputTrees } from "../../packages/core/src/normalized-output-tree";
import {
  createOperationalPathContext,
  type OperationalPathContext,
  resolveOperationalPath,
} from "../../packages/core/src/operational-cache";
import { compareStrings, validateSlug } from "../../packages/core/src/path";
import { pluginBundleRoot } from "../../packages/core/src/plugin-output";
import { loadBuildGraph } from "../../packages/core/src/resolver";
import { isTargetName, TARGET_LIST_TEXT } from "../../packages/core/src/targets";
import type { TargetName } from "../../packages/core/src/types";
import { parseYamlRecord } from "../../packages/core/src/yaml";
import {
  type ClassifiedDifference,
  classifyDifferences,
  countDifferenceClasses,
  DIFFERENCE_CLASSES,
  type DifferenceClass,
} from "./external-differences";
import {
  evaluateExternalExpectation,
  type ExternalExpectation,
  type ExternalStageName,
  parseExternalExpectation,
  renderExternalExpectation,
} from "./external-expectation";
import {
  persistExternalFixtureReport,
  type PersistExternalFixtureReportResult,
  writeExternalRunReport,
} from "./external-report";
import {
  compareAdoptionSnapshots,
  isRepeatIdentical,
  type RepeatComparison,
  snapshotAdoption,
} from "./external-repeat";

const MANIFEST_PATH = "fixtures/external/repos.yaml";
const CLONES_DIR = "fixtures/external/repos";
const REPORTS_DIR = ".skillset/cache/fixtures";
// .skillset and skillset.yaml are ignored because in-place adoption creates
// them inside the clone; they are harness material, not part of the original
// tree being round-tripped.
const COMPARISON_EXCLUDED_PATHS = [".DS_Store", "skillset.yaml"];
const COMPARISON_EXCLUDED_PREFIXES = [".git/", ".skillset/"];
const REPORT_LIST_CAP = 100;
const REPEAT_LABEL = "repeat adoption";

export interface ExternalRepoEntry {
  readonly expect?: ExternalExpectation;
  readonly name: string;
  readonly notes?: string;
  readonly ref: string;
  readonly repo: string;
  readonly targets: readonly TargetName[];
}

export function parseExternalManifest(
  content: string,
  label: string
): readonly ExternalRepoEntry[] {
  const record = parseYamlRecord(content, label);
  const {repos} = record;
  if (!Array.isArray(repos)) {
    throw new TypeError(`skillset: expected ${label} to have a repos list`);
  }
  const entries: ExternalRepoEntry[] = [];
  const seen = new Set<string>();
  for (const raw of repos) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(
        `skillset: expected each ${label} repos entry to be a mapping`
      );
    }
    const entry = raw as Record<string, unknown>;
    const name = validateSlug(
      readManifestString(entry, "name", label),
      `${label} entry name`
    );
    const repo = readManifestString(entry, "repo", label);
    const ref = readManifestString(entry, "ref", label);
    if (!/^[0-9a-f]{40}$/u.test(ref)) {
      throw new Error(
        `skillset: ${label} entry ${name} must pin ref to a full 40-character commit SHA`
      );
    }
    if (seen.has(name)) {
      throw new Error(`skillset: ${label} has duplicate entry name ${name}`);
    }
    seen.add(name);
    const targets = readManifestTargets(entry, name, label);
    const {notes} = entry;
    if (notes !== undefined && typeof notes !== "string") {
      throw new Error(
        `skillset: ${label} entry ${name} notes must be a string`
      );
    }
    const expectation = parseExternalExpectation(entry.expect, name, label);
    entries.push({
      ...(expectation === undefined ? {} : { expect: expectation }),
      name,
      ...(notes === undefined ? {} : { notes }),
      ref,
      repo,
      targets,
    });
  }
  return entries;
}

function readManifestString(
  entry: Record<string, unknown>,
  key: string,
  label: string
): string {
  const value = entry[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `skillset: expected each ${label} repos entry to have a non-empty ${key}`
    );
  }
  return value.trim();
}

function readManifestTargets(
  entry: Record<string, unknown>,
  name: string,
  label: string
): readonly TargetName[] {
  const raw = entry.targets;
  if (raw === undefined) {return ["claude"];}
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `skillset: ${label} entry ${name} targets must be a non-empty list`
    );
  }
  const targets: TargetName[] = [];
  for (const target of raw) {
    if (!isTargetName(target)) {
      throw new Error(
        `skillset: ${label} entry ${name} targets must be ${TARGET_LIST_TEXT}`
      );
    }
    targets.push(target);
  }
  return targets;
}

export function renderExternalManifest(
  entries: readonly ExternalRepoEntry[]
): string {
  const lines = [
    "# External fixture repos: real published repos Skillset should adopt cleanly.",
    "# Managed by scripts/fixtures/external.ts; `update` re-pins refs to upstream HEAD.",
    "repos:",
  ];
  for (const entry of entries) {
    lines.push(`  - name: ${entry.name}`);
    lines.push(`    repo: ${JSON.stringify(entry.repo)}`);
    lines.push(`    ref: ${entry.ref}`);
    if (entry.targets.length !== 1 || entry.targets[0] !== "claude") {
      lines.push(`    targets: [${entry.targets.join(", ")}]`);
    }
    if (entry.notes !== undefined) {
      lines.push(`    notes: ${JSON.stringify(entry.notes)}`);
    }
    if (entry.expect !== undefined) {
      lines.push(...renderExternalExpectation(entry.expect));
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Repository-maintenance files a plugin or skill bundle does not ship. Only
 * these exact names (and the `.github/` tree) count as an expected omission;
 * every other original-only path stays unexplained until evidence classifies
 * it. `AGENTS.md` and `CLAUDE.md` are instructions for agents working on the
 * repository; a plugin runtime does not load them from the bundle. Licenses
 * and READMEs are deliberately absent: a dropped notice or a README the
 * bundle links to is not a harmless omission.
 */
const REPOSITORY_ONLY_PREFIXES = [".github/"] as const;
const REPOSITORY_ONLY_BASENAMES = new Set([
  ".editorconfig",
  "AGENTS.md",
  "CLAUDE.md",
  ".gitattributes",
  ".gitignore",
  "CHANGELOG.md",
  "CODE_OF_CONDUCT.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
]);

export interface OriginalOnlyClassification {
  /** Repository-maintenance files that are expected to stay out of a bundle. */
  readonly repositoryOnly: readonly string[];
  /** Original-only files with no recorded reason for leaving the bundle. */
  readonly unexplained: readonly string[];
}

/**
 * Split original-only paths into expected repository-only omissions and
 * unexplained ones, so a fixture report stops treating every omission alike.
 */
export function classifyOriginalOnly(
  paths: readonly string[]
): OriginalOnlyClassification {
  const repositoryOnly: string[] = [];
  const unexplained: string[] = [];
  for (const path of paths) {
    const basename = path.slice(path.lastIndexOf("/") + 1);
    const isRepositoryOnly =
      REPOSITORY_ONLY_BASENAMES.has(basename) ||
      REPOSITORY_ONLY_PREFIXES.some((prefix) => path.startsWith(prefix));
    (isRepositoryOnly ? repositoryOnly : unexplained).push(path);
  }
  return { repositoryOnly, unexplained };
}

export interface TreeComparison {
  readonly different: readonly string[];
  /** Each different path with its difference class, in `different` order. */
  readonly differentClasses: readonly ClassifiedDifference[];
  readonly generatedOnly: readonly string[];
  readonly identical: readonly string[];
  readonly originalOnly: readonly string[];
  /**
   * Unexplained original-only files that a generated file still names by
   * relative path, such as a retained hook script that runs `node index.js`
   * after `index.js` was dropped. These are likely missing runtime
   * dependencies rather than harmless omissions. Matching is by name, so a
   * mention in prose (a README) counts too; `referencedBy` shows which.
   */
  readonly referencedOmissions: readonly ReferencedOmission[];
}

export interface ReferencedOmission {
  readonly path: string;
  /** Generated files whose text names `path`, sorted. */
  readonly referencedBy: readonly string[];
}

/** Generated files larger than this are not scanned for references. */
const REFERENCE_SCAN_MAX_BYTES = 1024 * 1024;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** A root variable or `./` that may lead a bundle-relative path. */
const REFERENCE_ROOT_PREFIX = String.raw`(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}/|\$[A-Za-z_][A-Za-z0-9_]*/|\./)?`;

/**
 * A reference is the omitted path as a complete path token. It may follow a
 * root variable such as `${CLAUDE_PLUGIN_ROOT}/` or `./`, but no other path
 * segment, so `vendor/index.js` does not name a root `index.js`. Nothing that
 * extends the name may follow, so `index.js` does not match `index.json`,
 * `my-index.js` or the directory in `index.js/x`.
 */
function referencePattern(path: string): RegExp {
  return new RegExp(
    String.raw`(?<![A-Za-z0-9._/-])${REFERENCE_ROOT_PREFIX}${escapeRegExp(path)}(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])`,
    "u"
  );
}

/**
 * Find unexplained original-only files that some generated file still names.
 * Reads only regular generated files, skips symlinks and any file over
 * {@link REFERENCE_SCAN_MAX_BYTES},
 * and returns results sorted by path for deterministic reports.
 */
export async function findReferencedOmissions(
  generatedRoot: string,
  generatedPaths: readonly string[],
  originalOnly: readonly string[]
): Promise<readonly ReferencedOmission[]> {
  const candidates = classifyOriginalOnly(originalOnly).unexplained;
  if (candidates.length === 0) {return [];}
  const patterns = candidates.map((path) => ({ path, pattern: referencePattern(path) }));
  const referencedBy = new Map<string, string[]>();
  for (const generatedPath of [...generatedPaths].sort(compareStrings)) {
    const absolute = join(generatedRoot, generatedPath);
    // lstat, not stat: a symlink (possibly dangling or pointing outside the
    // tree) is compared by its target elsewhere and is never read here.
    const info = await lstat(absolute);
    if (!info.isFile() || info.size > REFERENCE_SCAN_MAX_BYTES) {continue;}
    const text = await readFile(absolute, "utf-8");
    for (const { path, pattern } of patterns) {
      if (pattern.test(text)) {
        const files = referencedBy.get(path) ?? [];
        files.push(generatedPath);
        referencedBy.set(path, files);
      }
    }
  }
  return [...referencedBy.entries()]
    .map(([path, files]) => ({ path, referencedBy: files }))
    .sort((left, right) => compareStrings(left.path, right.path));
}

/**
 * Compare an original tree against a generated tree by relative path and byte
 * equality. This is the report-only round-trip fidelity measure: it does not
 * judge which differences are acceptable, it only makes them visible.
 */
export async function compareTrees(
  originalRoot: string,
  generatedRoot: string
): Promise<TreeComparison> {
  const comparison = await compareNormalizedOutputTrees(originalRoot, generatedRoot, {
    excludePathPrefixes: COMPARISON_EXCLUDED_PREFIXES,
    excludePaths: COMPARISON_EXCLUDED_PATHS,
  });
  return {
    different: comparison.different,
    differentClasses: await classifyDifferences(originalRoot, generatedRoot, comparison.different),
    generatedOnly: comparison.rightOnly,
    identical: comparison.identical,
    originalOnly: comparison.leftOnly,
    referencedOmissions: await findReferencedOmissions(
      generatedRoot,
      [...comparison.identical, ...comparison.different, ...comparison.rightOnly],
      comparison.leftOnly
    ),
  };
}

export interface OriginalOnlySummary {
  /** Unexplained omissions that a generated file still names. */
  readonly missingDependencies: readonly ReferencedOmission[];
  readonly repositoryOnly: readonly string[];
  /** Unexplained omissions that no generated file names. */
  readonly unexplained: readonly string[];
}

/**
 * Group a comparison's original-only files for reports: repository-only
 * omissions, likely missing dependencies, and the rest.
 */
export function summarizeOriginalOnly(comparison: TreeComparison): OriginalOnlySummary {
  const { repositoryOnly, unexplained } = classifyOriginalOnly(comparison.originalOnly);
  const referenced = new Set(comparison.referencedOmissions.map((omission) => omission.path));
  return {
    missingDependencies: comparison.referencedOmissions,
    repositoryOnly,
    unexplained: unexplained.filter((path) => !referenced.has(path)),
  };
}

/** Generated files whose mentions of a path are documentation, not a runtime use. */
const DOCUMENTATION_EXTENSIONS = [".md", ".mdx", ".markdown", ".txt"] as const;

function isDocumentationPath(path: string): boolean {
  const lower = path.toLowerCase();
  return DOCUMENTATION_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/**
 * Dropped files that a non-documentation generated file still names, per
 * round trip. A script that runs `node index.js` after `index.js` was dropped
 * breaks at runtime; a README that mentions it is reported but does not fail.
 */
export function brokenReferences(
  roundTrips: readonly ExternalRoundTrip[]
): readonly string[] {
  const broken: string[] = [];
  for (const roundTrip of roundTrips) {
    for (const omission of roundTrip.comparison.referencedOmissions) {
      const runtime = omission.referencedBy.filter((path) => !isDocumentationPath(path));
      if (runtime.length === 0) continue;
      broken.push(
        escapeTerminalText(
          `${roundTrip.name} (${roundTrip.target}): ${omission.path} (named in ${runtime.join(", ")})`
        )
      );
    }
  }
  return broken;
}

/** How many blocking adoption findings a compare stage names before truncating. */
const FINDING_DETAIL_CAP = 10;

/**
 * Open error findings that adoption recorded. These are the product's own
 * verdict on the adopted source, so the fixture lane judges with them instead
 * of a fixture-only heuristic.
 */
export function blockingAdoptionFindings(
  flags: readonly MigrationFlag[]
): readonly MigrationFlag[] {
  return flags
    .filter((flag) => flag.severity === "error" && flag.state === "open")
    .toSorted(
      (left, right) =>
        compareStrings(left.code, right.code) ||
        compareStrings(left.source.path, right.source.path)
    );
}

/**
 * The compare verdict comes from adoption's blocking findings. The harness's
 * name-based reference scan stays in the detail as a cross-check, so a case
 * the product misses is still visible, but it no longer decides the result.
 */
export function compareStage(
  comparisons: number,
  findings: readonly MigrationFlag[],
  broken: readonly string[]
): ExternalStageResult {
  const parts: string[] = [];
  if (findings.length === 0) {
    parts.push(`${comparisons} target projection comparison(s) completed`);
  } else {
    const listed = findings
      .slice(0, FINDING_DETAIL_CAP)
      .map((flag) => escapeTerminalText(`${flag.code} at ${flag.source.path}`));
    const overflow = findings.length - listed.length;
    parts.push(
      `${findings.length} open adoption finding(s) need review: ${listed.join("; ")}${overflow > 0 ? ` (and ${overflow} more)` : ""}`
    );
  }
  if (broken.length > 0) {
    parts.push(
      `harness cross-check: ${broken.length} dropped file(s) still named by generated files: ${broken.join("; ")}`
    );
  }
  return { detail: parts.join("; "), ok: findings.length === 0, stage: "compare" };
}

export interface ExternalStageResult {
  readonly detail: string;
  readonly ok: boolean;
  readonly stage: ExternalStageName;
}

export interface ExternalRoundTrip {
  readonly comparison: TreeComparison;
  readonly generatedRoot: string;
  readonly kind: "plugin" | "skill";
  readonly name: string;
  readonly originalRoot: string;
  readonly target: TargetName;
}

/** What init's whole-repo survey saw: import candidates plus the recognized
 * surfaces it cannot import yet (structured skips with reasons). */
export interface ExternalSurvey {
  readonly candidates: readonly SetupImportCandidate[];
  readonly diagnostics: readonly PluginAdoptionDiagnostic[];
  readonly skips: readonly SurveySkip[];
}

export interface ExternalRunReport {
  readonly name: string;
  readonly ok: boolean;
  readonly roundTrips: readonly ExternalRoundTrip[];
  readonly stages: readonly ExternalStageResult[];
  readonly summary: ExternalRunSummary;
  readonly survey: ExternalSurvey;
}

export interface ExternalRunSummary {
  /** Adoption's own behavior totals, the counts its receipt keeps. */
  readonly behavior: SkillsetAdoptionBehaviorCounts;
  readonly importedUnits: number;
  readonly migrationFlags: number;
  readonly renderResults: SkillsetReportRenderResultCounts;
}

const EMPTY_RUN_SUMMARY: ExternalRunSummary = {
  behavior: { lost: 0, normalized: 0, preserved: 0, review: 0, unsupported: 0 },
  importedUnits: 0,
  migrationFlags: 0,
  renderResults: { failed: 0, rendered: 0, skipped: 0, unsupported: 0 },
};

/** How many dirty paths a failed purity stage lists before truncating. */
const PURITY_DETAIL_CAP = 10;

/**
 * The purity invariant: adoption may only ever create root skillset.yaml and
 * paths under .skillset/. Any other path reported by `git status` after a run
 * is a toolchain defect.
 * Older in-repo cache payloads may show up in status for pre-XDG runs; that is
 * fine when they stay under .skillset/.
 */
export async function checkClonePurity(
  clonePath: string
): Promise<{ readonly dirtyPaths: readonly string[]; readonly ok: boolean }> {
  const output = await gitOutput(
    clonePath,
    "status",
    "--porcelain",
    "--untracked-files=all"
  );
  const dirtyPaths: string[] = [];
  for (const line of output.split("\n")) {
    if (line.trim().length === 0) {continue;}
    // Porcelain v1: two status chars, a space, then the path (renames list
    // `old -> new`; both sides must stay under .skillset/).
    for (const rawPath of line.slice(3).split(" -> ")) {
      const path = rawPath.replaceAll('"', "");
      if (path !== "skillset.yaml" && !path.startsWith(".skillset/")) {dirtyPaths.push(path);}
    }
  }
  return {
    dirtyPaths: dirtyPaths.toSorted(compareStrings),
    ok: dirtyPaths.length === 0,
  };
}

/**
 * Reruns must start clean: import never overwrites, so a prior run's
 * skillset.yaml + .skillset/ adoption would fail the next one. Only untracked
 * leftovers are cleaned; a clone that tracks Skillset source is not ours to
 * delete.
 */
async function cleanSkillsetLeftovers(clonePath: string): Promise<void> {
  const tracked = await gitOutput(clonePath, "ls-files", "--", "skillset.yaml", ".skillset");
  if (tracked.trim().length > 0) {
    throw new Error(
      `skillset: clone ${clonePath} has tracked Skillset source files; refusing to clean`
    );
  }
  await runGit(clonePath, "clean", "-fdx", "-q", "--", "skillset.yaml", ".skillset");
}

/**
 * Adopt one external repo clone in place via the product command
 * (`adoptSkillset`): survey, import every candidate (instructions included),
 * lint, and build with the isolated mirror (reported under the logical
 * .skillset/cache/latest/ path and stored in XDG cache). The harness adds only
 * what the product command does not own: the purity invariant and the
 * round-trip comparison of the original clone against each requested target
 * projection.
 */
export async function runExternalRepo(
  name: string,
  clonePath: string,
  targets: readonly TargetName[]
): Promise<ExternalRunReport> {
  const stages: ExternalStageResult[] = [];
  const roundTrips: ExternalRoundTrip[] = [];
  const cloneCacheContext = createOperationalPathContext(clonePath);
  let summary = EMPTY_RUN_SUMMARY;

  await cleanSkillsetLeftovers(clonePath);

  let survey: ExternalSurvey = { candidates: [], diagnostics: [], skips: [] };
  let adopt: AdoptReport;
  try {
    adopt = await adoptSkillset(clonePath, { targets, write: true });
  } catch (error) {
    stages.push({ detail: errorMessage(error), ok: false, stage: "init" });
    return { name, ok: false, roundTrips, stages, summary, survey };
  }

  summary = {
    behavior: adoptionBehaviorCounts(adoptReportBehavior(adopt)),
    importedUnits: new Set(
      adopt.imports.flatMap((result) =>
        result.units.map((unit) => `${unit.kind}:${unit.name}`)
      )
    ).size,
    migrationFlags: adopt.migrationFlags?.length ?? 0,
    renderResults: summarizeRenderResults(adopt.renderResults),
  };

  const { candidates } = adopt;
  survey = {
    candidates,
    diagnostics: adopt.surveyDiagnostics,
    skips: adopt.surveySkips,
  };
  const blockingDiagnostics = adopt.surveyDiagnostics.filter(
    (diagnostic) => diagnostic.severity === "error"
  );
  stages.push({
    detail:
      `${candidates.length} import candidate(s): ${candidates.map((candidate) => `${candidate.kind}:${candidate.path}`).join(", ") || "none"}` +
      (adopt.surveyDiagnostics.length === 0
        ? ""
        : `; ${adopt.surveyDiagnostics.length} plugin candidate diagnostic(s): ${adopt.surveyDiagnostics.map((diagnostic) => diagnostic.code).join(", ")}`),
    ok: candidates.length > 0 && blockingDiagnostics.length === 0,
    stage: "init",
  });
  if (candidates.length === 0 || blockingDiagnostics.length > 0) {
    return { name, ok: false, roundTrips, stages, summary, survey };
  }

  const imported: {
    readonly kind: "plugin" | "skill";
    readonly name: string;
    readonly sourcePath: string;
  }[] = [];
  for (const result of adopt.imports) {
    const label = `${result.candidate.kind}:${result.candidate.path}`;
    stages.push({
      detail: result.ok
        ? `${label} -> ${result.detail}`
        : `${label}: ${result.detail}`,
      ok: result.ok,
      stage: "import",
    });
    imported.push(...result.units);
  }

  const lintErrors = adopt.lintIssues.filter(
    (issue) => issue.severity === "error"
  );
  stages.push({
    detail:
      adopt.migrationError !== undefined
        ? `not run: ${adopt.migrationError}`
        : lintErrors.length === 0
        ? `${adopt.lintIssues.length} lint issue(s), 0 errors`
        : `${lintErrors.length} lint error(s): ${lintErrors
            .slice(0, 3)
            .map((issue) => `${issue.path}: ${issue.code}`)
            .join("; ")}`,
    ok: adopt.migrationError === undefined && lintErrors.length === 0,
    stage: "lint",
  });

  stages.push({
    detail:
      (adopt.migrationError === undefined ? adopt.buildError : `not run: ${adopt.migrationError}`) ??
      `wrote ${adopt.builtFiles} generated files under ${ISOLATED_OUT_ROOT}/`,
    ok: adopt.migrationError === undefined && adopt.buildError === undefined,
    stage: "build",
  });

  try {
    const purity = await checkClonePurity(clonePath);
    const listed = purity.dirtyPaths.slice(0, PURITY_DETAIL_CAP);
    const overflow = purity.dirtyPaths.length - listed.length;
    stages.push({
      detail: purity.ok
        ? "git status reports nothing outside skillset.yaml and .skillset/"
        : `dirty paths outside skillset.yaml and .skillset/: ${listed.join(", ")}${overflow > 0 ? ` (and ${overflow} more)` : ""}`,
      ok: purity.ok,
      stage: "purity",
    });
  } catch (error) {
    stages.push({ detail: errorMessage(error), ok: false, stage: "purity" });
  }

  // A failed isolated build already records the graph-load error. Retrying the
  // load here would prevent the harness from returning its failed report.
  if (adopt.buildError !== undefined || adopt.migrationError !== undefined) {
    return { name, ok: false, roundTrips, stages, summary, survey };
  }

  try {
    const graph = await loadBuildGraph(clonePath);
    for (const item of imported) {
      const plugin = graph.plugins.find((candidate) => candidate.id === item.name);
      if (item.kind === "plugin" && plugin === undefined) {
        throw new Error(`skillset: imported plugin ${item.name} is missing from the resolved graph`);
      }
      for (const target of targets) {
        const generatedRoot = item.kind === "plugin"
          ? join(
              ISOLATED_OUT_ROOT,
              pluginBundleRoot(
                graph.root.outputs.plugins[target],
                target,
                plugin!
              )
            )
          : join(ISOLATED_OUT_ROOT, graph.root.outputs.skills[target], item.name);
        const generatedRootPath = resolveOperationalPath(cloneCacheContext, generatedRoot);
        const originalRoot =
          item.sourcePath === "." ? clonePath : join(clonePath, item.sourcePath);
        roundTrips.push({
          comparison: await compareTrees(
            originalRoot,
            generatedRootPath
          ),
          generatedRoot,
          kind: item.kind,
          name: item.name,
          originalRoot:
            relative(clonePath, originalRoot) === ""
              ? "."
              : relative(clonePath, originalRoot),
          target,
        });
      }
    }
    stages.push(
      compareStage(
        roundTrips.length,
        blockingAdoptionFindings(adopt.migrationFlags ?? []),
        brokenReferences(roundTrips)
      )
    );
  } catch (error) {
    stages.push({ detail: errorMessage(error), ok: false, stage: "compare" });
  }

  stages.push(await repeatAdoptionStage(clonePath, targets, cloneCacheContext));

  return {
    name,
    ok: stages.every((stage) => stage.ok),
    roundTrips,
    stages,
    summary,
    survey,
  };
}

/**
 * Adopts the clone a second time from a clean start and compares the adopted
 * source and isolated build with the first adoption. Reported as a compare
 * stage entry because the fixture report's phase keys are fixed.
 */
async function repeatAdoptionStage(
  clonePath: string,
  targets: readonly TargetName[],
  cacheContext: OperationalPathContext
): Promise<ExternalStageResult> {
  const generatedRootPath = resolveOperationalPath(cacheContext, ISOLATED_OUT_ROOT);
  try {
    const first = await snapshotAdoption(clonePath, generatedRootPath);
    await cleanSkillsetLeftovers(clonePath);
    await rm(generatedRootPath, { force: true, recursive: true });
    const again = await adoptSkillset(clonePath, { targets, write: true });
    if (again.migrationError !== undefined || again.buildError !== undefined) {
      return {
        detail: `${REPEAT_LABEL}: second adoption failed: ${again.migrationError ?? again.buildError}`,
        ok: false,
        stage: "compare",
      };
    }
    const comparison = compareAdoptionSnapshots(
      first,
      await snapshotAdoption(clonePath, generatedRootPath)
    );
    return repeatStage(comparison, first.size);
  } catch (error) {
    return { detail: `${REPEAT_LABEL}: ${errorMessage(error)}`, ok: false, stage: "compare" };
  }
}

export function repeatStage(
  comparison: RepeatComparison,
  fileCount: number
): ExternalStageResult {
  if (isRepeatIdentical(comparison)) {
    return {
      detail: `${REPEAT_LABEL}: ${fileCount} adopted and generated file(s) identical`,
      ok: true,
      stage: "compare",
    };
  }
  const groups: string[] = [];
  for (const [label, paths] of [
    ["changed", comparison.changed],
    ["first only", comparison.firstOnly],
    ["second only", comparison.secondOnly],
  ] as const) {
    if (paths.length === 0) {continue;}
    const listed = paths.slice(0, PURITY_DETAIL_CAP);
    const overflow = paths.length - listed.length;
    groups.push(`${label}: ${listed.join(", ")}${overflow > 0 ? ` (and ${overflow} more)` : ""}`);
  }
  return {
    detail: `${REPEAT_LABEL} not deterministic; ${groups.join("; ")}`,
    ok: false,
    stage: "compare",
  };
}

export function renderRunReportMarkdown(
  report: ExternalRunReport,
  entry: Pick<ExternalRepoEntry, "ref" | "repo">
): string {
  const lines = [
    `# External fixture run: ${report.name}`,
    "",
    `- repo: ${entry.repo}`,
    `- ref: ${entry.ref}`,
    `- result: ${report.ok ? "pass" : "fail"}`,
    "",
    "## Conformance Evidence",
    "",
    "This report is opt-in external adoption conformance evidence. It proves the pinned repo can be acquired, adopted into source, linted, built into the isolated mirror, and checked for live-tree purity without mutating target runtime locations. Reference this report path from adapter conformance coverage or feature-registry evidence when an external repo is the supporting fixture.",
    "",
    "## Stages",
    "",
  ];
  for (const stage of report.stages) {
    lines.push(`- ${stage.ok ? "ok" : "FAIL"} ${stage.stage}: ${stage.detail}`);
  }
  lines.push("", "## Survey", "");
  if (
    report.survey.candidates.length === 0 &&
    report.survey.diagnostics.length === 0 &&
    report.survey.skips.length === 0
  ) {
    lines.push("No adoptable surfaces recognized.");
  }
  for (const candidate of report.survey.candidates) {
    const sources = candidate.plugin === undefined ? "" : ` (sources: ${candidate.plugin.paths.map((path) => `\`${path}\``).join(", ")})`;
    lines.push(`- candidate ${candidate.kind}: \`${candidate.path}\`${sources}`);
  }
  for (const diagnostic of report.survey.diagnostics) {
    lines.push(
      `- ${diagnostic.severity} \`${diagnostic.code}\`: ${diagnostic.message} Resolution: ${diagnostic.recommendation}`
    );
  }
  for (const skip of report.survey.skips) {
    lines.push(`- skipped ${skip.surface} \`${skip.path}\`: ${skip.reason}`);
  }
  lines.push("", "## Round-trip (target projections, report-only)", "");
  if (report.roundTrips.length === 0) {
    lines.push("No imported units to compare.");
  }
  for (const roundTrip of report.roundTrips) {
    const { comparison } = roundTrip;
    const originalOnly = summarizeOriginalOnly(comparison);
    const total =
      comparison.identical.length +
      comparison.different.length +
      comparison.originalOnly.length;
    lines.push(
      `### ${roundTrip.kind} ${roundTrip.name} (${roundTrip.target})`,
      "",
      `Original \`${roundTrip.originalRoot}\` vs generated \`${roundTrip.generatedRoot}\`.`,
      "",
      `- identical: ${comparison.identical.length}/${total} original files`,
      `- different: ${comparison.different.length} (${formatDifferenceCounts(countDifferenceClasses(comparison.differentClasses))})`,
      `- original-only (not represented in generated output): ${comparison.originalOnly.length} (${originalOnly.missingDependencies.length} still referenced, ${originalOnly.unexplained.length} unexplained, ${originalOnly.repositoryOnly.length} repository-only)`,
      `- generated-only (added by the compiler): ${comparison.generatedOnly.length}`,
      ""
    );
    for (const differenceClass of DIFFERENCE_CLASSES) {
      appendCappedList(
        lines,
        `Different, ${differenceClass}`,
        comparison.differentClasses.filter((entry) => entry.class === differenceClass).map((entry) => entry.path)
      );
    }
    appendCappedList(
      lines,
      "Original-only, still referenced by generated files",
      originalOnly.missingDependencies.map(
        (omission) => `${omission.path} (named in ${omission.referencedBy.join(", ")})`
      )
    );
    appendCappedList(lines, "Original-only, unexplained", originalOnly.unexplained);
    appendCappedList(lines, "Original-only, repository-only", originalOnly.repositoryOnly);
    appendCappedList(lines, "Generated-only", comparison.generatedOnly);
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Render class counts as `1 formatting, 2 content`, or `none` when empty. */
export function formatDifferenceCounts(counts: Readonly<Record<DifferenceClass, number>>): string {
  const parts = DIFFERENCE_CLASSES.filter((name) => counts[name] > 0).map((name) => `${counts[name]} ${name}`);
  return parts.length === 0 ? "none" : parts.join(", ");
}

function appendCappedList(
  lines: string[],
  title: string,
  paths: readonly string[]
): void {
  if (paths.length === 0) {return;}
  lines.push(`#### ${title}`, "");
  for (const path of paths.slice(0, REPORT_LIST_CAP))
    {lines.push(`- \`${path}\``);}
  if (paths.length > REPORT_LIST_CAP)
    {lines.push(`- ... and ${paths.length - REPORT_LIST_CAP} more`);}
  lines.push("");
}

async function readManifest(
  rootPath: string
): Promise<{
  readonly entries: readonly ExternalRepoEntry[];
  readonly sha256: string;
}> {
  const path = join(rootPath, MANIFEST_PATH);
  const content = await readFile(path, "utf-8");
  return {
    entries: parseExternalManifest(content, MANIFEST_PATH),
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
  };
}

function selectEntries(
  entries: readonly ExternalRepoEntry[],
  name: string | undefined
): readonly ExternalRepoEntry[] {
  if (name === undefined) {return entries;}
  const selected = entries.filter((entry) => entry.name === name);
  if (selected.length === 0) {
    throw new Error(
      `skillset: no external fixture named ${name} in ${MANIFEST_PATH}`
    );
  }
  return selected;
}

async function syncRepo(
  rootPath: string,
  entry: ExternalRepoEntry
): Promise<void> {
  const clonePath = join(rootPath, CLONES_DIR, entry.name);
  if (!(await exists(join(clonePath, ".git")))) {
    await mkdir(clonePath, { recursive: true });
    await runGit(clonePath, "init", "-q");
    await runGit(clonePath, "remote", "add", "origin", entry.repo);
  }
  const origin = await gitOutput(
    clonePath,
    "remote",
    "get-url",
    "origin"
  ).catch(() => "");
  if (origin.trim() !== entry.repo) {
    await runGit(clonePath, "remote", "set-url", "origin", entry.repo);
  }
  const current = await gitOutput(
    clonePath,
    "rev-parse",
    "--verify",
    "--quiet",
    "HEAD"
  ).catch(() => "");
  // Drop prior run artifacts (in-place .skillset/ adoptions included) so every
  // sync leaves a pristine tree, even when the clone is already at the ref.
  if (current.trim().length > 0) {
    await runGit(clonePath, "reset", "--hard", "-q");
  }
  await runGit(clonePath, "clean", "-fdx", "-q");
  if (current.trim() === entry.ref) {
    console.log(`external: ${entry.name} already at ${entry.ref.slice(0, 12)}`);
    return;
  }
  await runGit(clonePath, "fetch", "--depth", "1", "origin", entry.ref);
  await runGit(clonePath, "checkout", "-q", "--detach", "FETCH_HEAD");
  console.log(`external: ${entry.name} synced to ${entry.ref.slice(0, 12)}`);
}

export interface ExternalFixtureExecutionResult {
  readonly entry: ExternalRepoEntry;
  readonly report: ExternalRunReport;
  readonly reportDir: string;
  readonly receipt: PersistExternalFixtureReportResult;
}

interface ExternalFixtureExecutionTestHooks {
  readonly acquire?: (
    rootPath: string,
    entry: ExternalRepoEntry
  ) => Promise<void>;
  readonly run?: (
    name: string,
    clonePath: string,
    targets: readonly TargetName[]
  ) => Promise<ExternalRunReport>;
}

export interface RunSelectedExternalFixturesInput {
  readonly entries: readonly ExternalRepoEntry[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly manifestEntryCount: number;
  readonly manifestSha256: string;
  readonly rootPath: string;
  /** Deterministic seams for focused orchestration tests only. */
  readonly testHooks?: ExternalFixtureExecutionTestHooks;
}

/**
 * Executes and receipts each selected fixture independently. Acquisition and
 * every pre-adoption setup step are inside the per-entry failure boundary, so
 * one partial clone or setup failure cannot suppress later fixture receipts.
 */
export async function runSelectedExternalFixtures(
  input: RunSelectedExternalFixturesInput
): Promise<readonly ExternalFixtureExecutionResult[]> {
  const reportCacheContext = await operationalContextForRoot(input.rootPath);
  const results: ExternalFixtureExecutionResult[] = [];
  for (const entry of input.entries) {
    const report = await executeExternalFixtureEntry(
      input.rootPath,
      entry,
      input.testHooks
    );
    const reportDir = resolveOperationalPath(
      reportCacheContext,
      join(REPORTS_DIR, entry.name)
    );
    const evidence = await writeExternalRunReport(reportDir, report, entry);
    const receipt = await persistExternalFixtureReport({
      entry,
      ...(input.env === undefined ? {} : { env: input.env }),
      evidence: [evidence],
      manifestEntryCount: input.manifestEntryCount,
      manifestSha256: input.manifestSha256,
      report,
      rootPath: input.rootPath,
    });
    results.push({ entry, receipt, report, reportDir });
  }
  return results;
}

async function executeExternalFixtureEntry(
  rootPath: string,
  entry: ExternalRepoEntry,
  testHooks: ExternalFixtureExecutionTestHooks = {}
): Promise<ExternalRunReport> {
  const clonePath = join(rootPath, CLONES_DIR, entry.name);
  try {
    await (testHooks.acquire ?? syncRepo)(rootPath, entry);
  } catch (error) {
    return failedExternalRunReport(entry.name, "acquire", error);
  }

  let report: ExternalRunReport;
  try {
    report = await (testHooks.run ?? runExternalRepo)(
      entry.name,
      clonePath,
      entry.targets
    );
  } catch (error) {
    report = failedExternalRunReport(entry.name, "init", error);
  }
  return {
    ...report,
    stages: [
      { detail: "pinned fixture acquired", ok: true, stage: "acquire" },
      ...report.stages.filter((stage) => stage.stage !== "acquire"),
    ],
  };
}

function failedExternalRunReport(
  name: string,
  stage: "acquire" | "init",
  error: unknown
): ExternalRunReport {
  return {
    name,
    ok: false,
    roundTrips: [],
    stages: [{ detail: errorMessage(error), ok: false, stage }],
    summary: EMPTY_RUN_SUMMARY,
    survey: { candidates: [], diagnostics: [], skips: [] },
  };
}

async function updateRepo(
  rootPath: string,
  entry: ExternalRepoEntry
): Promise<ExternalRepoEntry> {
  const output = await gitOutput(rootPath, "ls-remote", entry.repo, "HEAD");
  const ref = output.split(/\s+/u)[0];
  if (ref === undefined || !/^[0-9a-f]{40}$/u.test(ref)) {
    throw new Error(
      `skillset: could not resolve upstream HEAD for ${entry.repo}`
    );
  }
  if (ref === entry.ref) {
    console.log(
      `external: ${entry.name} already pinned to upstream HEAD ${ref.slice(0, 12)}`
    );
    return entry;
  }
  console.log(
    `external: ${entry.name} re-pinned ${entry.ref.slice(0, 12)} -> ${ref.slice(0, 12)}`
  );
  return { ...entry, ref };
}

async function runGit(cwd: string, ...args: readonly string[]): Promise<void> {
  await gitOutput(cwd, ...args);
}

async function gitOutput(
  cwd: string,
  ...args: readonly string[]
): Promise<string> {
  return gitOutputWithEnv(cwd, args, process.env);
}

async function gitOutputWithEnv(
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): Promise<string> {
  const proc = Bun.spawn({
    cmd: ["git", "-C", cwd, ...args],
    env: gitSafeEnv(env),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}\n${stdout}${stderr}`.trim()
    );
  }
  return stdout;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeRenderResults(
  results: readonly SkillsetRenderResult[]
): SkillsetReportRenderResultCounts {
  const counts = {
    failed: 0,
    rendered: 0,
    skipped: 0,
    unsupported: 0,
  };
  for (const result of results) {
    if (result.status === "failed") counts.failed += 1;
    else if (result.status === "unsupported") counts.unsupported += 1;
    else if (
      result.status === "externally_managed" ||
      result.status === "intentionally_skipped"
    )
      counts.skipped += 1;
    else counts.rendered += 1;
  }
  return counts;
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
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const [verb, name] = process.argv.slice(2);
  if (verb !== "sync" && verb !== "update" && verb !== "run") {
    console.error(
      "usage: bun scripts/fixtures/external.ts <sync|update|run> [name]"
    );
    process.exit(1);
  }
  const rootPath = resolve(import.meta.dir, "../..");
  const { entries, sha256: manifestSha256 } = await readManifest(rootPath);
  const selected = selectEntries(entries, name);

  if (verb === "update") {
    const updated = new Map<string, ExternalRepoEntry>();
    for (const entry of selected)
      {updated.set(entry.name, await updateRepo(rootPath, entry));}
    const next = entries.map((entry) => updated.get(entry.name) ?? entry);
    await writeFile(
      join(rootPath, MANIFEST_PATH),
      renderExternalManifest(next)
    );
    for (const entry of next.filter((candidate) =>
      updated.has(candidate.name)
    )) {
      await syncRepo(rootPath, entry);
    }
    return;
  }

  if (verb === "sync") {
    for (const entry of selected) {await syncRepo(rootPath, entry);}
    return;
  }

  const executions = await runSelectedExternalFixtures({
    entries: selected,
    manifestEntryCount: entries.length,
    manifestSha256,
    rootPath,
  });
  let matched = 0;
  const drifted: string[] = [];
  for (const { entry, receipt, report } of executions) {
    for (const stage of report.stages) {
      console.log(
        `  ${stage.ok ? "ok" : "FAIL"} ${stage.stage}: ${stage.detail.split("\n")[0]}`
      );
    }
    for (const roundTrip of report.roundTrips) {
      const { comparison } = roundTrip;
      const originalOnly = summarizeOriginalOnly(comparison);
      console.log(
        `  round-trip ${roundTrip.kind} ${roundTrip.name} (${roundTrip.target}): ${comparison.identical.length} identical, ` +
          `${comparison.different.length} different (${formatDifferenceCounts(countDifferenceClasses(comparison.differentClasses))}), ${comparison.originalOnly.length} original-only ` +
          `(${originalOnly.missingDependencies.length} still referenced, ${originalOnly.unexplained.length} unexplained, ` +
          `${originalOnly.repositoryOnly.length} repository-only), ` +
          `${comparison.generatedOnly.length} generated-only`
      );
    }
    console.log(
      `external: ${entry.name} ${report.ok ? "passed" : "failed"} (${join(REPORTS_DIR, entry.name, "report.md")})`
    );
    console.log(`  report: ${receipt.stored.report.id}`);
    console.log(`  show: skillset report show ${receipt.stored.report.id}`);
    console.log(`  path: ${receipt.stored.resolvedPath}`);
    if (entry.expect === undefined) {
      if (!report.ok) {process.exitCode = 1;}
      continue;
    }
    const outcome = evaluateExternalExpectation(
      report.stages,
      entry.expect,
      countDifferenceClasses(report.roundTrips.flatMap((roundTrip) => roundTrip.comparison.differentClasses))
    );
    console.log(
      `  expectation: ${outcome.matched ? "matched" : "DRIFT"}: ${outcome.detail}`
    );
    if (outcome.matched) {matched += 1;} else {
      drifted.push(entry.name);
      process.exitCode = 1;
    }
  }
  if (matched + drifted.length > 0) {
    console.log(
      `external: expectations ${matched} matched, ${drifted.length} drifted${drifted.length > 0 ? ` (${drifted.join(", ")})` : ""}`
    );
  }
}

async function operationalContextForRoot(rootPath: string): Promise<OperationalPathContext> {
  try {
    const graph = await loadBuildGraph(rootPath);
    return createOperationalPathContext(rootPath, {
      ...(graph.root.workspace.cacheKey === undefined ? {} : { workspaceCacheKey: graph.root.workspace.cacheKey }),
    });
  } catch {
    return createOperationalPathContext(rootPath);
  }
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(errorMessage(error));
    process.exit(1);
  });
}
