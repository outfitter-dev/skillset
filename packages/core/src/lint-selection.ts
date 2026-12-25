import path from "node:path";

import { transitiveReaders, type LintAccessByUnit, type ResolvedLintPolicy } from "@skillset/lint";
import type {
  LintFactSet,
  LintMissingEvidence,
  LintObservation,
  LintSelection,
  LintUnitSource,
} from "@skillset/schema";

import { policyFiles } from "./lint-policy-files";
import { findLink } from "./lint-source-links";
import { REPO_OPERATIONAL_CACHE_ROOT } from "./operational-cache";
import { OUTPUT_BACKUP_ROOT } from "./output-safety";
import { compareStrings, isPathInside, logicalDiagnosticPath } from "./path";
import type { BuildGraph } from "./types";
import { workspaceChangesDir } from "./workspace-state";

/** One file that differs from the baseline. A rename is a deletion and an addition. */
export interface LintChangedPath {
  /** `ignored` is a file Git does not track by rule, so whether it changed is unknown. */
  readonly kind: "added" | "deleted" | "ignored" | "modified";
  /** Relative to the workspace root, with forward slashes. A directory whose files Git does not list ends in `/`. */
  readonly path: string;
}

export interface LintChanges {
  /** What each unit could do at the baseline. Needed only when `workspace/grant-widened` can run. */
  readonly access?: LintObservation<LintAccessByUnit>;
  readonly paths: LintObservation<readonly LintChangedPath[]>;
  /**
   * The policy at the baseline, empty when it had none. Missing when neither
   * side has a policy, or when `paths` already says why the baseline is unknown.
   */
  readonly policy?: LintObservation<ResolvedLintPolicy>;
  readonly since: string;
}

/** Entries of a source root that hold Skillset's own records and copies, not source. */
const STATE_ENTRIES: ReadonlySet<string> = new Set([
  path.posix.basename(workspaceChangesDir()),
  path.posix.basename(OUTPUT_BACKUP_ROOT),
  path.posix.basename(REPO_OPERATIONAL_CACHE_ROOT),
]);

/** Entries of a source root whose content can bear on any unit. */
const WORKSPACE_ENTRIES: ReadonlySet<string> = new Set(["LICENSE.txt", "hooks", "tests", "tests.yaml"]);

const OVERRIDE_FILE = "AGENTS.override.md";

/**
 * What lint reads, for a caller that asks Git which of it is ignored: the
 * source, the policy, and the files that would shadow a rule's output.
 */
export function lintedLocations(workspace: BuildGraph, policy?: ResolvedLintPolicy): readonly string[] {
  const graph = withPolicyFiles(workspace, policy);
  return [...new Set([
    ...sourceInputs(graph),
    ...overrideFiles(graph),
  ])];
}

/** A policy file can bear on any unit, as the workspace config can. */
function withPolicyFiles(graph: BuildGraph, policy: ResolvedLintPolicy = []): BuildGraph {
  const files = policyFiles(policy).map((file) => path.join(graph.rootPath, file));
  return { ...graph, externalInputPaths: [...graph.externalInputPaths, ...files] };
}

/** Where a file would shadow a rule's output. */
function overrideFiles(graph: BuildGraph): readonly string[] {
  return ["", ...ruleScopes(graph)].map((scope) => path.posix.join(scope, OVERRIDE_FILE));
}

function ruleScopes(graph: BuildGraph): readonly string[] {
  return graph.rules.flatMap(({ expandedScopes, scopeDir }) => expandedScopes ?? [scopeDir]);
}

function sourceInputs(graph: BuildGraph): readonly string[] {
  return [logicalDiagnosticPath(graph.rootPath, graph.sourceRootPath), ...configInputs(graph)];
}

/** A link in the source, or on the way to a directory or override file that rules check. */
function linkInSource(graph: BuildGraph): string | undefined {
  return findLink(graph.rootPath, [...ruleScopes(graph), ...overrideFiles(graph)], sourceInputs(graph), (file) =>
    STATE_ENTRIES.has(sourceEntry(graph, file) ?? "")
  );
}

/** Whether `file` is source or configuration, whatever unit it belongs to. */
function isSourceFile(graph: BuildGraph, file: string): boolean {
  const entry = sourceEntry(graph, file);
  return entry === undefined
    ? sourceInputs(graph).some((input) => overlaps(input, file))
    : !STATE_ENTRIES.has(entry) || configInputs(graph).some((input) => overlaps(input, file));
}

/** Whether `file` is at or below `input`, or is a directory around it. */
function overlaps(input: string, file: string): boolean {
  const options = { allowEqual: true, path: path.posix };
  return isPathInside(input, file, options) || (file.endsWith("/") && isPathInside(file, input, options));
}

/**
 * The units a set of changes can affect: those that own a changed file, every
 * reader of one, and the plugin and workspace around them, whose rules add up
 * their members. When that cannot be told, everything is selected.
 */
export function selectChanged(
  workspace: BuildGraph,
  facts: LintFactSet,
  generated: ReadonlySet<string>,
  { paths, policy: baseline, since }: LintChanges,
  policy?: ResolvedLintPolicy
): Omit<LintSelection, "notSelected"> {
  const graph = withPolicyFiles(workspace, policy);
  const missingEvidence: LintMissingEvidence[] = [];
  const changed = paths.state === "observed"
    ? paths.value
      // Skillset's own cache is usually ignored, and it is not a change unless configuration is read from it.
      .filter(({ kind, path: file }) =>
        kind !== "ignored" || !STATE_ENTRIES.has(sourceEntry(graph, file) ?? "") || isSourceFile(graph, file)
      )
      .toSorted((left, right) => compareStrings(left.path, right.path))
    : [];
  if (paths.state !== "observed") missingEvidence.push({ code: "baseline-unavailable", message: paths.reason });
  if (facts.references.unavailable !== undefined) {
    missingEvidence.push({
      code: "references-unavailable",
      message: "the render failed, so the readers of shared files are unknown",
    });
  }

  const sources = changed.filter((change) => isSourceFile(graph, change.path));
  const selected = new Set<string>();
  const unowned: string[] = [];
  const link = linkInSource(graph);
  let everything = missingEvidence.length > 0
    ? "some evidence is missing"
    : link && `${link} is a symbolic link, so Git can't tell what changed behind it`;
  if (baseline !== undefined && baseline.state !== "observed") {
    everything ??= `the lint policy at ${since} can't be read, so what it changed is unknown`;
  }
  for (const change of sources) {
    const reason = everythingReason(graph, facts, change);
    everything ??= reason;
    if (reason !== undefined) continue;
    const ids = affectedBy(graph, facts, change.path);
    for (const id of ids) selected.add(id);
    if (ids.length === 0 && facts.references.unavailable === undefined) unowned.push(change.path);
  }

  // Rules read which directories exist and which files shadow their output. A
  // new generated file changes neither, but deleting one can remove its directory.
  const moved = changed.filter(({ kind, path: file }) =>
    sourceEntry(graph, file) === undefined &&
    (file.endsWith("/") || kind === "deleted" || (kind !== "modified" && !generated.has(file)))
  ).length;
  const rules = facts.units.filter(({ kind }) => kind === "rule").map(({ id }) => id);
  const everyRule = moved > 0 && rules.length > 0 && everything === undefined;
  if (everyRule) for (const id of rules) selected.add(id);

  const units = facts.units.filter(({ id }) => everything !== undefined || selected.has(id));
  return {
    changedPaths: sources.map((change) => change.path),
    ...(everyRule
      ? { everyRule: `${moved} ${moved === 1 ? "change" : "changes"} outside the source root can add or remove what rules check` }
      : {}),
    ...(everything === undefined ? {} : { everything }),
    ignoredPaths: sources.filter(({ kind }) => kind === "ignored").length,
    missingEvidence,
    otherChangedPaths: changed.length - sources.length,
    since,
    units: withAggregates(facts, units),
    unownedPaths: unowned,
  };
}

/** Why a changed source file can affect every unit, if it can. */
function everythingReason(
  graph: BuildGraph,
  facts: LintFactSet,
  { kind, path: file }: LintChangedPath
): string | undefined {
  if (file.endsWith("/")) return `Git lists ${file} but not what changed inside it`;
  const entry = sourceEntry(graph, file);
  // The workspace no longer shows who read a file that is gone, unless its skill is still there.
  const readersGone = kind === "deleted" && unitAt(facts, file)?.kind !== "skill";
  if (!readersGone && !isConfigInput(graph, file) && !WORKSPACE_ENTRIES.has(entry ?? "")) return undefined;
  switch (kind) {
    case "deleted":
      return `${file} was deleted`;
    case "ignored":
      return `Git ignores ${file}, so whether it changed is unknown`;
    default:
      return `${file} changed`;
  }
}

function affectedBy(graph: BuildGraph, facts: LintFactSet, file: string): readonly string[] {
  const readers = transitiveReaders(facts.references, file);
  const owner = unitAt(facts, file);
  return [
    ...(readers.state === "observed" ? readers.value : []),
    ...declaredBy(graph, facts, file),
    ...(owner === undefined ? [] : [owner.id]),
    // A plugin's manifest sets defaults for its skills.
    ...(owner?.kind === "plugin" && owner.path === file
      ? facts.units.filter(({ plugin }) => plugin === owner.id).map(({ id }) => id)
      : []),
  ];
}

/** Skills that declare `file` as a resource. The render does not record this for a skill it leaves out. */
function declaredBy(graph: BuildGraph, facts: LintFactSet, file: string): readonly string[] {
  const skills = graph.discoveredSkills ??
    [...graph.standaloneSkills, ...graph.plugins.flatMap((plugin) => plugin.skills)];
  return skills
    .filter(({ resources }) =>
      resources.some(({ sourcePath }) =>
        isPathInside(logicalDiagnosticPath(graph.rootPath, sourcePath), file, { allowEqual: true, path: path.posix })
      )
    )
    .flatMap(({ sourcePath }) => unitAt(facts, logicalDiagnosticPath(graph.rootPath, sourcePath))?.id ?? []);
}

/** The manifest and config, and what a source file names outside the source root, native `AGENTS.md` included. */
function configInputs(graph: BuildGraph): readonly string[] {
  return [graph.rootConfigPath, graph.rootManifestPath, ...graph.externalInputPaths]
    .map((input) => logicalDiagnosticPath(graph.rootPath, input));
}

function isConfigInput(graph: BuildGraph, file: string): boolean {
  return configInputs(graph).some((input) => isPathInside(input, file, { allowEqual: true, path: path.posix }));
}

/** The top entry of the source root that holds `file`, or `undefined` outside it. */
function sourceEntry(graph: BuildGraph, file: string): string | undefined {
  const sourceRoot = logicalDiagnosticPath(graph.rootPath, graph.sourceRootPath);
  return isPathInside(sourceRoot, file, { path: path.posix })
    ? path.posix.relative(sourceRoot, file).split("/")[0]
    : undefined;
}

function withAggregates({ units }: LintFactSet, selected: readonly LintUnitSource[]): readonly string[] {
  if (selected.length === 0) return [];
  const plugins = new Set(selected.flatMap(({ plugin }) => plugin ?? []));
  const ids = new Set(selected.map(({ id }) => id));
  return units
    .filter(({ id, kind }) => ids.has(id) || plugins.has(id) || kind === "workspace")
    .map(({ id }) => id);
}

/** The unit authored at `file`, else the innermost skill or agent in or around it, else the plugin. */
export function unitAt({ units }: LintFactSet, file: string): LintUnitSource | undefined {
  const around = (kind: "agent" | "plugin" | "skill") =>
    units
      .filter((unit) => unit.kind === kind && isPathInside(unitDirectory(unit), file, { allowEqual: true, path: path.posix }))
      .toSorted((left, right) => right.path.length - left.path.length)[0];
  return units.find((unit) => unit.path === file) ?? around("skill") ?? around("agent") ?? around("plugin");
}

/** `subagents/reviewer.md` keeps its own hooks in `subagents/reviewer/`. */
function unitDirectory({ kind, path: file }: LintUnitSource): string {
  return kind === "agent" ? file.slice(0, -path.posix.extname(file).length) : path.posix.dirname(file);
}
