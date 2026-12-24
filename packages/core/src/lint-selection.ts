import path from "node:path";

import { transitiveReaders } from "@skillset/lint";
import type {
  LintFactSet,
  LintMissingEvidence,
  LintObservation,
  LintSelection,
  LintUnitSource,
} from "@skillset/schema";

import { REPO_OPERATIONAL_CACHE_ROOT } from "./operational-cache";
import { OUTPUT_BACKUP_ROOT } from "./output-safety";
import { compareStrings, isPathInside, logicalDiagnosticPath } from "./path";
import type { BuildGraph } from "./types";
import { workspaceChangesDir } from "./workspace-state";

/** One file that differs from the baseline. A rename is a deletion and an addition. */
export interface LintChangedPath {
  /** `ignored` is a file Git does not track by rule, so whether it changed is unknown. */
  readonly kind: "added" | "deleted" | "ignored" | "modified";
  /** Relative to the workspace root, with forward slashes. */
  readonly path: string;
}

export interface LintChanges {
  readonly paths: LintObservation<readonly LintChangedPath[]>;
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

/** Where the workspace's source is, for a caller that asks Git which of it is ignored. */
export function sourceLocations(graph: BuildGraph): readonly string[] {
  return [
    logicalDiagnosticPath(graph.rootPath, graph.sourceRootPath),
    ...configInputs(graph),
  ];
}

/** Whether `file` is source or configuration, whatever unit it belongs to. */
function isSourceFile(graph: BuildGraph, file: string): boolean {
  const entry = sourceEntry(graph, file);
  return isConfigInput(graph, file) || (entry !== undefined && !STATE_ENTRIES.has(entry));
}

/**
 * The units a set of changes can affect: those that own a changed file, every
 * reader of one, and the plugin and workspace around them, whose rules add up
 * their members. When that cannot be told, everything is selected.
 */
export function selectChanged(
  graph: BuildGraph,
  facts: LintFactSet,
  generated: ReadonlySet<string>,
  { paths, since }: LintChanges
): Omit<LintSelection, "notSelected"> {
  const missingEvidence: LintMissingEvidence[] = [];
  const changed = paths.state === "observed"
    ? paths.value
      // Skillset's own cache is usually ignored, and it is never a change.
      .filter(({ kind, path: file }) => kind !== "ignored" || isSourceFile(graph, file))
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
  let everything = missingEvidence.length === 0 ? undefined : "some evidence is missing";
  for (const change of sources) {
    const reason = everythingReason(graph, facts, change);
    everything ??= reason;
    if (reason !== undefined) continue;
    const ids = affectedBy(graph, facts, change.path);
    for (const id of ids) selected.add(id);
    if (ids.length === 0 && facts.references.unavailable === undefined) unowned.push(change.path);
  }

  // Rules read which directories and instruction files the repository has.
  const moved = changed.filter((change) =>
    sourceEntry(graph, change.path) === undefined && !generated.has(change.path) &&
    (change.kind === "added" || change.kind === "deleted")
  ).length;
  const rules = facts.units.filter(({ kind }) => kind === "rule").map(({ id }) => id);
  const everyRule = moved > 0 && rules.length > 0 && everything === undefined;
  if (everyRule) for (const id of rules) selected.add(id);

  const units = facts.units.filter(({ id }) => everything !== undefined || selected.has(id));
  return {
    changedPaths: sources.map((change) => change.path),
    ...(everyRule
      ? { everyRule: `${moved} ${moved === 1 ? "file was" : "files were"} added or deleted outside the source root` }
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

/** The unit authored at `file`, else the innermost skill or agent around it, else the plugin. */
export function unitAt({ units }: LintFactSet, file: string): LintUnitSource | undefined {
  const around = (kind: "agent" | "plugin" | "skill") =>
    units
      .filter((unit) => unit.kind === kind && isPathInside(unitDirectory(unit), file, { path: path.posix }))
      .toSorted((left, right) => right.path.length - left.path.length)[0];
  return units.find((unit) => unit.path === file) ?? around("skill") ?? around("agent") ?? around("plugin");
}

/** `subagents/reviewer.md` keeps its own hooks in `subagents/reviewer/`. */
function unitDirectory({ kind, path: file }: LintUnitSource): string {
  return kind === "agent" ? file.slice(0, -path.posix.extname(file).length) : path.posix.dirname(file);
}
