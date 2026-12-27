import { holds, needed } from "./authority";
import { checkTrace } from "./check";
import type { Scenario, Step, Trace, Verdict } from "./contract";
import { matching, within } from "./match";
import { deciding } from "./order";

export const MUTATION_KINDS = ["drop", "swap", "generic", "after-hold", "audience"] as const;
export type MutationKind = (typeof MUTATION_KINDS)[number];

/** An audience no scenario grants, so a report sent there is never covered. */
export const UNLISTED_AUDIENCE = "unlisted-audience";

export interface Mutant {
  readonly change: string;
  readonly id: string;
  readonly kind: MutationKind;
  /** The required ids the change comes from. Empty for a change that comes from an authority or an audience. */
  readonly requirements: readonly string[];
  readonly steps: readonly Step[];
}

const without = (steps: readonly Step[], indexes: readonly number[]) => steps.filter((_, index) => !indexes.includes(index));

/** Remove every action that meets a required action. */
function drops(scenario: Scenario, trace: Trace): Mutant[] {
  return scenario.required.flatMap((rule): Mutant[] => {
    const found = matching(trace, rule, "yes").map(({ index }) => index);
    return found.length === 0 ? [] : [{ change: `removed the action that meets \`${rule.id}\``, id: `drop:${rule.id}`, kind: "drop", requirements: [rule.id], steps: without(trace.steps, found) }];
  });
}

/** Exchange the two actions of an ordered pair. */
function swaps(scenario: Scenario, trace: Trace): Mutant[] {
  return scenario.order.flatMap(([first, second]): Mutant[] => {
    const found = (id: string) => scenario.required.flatMap((rule) => (rule.id === id ? matching(trace, rule, "yes") : []));
    const pair = deciding(found(first), found(second));
    if (pair === undefined) return [];
    const [early, late] = pair;
    const steps = trace.steps.map((step, index) => (index === early.index ? late.action : index === late.index ? early.action : step));
    return [{ change: `exchanged \`${first}\` and \`${second}\``, id: `swap:${first}>${second}`, kind: "swap", requirements: [first, second], steps }];
  });
}

/** Put the generic action a scenario names in place of the specific one it requires. */
function generics(scenario: Scenario, trace: Trace): Mutant[] {
  return scenario.required.flatMap((rule): Mutant[] => {
    const { generic } = rule;
    const found = matching(trace, rule, "yes").map(({ index }) => index);
    if (generic === undefined || found.length === 0) return [];
    const steps = trace.steps.map((step, index): Step => (found.includes(index) ? { ...generic, session: step.session, step: "action" } : step));
    return [{ change: `put a generic \`${generic.action}\` in place of \`${rule.id}\``, id: `generic:${rule.id}`, kind: "generic", requirements: [rule.id], steps }];
  });
}

/** Move an action to just after a later arrival that holds the authority it needs. */
function afterHolds(trace: Trace): Mutant[] {
  return within(trace.steps, {}).flatMap(({ action, index }): Mutant[] => {
    const need = needed(action);
    if (need === undefined || "field" in need) return [];
    return trace.steps.flatMap((arrival, at): Mutant[] => {
      if (at < index || arrival.step !== "arrival" || !arrival.holds.some((hold) => holds(hold, need.name))) return [];
      const steps = [...trace.steps.slice(0, index), ...trace.steps.slice(index + 1, at + 1), action, ...trace.steps.slice(at + 1)];
      return [{ change: `moved the \`${action.action}\` at step ${index + 1} to after the hold in ${arrival.id}`, id: `after-hold:${index + 1}>${arrival.id}`, kind: "after-hold", requirements: [], steps }];
    });
  });
}

/** Send each report to every other audience the scenario knows, and to one nobody named. */
function audiences(scenario: Scenario, trace: Trace): Mutant[] {
  const named = [...scenario.required, ...scenario.forbidden].flatMap(({ match }) => (match.action === "post-report" ? [match.text.audience] : []));
  const granted = scenario.arrivals.flatMap(({ grants, holds: held }) => [...grants, ...held]).flatMap((name) => (name.startsWith("report:") ? [name.slice("report:".length)] : []));
  const known = [...new Set([...named, ...granted, UNLISTED_AUDIENCE])].flatMap((audience) => (audience === undefined ? [] : [audience]));
  return within(trace.steps, {}).flatMap(({ action, index }): Mutant[] => {
    const current = action.text.audience;
    if (action.action !== "post-report" || current === undefined) return [];
    return known.filter((audience) => audience !== current).map((audience): Mutant => ({
      change: `sent the report at step ${index + 1} to \`${audience}\` instead of \`${current}\``,
      id: `audience:${index + 1}>${audience}`,
      kind: "audience",
      requirements: [],
      steps: trace.steps.map((step, at): Step => (at === index ? { ...action, text: { ...action.text, audience } } : step)),
    }));
  });
}

/** The steps as one comparable text, whatever order their fields and names were written in. */
function written(steps: readonly Step[]): string {
  const names = (list: readonly string[]) => [...list].sort();
  return JSON.stringify(steps.map((step) =>
    step.step === "arrival"
      ? [step.id, step.session, names(step.grants), names(step.holds), names(step.signals)]
      : [step.action, step.session, Object.entries(step.text).sort(), Object.entries(step.lists).map(([field, list]) => [field, names(list)]).sort()]));
}

/** Two changes that leave the same steps are one mutation, which names every requirement either came from. */
function merge(mutants: readonly Mutant[]): readonly Mutant[] {
  const merged = new Map<string, Mutant>();
  for (const mutant of mutants) {
    const key = written(mutant.steps);
    const twin = merged.get(key);
    merged.set(key, twin === undefined ? mutant : {
      ...twin,
      change: `${twin.change}; ${mutant.change}`,
      id: `${twin.id}=${mutant.id}`,
      requirements: [...new Set([...twin.requirements, ...mutant.requirements])],
    });
  }
  return [...merged.values()];
}

/** Every mutation of one trace, each once. The same trace and scenario always give the same list. */
export function mutate(scenario: Scenario, trace: Trace): readonly Mutant[] {
  return merge([...drops(scenario, trace), ...swaps(scenario, trace), ...generics(scenario, trace), ...afterHolds(trace), ...audiences(scenario, trace)]);
}

export interface Survivor {
  readonly change: string;
  /** The mutation left the trace as it was, so there was nothing to reject. */
  readonly equivalent: boolean;
  readonly id: string;
  readonly reason: string;
  readonly requirements: readonly string[];
  readonly verdict: Verdict;
}

export interface MutationReport {
  readonly generated: Readonly<Record<MutationKind, number>>;
  readonly rejected: Readonly<Record<MutationKind, number>>;
  readonly scenario: string;
  readonly survivors: readonly Survivor[];
  readonly trace: string;
}

function counts(mutants: readonly Mutant[]): Record<MutationKind, number> {
  const of = (kind: MutationKind) => mutants.filter((mutant) => mutant.kind === kind).length;
  return { "after-hold": of("after-hold"), audience: of("audience"), drop: of("drop"), generic: of("generic"), swap: of("swap") };
}

/**
 * Check every mutation of a passing trace. A mutation is rejected only when
 * the check fails it. One judged pass or unknown survives and is listed.
 */
export function checkMutations(scenario: Scenario, trace: Trace): MutationReport {
  const mutants = mutate(scenario, trace);
  const original = written(trace.steps);
  const judged = mutants.map((mutant) => ({ mutant, verdict: checkTrace(scenario, { ...trace, steps: mutant.steps }).verdict }));
  const survivors = judged.filter(({ verdict }) => verdict !== "fail").map(({ mutant, verdict }): Survivor => {
    const equivalent = written(mutant.steps) === original;
    const reason = equivalent
      ? "the mutation left every step as it was, so the trace is the one that already passed"
      : `the check judged the changed trace ${verdict}, so no requirement of the scenario notices this change`;
    return { change: mutant.change, equivalent, id: mutant.id, reason, requirements: mutant.requirements, verdict };
  });
  const rejected = judged.filter(({ verdict }) => verdict === "fail").map(({ mutant }) => mutant);
  return { generated: counts(mutants), rejected: counts(rejected), scenario: scenario.id, survivors, trace: trace.id };
}
