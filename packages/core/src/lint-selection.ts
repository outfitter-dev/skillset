import path from "node:path";

import { transitiveReaders } from "@skillset/lint";
import type {
  LintFactSet,
  LintMissingEvidence,
  LintObservation,
  LintSelection,
  LintUnitSource,
} from "@skillset/schema";

import { compareStrings, isPathInside } from "./path";
import { targetNames } from "./targets";
import type { BuildGraph } from "./types";

/** One file that differs from the baseline. A rename is a deletion and an addition. */
export interface LintChangedPath {
  readonly deleted: boolean;
  /** Relative to the workspace root, with forward slashes. */
  readonly path: string;
}

export interface LintChanges {
  readonly paths: LintObservation<readonly LintChangedPath[]>;
  readonly since: string;
}

/** Entries of a source root that the compiler reads. State beside them, such as `changes/`, is not source. */
const SOURCE_ENTRIES: ReadonlySet<string> = new Set([
  "RULES.md",
  "plugins",
  "rules",
  "shared",
  "skills",
  "subagents",
  ...targetNames().map((target) => `_${target}`),
]);

/** Entries whose content can bear on any unit. */
const WORKSPACE_ENTRIES: ReadonlySet<string> = new Set(["hooks", "tests", "tests.yaml"]);

/**
 * The units a set of changes can affect: those that own a changed file, every
 * reader of one, and the plugin and workspace around them, whose rules add up
 * their members. When that cannot be told, everything is selected.
 */
export function selectChanged(
  graph: BuildGraph,
  facts: LintFactSet,
  { paths, since }: LintChanges
): Omit<LintSelection, "notSelected"> {
  const missingEvidence: LintMissingEvidence[] = [];
  const changed = paths.state === "observed"
    ? paths.value.toSorted((left, right) => compareStrings(left.path, right.path))
    : [];
  if (paths.state !== "observed") missingEvidence.push({ code: "baseline-unavailable", message: paths.reason });
  if (facts.references.unavailable !== undefined) {
    missingEvidence.push({
      code: "references-unavailable",
      message: "the render failed, so the readers of shared files are unknown",
    });
  }

  const selected = new Set<string>();
  let everything: string | undefined;
  for (const change of changed) {
    const affected = affectedBy(graph, facts, change);
    if (affected.kind === "everything") {
      everything ??= affected.reason;
    } else if (affected.kind === "units") {
      for (const id of affected.ids) selected.add(id);
    } else if (facts.references.unavailable === undefined) {
      missingEvidence.push({
        code: "unmapped-path",
        message: "no unit owns this source file or reads it, so what it affects is unknown",
        path: change.path,
      });
    }
  }
  if (missingEvidence.length > 0) everything ??= "some evidence is missing";
  const units = facts.units.filter(({ id }) => everything !== undefined || selected.has(id));
  return {
    changedPaths: changed.map((change) => change.path),
    ...(everything === undefined ? {} : { everything }),
    missingEvidence,
    since,
    units: withAggregates(facts, units),
  };
}

type Affected =
  | { readonly ids: readonly string[]; readonly kind: "units" }
  | { readonly kind: "everything"; readonly reason: string }
  | { readonly kind: "unmapped" };

function affectedBy(
  graph: BuildGraph,
  facts: LintFactSet,
  { deleted, path: file }: LintChangedPath
): Affected {
  const inWorkspace = (source: string) => path.relative(graph.rootPath, source).replaceAll("\\", "/");
  const inputs = [graph.rootConfigPath, graph.rootManifestPath, ...graph.externalInputPaths].map(inWorkspace);
  if (inputs.includes(file)) return { kind: "everything", reason: `${file} changed` };

  const readers = transitiveReaders(facts.references, file);
  const owner = unitAt(facts, file);
  const ids = [
    ...(readers.state === "observed" ? readers.value : []),
    ...(owner === undefined ? [] : [owner.id]),
    // A plugin's manifest sets defaults for its skills.
    ...(owner?.kind === "plugin" && owner.path === file
      ? facts.units.filter(({ plugin }) => plugin === owner.id).map(({ id }) => id)
      : []),
  ];
  const sourceRoot = inWorkspace(graph.sourceRootPath);
  const [entry = ""] = isPathInside(sourceRoot, file, { path: path.posix })
    ? path.posix.relative(sourceRoot, file).split("/")
    : [];
  if (WORKSPACE_ENTRIES.has(entry)) return { kind: "everything", reason: `${file} changed` };
  // The workspace no longer shows who read a file that is gone, unless its skill is still there.
  if (deleted && SOURCE_ENTRIES.has(entry) && owner?.kind !== "skill") {
    return { kind: "everything", reason: `${file} was deleted` };
  }
  return ids.length === 0 && SOURCE_ENTRIES.has(entry) ? { kind: "unmapped" } : { ids, kind: "units" };
}

function withAggregates({ units }: LintFactSet, selected: readonly LintUnitSource[]): readonly string[] {
  if (selected.length === 0) return [];
  const plugins = new Set(selected.flatMap(({ plugin }) => plugin ?? []));
  const ids = new Set(selected.map(({ id }) => id));
  return units
    .filter(({ id, kind }) => ids.has(id) || plugins.has(id) || kind === "workspace")
    .map(({ id }) => id);
}

/** The unit authored at `file`, else the innermost skill around it, else the plugin. */
export function unitAt({ units }: LintFactSet, file: string): LintUnitSource | undefined {
  const around = (kind: "plugin" | "skill") =>
    units
      .filter((unit) => unit.kind === kind && isPathInside(path.posix.dirname(unit.path), file, { path: path.posix }))
      .toSorted((left, right) => right.path.length - left.path.length)[0];
  return units.find((unit) => unit.path === file) ?? around("skill") ?? around("plugin");
}
