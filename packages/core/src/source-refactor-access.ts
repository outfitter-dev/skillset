/* eslint-disable func-style, no-use-before-define -- What a person may do is compared first, then refused or listed. */

import { compareStrings } from "./path";
import { byTarget, targetsOf, type RouteViews, type SkillView } from "./source-refactor-observe";
import type { SourceRefactorKind, SourceRefactorPermission, SourceRefactorRefusal } from "./source-refactor-types";
import { readClaudeNativeToolRules } from "./skill-policy";
import type { SourceSkill } from "./types";

const lacking = (wanted: readonly string[], held: readonly string[]): readonly string[] => {
  const have = new Set(held);
  return have.has("*") ? [] : wanted.filter((item) => !have.has(item)).toSorted(compareStrings);
};

/**
 * What the content could do in its old home against its new one, for every
 * target that renders either. A side the target does not render has no limit
 * and no tools, which is reported as `null` and as `reach`, never as "none".
 */
export function permissionChanges({ entry, hostAfter, hostBefore, operation }: RouteViews): readonly SourceRefactorPermission[] {
  const [before, after] = operation === "fold" ? [entry, hostAfter] : [hostBefore, entry];
  return targetsOf(before, after).map((target) => {
    const had = byTarget(before, target);
    const home = byTarget(after, target);
    const kept = had !== undefined && home !== undefined;
    return {
      explicitOnly: { after: home?.explicitOnly ?? null, before: had?.explicitOnly ?? null },
      // Where the content was not rendered it ran with nothing, so every grant of its new home is new to it.
      gainedGrants: home === undefined ? [] : lacking(home.grants, had?.grants ?? []),
      // A denial is compared as written. One spelled another way may cover it, which the planner cannot know.
      lostDenials: kept ? had.denials.filter((denial) => !home.denials.includes(denial)).toSorted(compareStrings) : [],
      missingGrants: kept ? lacking(had.grants, home.grants) : [],
      reach: kept ? "kept" : home === undefined ? "lost" : "gained",
      target,
    };
  });
}

export interface AccessNames {
  readonly host: string;
  readonly operation: SourceRefactorKind;
  readonly skill: string;
}

/**
 * A fold may not let a model reach text a person held back. It does on a
 * target where the folded skill waits for a person and the destination does
 * not, and on a target that renders only the destination, once the folded
 * skill waits for a person anywhere. An extract out of a skill that waits for
 * a person always does, because the plan writes no limit.
 */
export function explicitOnlyRefusals(
  { host, operation, skill }: AccessNames,
  entry: readonly SkillView[],
  hostBefore: readonly SkillView[]
): readonly SourceRefactorRefusal[] {
  if (operation === "extract") {
    const held = hostBefore.filter(({ explicitOnly }) => explicitOnly).map(({ target }) => target);
    return held.length === 0 ? [] : [{
      code: "explicit-only",
      message: `only a person can invoke ${host} on ${held.join(", ")}, and an extracted skill is offered to a model; the extract would let a model reach text a person held back`,
    }];
  }
  const held = entry.filter(({ explicitOnly }) => explicitOnly).map(({ target }) => target);
  if (held.length === 0) return [];
  const offered = (target: string): boolean => hostBefore.some((view) => view.target === target && !view.explicitOnly);
  const widened = held.filter(offered);
  const exposed = hostBefore.map(({ target }) => target).filter((target) => byTarget(entry, target) === undefined && offered(target));
  if (widened.length === 0 && exposed.length === 0) return [];
  const where = [
    ...(widened.length === 0 ? [] : [`${host} is offered to a model on ${widened.join(", ")}`]),
    ...(exposed.length === 0 ? [] : [`${host} is offered to a model on ${exposed.join(", ")}, where ${skill} is not rendered today`]),
  ];
  return [{
    code: "explicit-only",
    message: `only a person can invoke ${skill} on ${held.join(", ")}, and ${where.join(", and ")}; the fold would let a model reach text a person held back, so give ${host} the same limit there or leave the skill as it is`,
  }];
}

/** A denial the content ran under that its new home does not carry. */
export function deniedToolRefusals({ host, operation, skill }: AccessNames, permissions: readonly SourceRefactorPermission[]): readonly SourceRefactorRefusal[] {
  return permissions.filter(({ lostDenials }) => lostDenials.length > 0).map(({ lostDenials, target }) => ({
    code: "denied-tools" as const,
    message: operation === "fold"
      ? `on ${target}, ${skill} denies ${lostDenials.join(", ")} and ${host} does not; the fold would let the moved steps use tools a person denied, so add the same denial to ${host} first`
      : `on ${target}, ${host} denies ${lostDenials.join(", ")}, and the plan writes an extracted skill with no denial; create the skill by hand with the denial, or remove it from ${host} first`,
  }));
}

/**
 * A denial the old home declares for a target that does not render it. The
 * comparison of rendered output never sees it, so it is read from source:
 * `tools.claude.deny` and the portable keys that lower to a Claude denial,
 * such as `shell: false`. Claude is the only target that removes a tool.
 * The plan is refused when the new home renders there without the denial.
 */
export function sourceDenialRefusals(
  { host, operation, skill }: AccessNames,
  old: SourceSkill,
  views: Pick<RouteViews, "entry" | "hostBefore">
): readonly SourceRefactorRefusal[] {
  const [before, after] = operation === "fold" ? [views.entry, views.hostBefore] : [views.hostBefore, views.entry];
  const home = byTarget(after, "claude");
  if (byTarget(before, "claude") !== undefined || home === undefined) return [];
  const declared = readClaudeNativeToolRules(old.frontmatter, old.targets.claude.options, old.sourcePath).deny;
  const lost = [...new Set(declared)].filter((denial) => !home.denials.includes(denial)).toSorted(compareStrings);
  if (lost.length === 0) return [];
  const [from, to] = operation === "fold" ? [skill, host] : [host, skill];
  return [{
    code: "denied-tools",
    message: `${from} is not rendered on claude, and its source denies ${lost.join(", ")} there; ${to} is rendered on claude without that denial, so the ${operation} would let the moved steps use tools a person denied. ${operation === "fold" ? `Add the same denial to ${to}` : "Create the skill by hand with the denial"}, or remove it from ${from} first`,
  }];
}

/** What a change in reach or in tools leaves a person to check. */
export function permissionTasks({ host, operation, skill }: AccessNames, permissions: readonly SourceRefactorPermission[]): readonly string[] {
  const [old, home, change] = operation === "fold" ? [skill, host, "fold"] : [host, skill, "extract"];
  return permissions.flatMap(({ gainedGrants, missingGrants, reach, target }): string[] => [
    ...(reach !== "lost" ? [] : [
      `on ${target}, ${home} is not rendered, so the moved text is unreachable there after the ${change}; enable ${home} on ${target} first, or accept that ${target} loses the text`,
    ]),
    ...(reach !== "gained" ? [] : [
      `on ${target}, ${old} is not rendered today and ${home} is, so the ${change} makes the moved text reachable there for the first time; check that it should be`,
    ]),
    ...(missingGrants.length === 0 || operation !== "fold" ? [] : [
      `on ${target}, ${home} lacks tool grants the folded skill had (${missingGrants.join(", ")}); the plan adds none, so steps that need them will ask or fail`,
    ]),
    ...(gainedGrants.length === 0 ? [] : [
      `on ${target}, ${home} pre-approves tools the moved text did not have (${gainedGrants.join(", ")}); its steps run with them after the ${change}, so check each step that could use one`,
    ]),
  ]);
}
