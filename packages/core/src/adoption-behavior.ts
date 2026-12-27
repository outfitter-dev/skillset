import type { ImportNormalization, MigrationFlag, SkillsetAdoptionBehaviorCounts } from "@skillset/schema";

import type { SkillsetRenderResult, SkillsetRenderResultStatus } from "./render-result";

/**
 * Sorts what adoption did to the source into the behaviors a reviewer has to
 * tell apart: normalized, preserved, lost, unsupported, and still to review.
 *
 * Each count comes from a record adoption already keeps. This view adds no
 * judgment of its own; it only puts the records side by side so that one
 * section says what changed, what stayed verbatim, and what will not survive.
 * The local adoption report lists the breakdown by record kind; the immutable
 * receipt keeps only the totals.
 */
export type AdoptionBehavior = keyof SkillsetAdoptionBehaviorCounts;

/** One kind of record counted under a behavior, such as review findings. */
export interface AdoptionBehaviorPart {
  readonly count: number;
  readonly label: string;
}

export interface AdoptionBehaviorLine {
  readonly behavior: AdoptionBehavior;
  readonly parts: readonly AdoptionBehaviorPart[];
  readonly total: number;
}

export interface AdoptionBehaviorInput {
  readonly migrationFlags: readonly MigrationFlag[];
  readonly normalizations: readonly ImportNormalization[];
  readonly preservedTokens: number;
  readonly renderResults: readonly SkillsetRenderResult[];
}

export const ADOPTION_BEHAVIORS: readonly AdoptionBehavior[] = ["normalized", "preserved", "lost", "unsupported", "review"];

const BEHAVIOR_HEADINGS: Readonly<Record<AdoptionBehavior, string>> = {
  lost: "lost",
  normalized: "normalized",
  preserved: "preserved",
  review: "needs a decision",
  unsupported: "unsupported",
};

const FLAG_BEHAVIOR: Readonly<Record<MigrationFlag["disposition"], AdoptionBehavior>> = {
  ambiguous: "review",
  "lossy-unsupported": "lost",
  "omitted-dependency-scope": "lost",
  "proven-normalization": "normalized",
  "provider-native": "preserved",
};

const RENDER_BEHAVIOR: Readonly<Partial<Record<SkillsetRenderResultStatus, AdoptionBehavior>>> = {
  degraded: "lost",
  lossy: "lost",
  target_native: "preserved",
  transformed: "normalized",
  unsupported: "unsupported",
};

/** Counts the adoption records under each behavior, in a fixed order. */
export function summarizeAdoptionBehavior(input: AdoptionBehaviorInput): readonly AdoptionBehaviorLine[] {
  const parts = new Map<AdoptionBehavior, Map<string, number>>(ADOPTION_BEHAVIORS.map((behavior) => [behavior, new Map()]));
  const add = (behavior: AdoptionBehavior, label: string, count = 1) => {
    if (count <= 0) return;
    const labels = parts.get(behavior);
    labels?.set(label, (labels.get(label) ?? 0) + count);
  };
  add("normalized", "import normalization", input.normalizations.length);
  for (const flag of input.migrationFlags) add(FLAG_BEHAVIOR[flag.disposition], `${flag.disposition} finding`);
  for (const result of input.renderResults) {
    const behavior = RENDER_BEHAVIOR[result.status];
    if (behavior !== undefined) add(behavior, `${result.status} render result`);
  }
  add("preserved", "verbatim recognized token", input.preservedTokens);
  return ADOPTION_BEHAVIORS.map((behavior) => {
    const entries = [...(parts.get(behavior) ?? new Map<string, number>())]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([label, count]) => ({ count, label }));
    return { behavior, parts: entries, total: entries.reduce((sum, part) => sum + part.count, 0) };
  });
}

/** The totals a receipt retains. */
export function adoptionBehaviorCounts(lines: readonly AdoptionBehaviorLine[]): SkillsetAdoptionBehaviorCounts {
  const total = (behavior: AdoptionBehavior) => lines.find((line) => line.behavior === behavior)?.total ?? 0;
  return { lost: total("lost"), normalized: total("normalized"), preserved: total("preserved"), review: total("review"), unsupported: total("unsupported") };
}

/** Lines for a report built from retained totals alone. */
export function adoptionBehaviorLinesFromCounts(counts: SkillsetAdoptionBehaviorCounts): readonly AdoptionBehaviorLine[] {
  return ADOPTION_BEHAVIORS.map((behavior) => ({ behavior, parts: [], total: counts[behavior] }));
}

/** Markdown lines for the behavior section, ending with a blank line. */
export function renderAdoptionBehavior(lines: readonly AdoptionBehaviorLine[], evidence: string): readonly string[] {
  const out = ["## Behavior", "", `What adoption did with the source, by behavior. ${evidence}`, ""];
  for (const line of lines) {
    const detail = line.parts.map((part) => `${part.count} ${part.label}${part.count === 1 ? "" : "s"}`).join(", ");
    out.push(`- ${BEHAVIOR_HEADINGS[line.behavior]}: ${line.total}${detail === "" ? "" : ` (${detail})`}`);
  }
  out.push("");
  return out;
}
