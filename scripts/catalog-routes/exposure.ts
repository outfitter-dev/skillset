import { own, type Mapping, type Menu } from "./contract";
import type { Destination } from "./mapping";

/** A baseline skill whose exposure to a model changed, and the skills of the menu it became. */
export interface ExposureChange {
  readonly skill: string;
  readonly to: readonly string[];
}

export interface ExposureChanges {
  /** Skills the baseline offers to a model that only a person can invoke in this menu. */
  readonly newlyHidden: readonly ExposureChange[];
  /** Skills only a person could invoke in the baseline that this menu offers to a model. */
  readonly newlyOffered: readonly ExposureChange[];
}

/** The skill was explicit-only in the baseline and this menu offers it, or the skill it became, to a model. */
export function isNewlyOffered({ expect, explicitOnly, wasExplicitOnly }: Destination): boolean {
  return wasExplicitOnly && !explicitOnly && expect.kind === "skill";
}

/** The baseline offers the skill to a model, and in this menu only a person can invoke it, or the skill it became. */
export function isNewlyHidden({ explicitOnly, wasExplicitOnly }: Destination): boolean {
  return !wasExplicitOnly && explicitOnly;
}

/** Compare who may invoke each baseline skill with who may invoke what it became, whether or not a request expects it. */
export function exposureChanges(mapping: Mapping, baseline: Menu, menu: Menu): ExposureChanges {
  const became = (id: string): readonly string[] => {
    const entry = own(mapping.skills, id);
    // A skill the mapping leaves out may still be there under its own id.
    if (entry === undefined || entry.kind === "kept") return [id];
    if (entry.kind === "removed") return [];
    if (entry.kind === "split") return entry.to.flatMap((part) => (part.kind === "skill" ? [part.skill] : []));
    return [entry.to];
  };
  const changed = (was: boolean) => baseline.skills.filter(({ explicitOnly }) => explicitOnly === was).flatMap(({ id }): ExposureChange[] => {
    const to = [...new Set(became(id))].filter((next) => menu.skills.some((skill) => skill.id === next && skill.explicitOnly !== was));
    return to.length === 0 ? [] : [{ skill: id, to }];
  });
  return { newlyHidden: changed(false), newlyOffered: changed(true) };
}
