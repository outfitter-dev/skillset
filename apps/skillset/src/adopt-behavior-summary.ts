import type { SkillsetRenderResult, SkillsetRenderResultStatus } from "@skillset/core";
import type { ImportNormalization, MigrationFlag } from "@skillset/schema";

/**
 * Sorts what adoption did to the source into the behaviors a reviewer has to
 * tell apart: normalized, preserved, lost, unsupported, and still to review.
 *
 * Each count comes from a record the adoption report already carries. This
 * view adds no judgment of its own; it only puts the records side by side so
 * that one section says what changed, what stayed verbatim, and what will not
 * survive. The detailed sections of the report keep the evidence.
 */
export type AdoptBehavior = "normalized" | "preserved" | "lost" | "unsupported" | "review";

/** One source of records counted under a behavior, such as review findings. */
export interface AdoptBehaviorPart {
  readonly count: number;
  readonly label: string;
}

export interface AdoptBehaviorLine {
  readonly behavior: AdoptBehavior;
  readonly parts: readonly AdoptBehaviorPart[];
  readonly total: number;
}

export interface AdoptBehaviorInput {
  readonly migrationFlags: readonly MigrationFlag[];
  readonly normalizations: readonly ImportNormalization[];
  readonly preservedTokens: number;
  readonly renderResults: readonly SkillsetRenderResult[];
}

const BEHAVIORS: readonly AdoptBehavior[] = ["normalized", "preserved", "lost", "unsupported", "review"];

const BEHAVIOR_HEADINGS: Readonly<Record<AdoptBehavior, string>> = {
  lost: "lost",
  normalized: "normalized",
  preserved: "preserved",
  review: "needs a decision",
  unsupported: "unsupported",
};

const FLAG_BEHAVIOR: Readonly<Record<MigrationFlag["disposition"], AdoptBehavior>> = {
  ambiguous: "review",
  "lossy-unsupported": "lost",
  "omitted-dependency-scope": "lost",
  "proven-normalization": "normalized",
  "provider-native": "preserved",
};

const RENDER_BEHAVIOR: Readonly<Partial<Record<SkillsetRenderResultStatus, AdoptBehavior>>> = {
  degraded: "lost",
  lossy: "lost",
  target_native: "preserved",
  transformed: "normalized",
  unsupported: "unsupported",
};

/** Counts the adoption records under each behavior, in a fixed order. */
export function summarizeAdoptBehavior(input: AdoptBehaviorInput): readonly AdoptBehaviorLine[] {
  const parts = new Map<AdoptBehavior, Map<string, number>>(BEHAVIORS.map((behavior) => [behavior, new Map()]));
  const add = (behavior: AdoptBehavior, label: string, count = 1) => {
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
  return BEHAVIORS.map((behavior) => {
    const entries = [...(parts.get(behavior) ?? new Map<string, number>())]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([label, count]) => ({ count, label }));
    return { behavior, parts: entries, total: entries.reduce((sum, part) => sum + part.count, 0) };
  });
}

/** Markdown lines for the report's behavior section, ending with a blank line. */
export function renderAdoptBehaviorSummary(lines: readonly AdoptBehaviorLine[]): readonly string[] {
  const out = [
    "## Behavior",
    "",
    "What adoption did with the source, by behavior. The sections below hold the evidence for each count.",
    "",
  ];
  for (const line of lines) {
    const detail = line.parts.map((part) => `${part.count} ${part.label}${part.count === 1 ? "" : "s"}`).join(", ");
    out.push(`- ${BEHAVIOR_HEADINGS[line.behavior]}: ${line.total}${detail === "" ? "" : ` (${detail})`}`);
  }
  out.push("");
  return out;
}
