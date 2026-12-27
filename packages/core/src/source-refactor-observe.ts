/* eslint-disable func-style, no-use-before-define -- Small readers over one observation stay together. */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { accessOf } from "./lint-access";
import { isExplicitOnly, type WorkspaceObservation } from "./lint-facts";
import { compareStrings, resolveInside } from "./path";
import { skillSelector } from "./source-refactor-endpoints";
import type {
  SourceRefactorContext,
  SourceRefactorDirectEntryLoss,
  SourceRefactorIsolationState,
  SourceRefactorPermission,
} from "./source-refactor-types";
import { allSkills, pluginForSkill } from "./source-rename-paths";
import type { BuildGraph, RenderedFile, TargetName } from "./types";

/** How one target sees one live skill, read from the facts and the render they came from. */
export interface SkillView {
  /** Characters of the rendered body, as `skill/bodyCharacters` counts them. */
  readonly bodyCharacters: number;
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
      views.set(target, {
        bodyCharacters: number("skill/bodyCharacters", item.artifact.path),
        explicitOnly: isExplicitOnly(item, described.value.files, target),
        grants: access.state === "observed" ? (access.value.get(unitId)?.get(target)?.grants ?? []) : [],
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
  readonly playbookCharacters: number;
}

const byTarget = (views: readonly SkillView[], target: TargetName): SkillView | undefined =>
  views.find((view) => view.target === target);

const targetsOf = (...sets: readonly (readonly SkillView[])[]): readonly TargetName[] =>
  [...new Set(sets.flatMap((views) => views.map(({ target }) => target)))].toSorted(compareStrings);

/** Menu text against loaded text, for each target that renders either skill. */
export function contextTradeoffs({ entry, hostAfter, hostBefore, operation, playbookCharacters }: RouteViews): readonly SourceRefactorContext[] {
  return targetsOf(entry, hostBefore, hostAfter).map((target) => {
    const own = byTarget(entry, target);
    const before = byTarget(hostBefore, target);
    const after = byTarget(hostAfter, target);
    const viaPlaybook = (host: SkillView | undefined) => (host?.bodyCharacters ?? 0) + playbookCharacters;
    return operation === "fold"
      ? {
          menuCharacters: { after: after?.menuCharacters ?? 0, before: (own?.menuCharacters ?? 0) + (before?.menuCharacters ?? 0) },
          routeCharacters: { after: viaPlaybook(after), before: own?.bodyCharacters ?? 0 },
          target,
        }
      : {
          menuCharacters: { after: (own?.menuCharacters ?? 0) + (after?.menuCharacters ?? 0), before: before?.menuCharacters ?? 0 },
          routeCharacters: { after: own?.bodyCharacters ?? 0, before: viaPlaybook(before) },
          target,
        };
  });
}

/** Whether a person must invoke the content's home, and which grants the new home lacks. */
export function permissionChanges({ entry, hostAfter, hostBefore, operation }: RouteViews): readonly SourceRefactorPermission[] {
  const [before, after] = operation === "fold" ? [entry, hostAfter] : [hostBefore, entry];
  return targetsOf(before).map((target) => {
    const home = byTarget(after, target);
    const had = byTarget(before, target);
    const granted = new Set(home?.grants ?? []);
    return {
      explicitOnly: { after: home?.explicitOnly ?? false, before: had?.explicitOnly ?? false },
      missingGrants: granted.has("*") ? [] : (had?.grants ?? []).filter((grant) => !granted.has(grant)).toSorted(compareStrings),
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
  rendered: readonly Pick<RenderedFile, "content" | "mode" | "path">[]
): SourceRefactorIsolationState {
  const hash = createHash("sha256");
  for (const file of rendered.toSorted((left, right) => compareStrings(left.path, right.path))) {
    hash.update(`${file.path}\0${file.mode}\0${createHash("sha256").update(file.content).digest("hex")}\n`);
  }
  return { digest: `sha256:${hash.digest("hex")}`, files: rendered.length, skills: liveSkillSelectors(graph), state };
}

/** The same paths read back from disk. A missing file reads as empty, so the digest differs. */
export async function writtenFiles(
  rootPath: string,
  rendered: readonly Pick<RenderedFile, "mode" | "path">[]
): Promise<readonly Pick<RenderedFile, "content" | "mode" | "path">[]> {
  return Promise.all(rendered.map(async ({ mode, path }) => ({
    content: await readFile(resolveInside(rootPath, path)).catch(() => new Uint8Array()),
    mode,
    path,
  })));
}
