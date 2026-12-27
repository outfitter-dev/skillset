/* eslint-disable func-style, no-use-before-define -- Small readers over one observation stay together. */

import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";

import { accessOf } from "./lint-access";
import { isExplicitOnly, type WorkspaceObservation } from "./lint-facts";
import { compareStrings, resolveInside } from "./path";
import { skillSelector } from "./source-refactor-endpoints";
import type {
  SourceRefactorContext,
  SourceRefactorDirectEntryLoss,
  SourceRefactorIsolationState,
} from "./source-refactor-types";
import { allSkills, pluginForSkill } from "./source-rename-paths";
import type { BuildGraph, RenderedFile, TargetName } from "./types";

/** How one target sees one live skill, read from the facts and the render they came from. */
export interface SkillView {
  /** Characters of the rendered body, as `skill/bodyCharacters` counts them. */
  readonly bodyCharacters: number;
  /** Tools the target removes while the skill runs. */
  readonly denials: readonly string[];
  readonly explicitOnly: boolean;
  readonly grants: readonly string[];
  /** Characters the target loads up front, as `skill/discoveryCharacters` counts them. Zero when only a person can invoke it. */
  readonly menuCharacters: number;
  readonly target: TargetName;
}

export function skillViews(graph: BuildGraph, observation: WorkspaceObservation, unitId: string): readonly SkillView[] {
  const { described, facts } = observation;
  if (described.state !== "observed") return [];
  const access = accessOf(graph, observation);
  const views = new Map<TargetName, SkillView>();
  const number = (id: "skill/bodyCharacters" | "skill/discoveryCharacters", path: string, target?: TargetName): number => {
    const fact = facts.facts.find((candidate) =>
      candidate.id === id &&
      candidate.phase === "rendered" &&
      candidate.owners.includes(unitId) &&
      candidate.artifact?.path === path &&
      (target === undefined || candidate.target === target)
    );
    return fact?.observation.state === "observed" && typeof fact.observation.value === "number" ? fact.observation.value : 0;
  };
  const items = described.value.skills
    .filter((item) => !item.projectUse && item.units.some(({ unit }) => unit.id === unitId))
    .toSorted((left, right) => compareStrings(left.artifact.path, right.artifact.path));
  for (const item of items) {
    for (const consumer of item.artifact.consumers) {
      if (consumer.phase !== "delta" || views.has(consumer.target)) continue;
      const { target } = consumer;
      const allowed = access.state === "observed" ? access.value.get(unitId)?.get(target) : undefined;
      views.set(target, {
        bodyCharacters: number("skill/bodyCharacters", item.artifact.path),
        denials: allowed?.denials ?? [],
        explicitOnly: isExplicitOnly(item, described.value.files, target),
        grants: allowed?.grants ?? [],
        menuCharacters: number("skill/discoveryCharacters", item.artifact.path, target),
        target,
      });
    }
  }
  return [...views.values()].toSorted((left, right) => compareStrings(left.target, right.target));
}

/** How many activation probes expect the unit. Zero when none is declared or the count is unknown. */
export function activationProbeCount(observation: WorkspaceObservation, unitId: string): number {
  const fact = observation.facts.facts.find(({ id, owners }) => id === "eval/activationProbeCount" && owners.includes(unitId));
  return fact?.observation.state === "observed" && typeof fact.observation.value === "number" ? fact.observation.value : 0;
}

export interface RouteViews {
  /** The skill the content is an entry of: the folded skill before a fold, the extracted skill after an extract. */
  readonly entry: readonly SkillView[];
  readonly hostAfter: readonly SkillView[];
  readonly hostBefore: readonly SkillView[];
  readonly operation: "extract" | "fold";
  /** Characters a reader of the playbook loads on one target, as it is rendered there. */
  readonly playbookCharacters: (target: TargetName) => number;
}

export const byTarget = (views: readonly SkillView[], target: TargetName): SkillView | undefined =>
  views.find((view) => view.target === target);

export const targetsOf = (...sets: readonly (readonly SkillView[])[]): readonly TargetName[] =>
  [...new Set(sets.flatMap((views) => views.map(({ target }) => target)))].toSorted(compareStrings);

/**
 * Menu text against loaded text, for each target that renders either skill.
 * A route is `null` where the target renders no skill that holds the content.
 */
export function contextTradeoffs({ entry, hostAfter, hostBefore, operation, playbookCharacters }: RouteViews): readonly SourceRefactorContext[] {
  return targetsOf(entry, hostBefore, hostAfter).map((target) => {
    const own = byTarget(entry, target);
    const before = byTarget(hostBefore, target);
    const after = byTarget(hostAfter, target);
    const viaPlaybook = (host: SkillView | undefined) => (host === undefined ? null : host.bodyCharacters + playbookCharacters(target));
    const direct = own === undefined ? null : own.bodyCharacters;
    return operation === "fold"
      ? {
          menuCharacters: { after: after?.menuCharacters ?? 0, before: (own?.menuCharacters ?? 0) + (before?.menuCharacters ?? 0) },
          routeCharacters: { after: viaPlaybook(after), before: direct },
          target,
        }
      : {
          menuCharacters: { after: (own?.menuCharacters ?? 0) + (after?.menuCharacters ?? 0), before: before?.menuCharacters ?? 0 },
          routeCharacters: { after: direct, before: viaPlaybook(before) },
          target,
        };
  });
}

/** A fold removes the folded skill's own entries. An extract removes none. */
export function directEntryLosses(views: RouteViews, skill: string): readonly SourceRefactorDirectEntryLoss[] {
  if (views.operation !== "fold") return [];
  return views.entry.flatMap(({ explicitOnly, target }): SourceRefactorDirectEntryLoss[] => [
    { loss: "direct-invocation", skill, target },
    ...(explicitOnly ? [] : [{ loss: "auto-selection" as const, skill, target }]),
  ]);
}

export function liveSkillSelectors(graph: BuildGraph): readonly string[] {
  return allSkills(graph).map((skill) => skillSelector(pluginForSkill(graph, skill), skill.id)).toSorted(compareStrings);
}

/** One state of the compile, from the files a render derived. */
export function isolationState(
  state: SourceRefactorIsolationState["state"],
  graph: BuildGraph,
  rendered: readonly { readonly content: Uint8Array; readonly mode: number; readonly path: string }[]
): SourceRefactorIsolationState {
  const hash = createHash("sha256");
  for (const file of rendered.toSorted((left, right) => compareStrings(left.path, right.path))) {
    hash.update(`${file.path}\0${file.mode}\0${createHash("sha256").update(file.content).digest("hex")}\n`);
  }
  return { digest: `sha256:${hash.digest("hex")}`, files: rendered.length, skills: liveSkillSelectors(graph), state };
}

/** The same paths read back from disk: bytes and permission bits. A missing file reads as empty with no bits, so the digest differs. */
export async function writtenFiles(
  rootPath: string,
  rendered: readonly Pick<RenderedFile, "path">[]
): Promise<readonly { readonly content: Uint8Array; readonly mode: number; readonly path: string }[]> {
  return Promise.all(rendered.map(async ({ path }) => {
    const file = resolveInside(rootPath, path);
    return {
      content: await readFile(file).catch(() => new Uint8Array()),
      mode: await lstat(file).then(({ mode }) => mode & 0o777, () => 0),
      path,
    };
  }));
}
