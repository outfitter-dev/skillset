import { CatalogRouteError, REQUESTS_SCHEMA, type ProbeSet, type RequestSet } from "./contract";

export interface SharedRequests {
  readonly counts: {
    readonly baselineDistinct: number;
    readonly baselineProbes: number;
    /** Shared requests whose expected skill id differs, for each other menu. */
    readonly changed: Readonly<Record<string, number>>;
    readonly shared: number;
  };
  readonly requests: RequestSet;
}

function distinct({ menu, probes }: ProbeSet): ReadonlyMap<string, string> {
  const byPrompt = new Map<string, string>();
  for (const { prompt, skill } of probes) {
    const earlier = byPrompt.get(prompt);
    if (earlier !== undefined && earlier !== skill) {
      throw new CatalogRouteError(`catalog-routes: menu \`${menu}\` has one prompt that expects both \`${earlier}\` and \`${skill}\``);
    }
    byPrompt.set(prompt, skill);
  }
  return byPrompt;
}

/**
 * The requests every probe set has, word for word, with the expectation each
 * side wrote. A prompt that any side lacks is left out and counted.
 */
export function sharedRequests(baseline: ProbeSet, others: readonly ProbeSet[]): SharedRequests {
  if (others.length === 0) throw new CatalogRouteError("catalog-routes: give at least one other probe set, or every baseline prompt would count as shared");
  const repeated = [baseline, ...others].find((set, index, all) => all.findIndex(({ menu }) => menu === set.menu) !== index);
  if (repeated !== undefined) throw new CatalogRouteError(`catalog-routes: two probe sets come from menu \`${repeated.menu}\``);
  const first = distinct(baseline);
  const rest = others.map((set) => ({ menu: set.menu, prompts: distinct(set) }));
  const shared = [...first].filter(([prompt]) => rest.every(({ prompts }) => prompts.has(prompt)));
  const width = Math.max(2, String(shared.length).length);
  const requests = shared.map(([prompt, skill], index) => ({
    authored: Object.fromEntries(rest.map(({ menu, prompts }) => [menu, { kind: "skill" as const, skill: prompts.get(prompt) ?? skill }])),
    expect: { kind: "skill" as const, skill },
    id: `shared-${String(index + 1).padStart(width, "0")}`,
    origin: "shared" as const,
    prompt,
  }));
  return {
    counts: {
      baselineDistinct: first.size,
      baselineProbes: baseline.probes.length,
      changed: Object.fromEntries(rest.map(({ menu, prompts }) => [menu, shared.filter(([prompt, skill]) => prompts.get(prompt) !== skill).length])),
      shared: shared.length,
    },
    requests: { baseline: baseline.menu, requests, schema: REQUESTS_SCHEMA },
  };
}
