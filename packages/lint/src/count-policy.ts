import type { CountFacts, CountRule, LintPolicy } from "@skillset/schema";

import type { LintDiagnostic } from "./types";

export type CountSubject = {
  [K in keyof CountFacts]: { kind: K; path: string; facts: Partial<CountFacts[K]> };
}[keyof CountFacts];

/** The one threshold comparison: a count equal to the maximum passes. */
export const describeExcess = (
  fact: string,
  count: number,
  max: number
): string | undefined =>
  count > max ? `${fact} is ${count}, maximum is ${max}` : undefined;

export const runCountPolicy = <R extends Record<string, CountRule>>(
  registry: R,
  policy: LintPolicy<NoInfer<R>>,
  subjects: readonly CountSubject[]
): LintDiagnostic[] => {
  const diagnostics: LintDiagnostic[] = [];
  for (const id of Object.keys(policy.rules) as (keyof R & string)[]) {
    const rule = registry[id];
    const budget = policy.rules[id];
    if (!rule || !budget) {
      throw new Error(`Unresolved count rule: ${id}`);
    }
    for (const subject of subjects) {
      if (subject.kind !== rule.subject) {
        continue;
      }
      const facts: Record<string, number> = subject.facts;
      const count = facts[rule.fact];
      if (count === undefined) {
        throw new Error(`Missing ${rule.fact} for ${id}`);
      }
      const message = describeExcess(rule.fact, count, budget.max);
      if (message !== undefined) {
        diagnostics.push({
          message,
          path: subject.path,
          rule: id,
          severity: policy.preset === "strict" ? "error" : "warn",
        });
      }
    }
  }
  return diagnostics;
};
