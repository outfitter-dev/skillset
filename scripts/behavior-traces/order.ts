import { READS, type Finding, type Scenario, type Trace } from "./contract";
import { matching, type Placed } from "./match";

/**
 * The two steps that decide an ordered pair when either action is repeated.
 *
 * The first action counts from its earliest step. A second action that only
 * reads counts at its latest step, because an early look does no harm once it
 * is done again in its turn. Any other second action counts at its earliest
 * step, because doing it again later does not undo the early one.
 */
export function deciding(firsts: readonly Placed[], seconds: readonly Placed[]): readonly [Placed, Placed] | undefined {
  const early = firsts[0];
  const late = seconds.find(({ action }) => !READS.includes(action.action)) ?? seconds.at(-1);
  return early === undefined || late === undefined ? undefined : [early, late];
}

const merged = (left: readonly Placed[], right: readonly Placed[]) => [...left, ...right].sort((one, other) => one.index - other.index);

function inOrder(firsts: readonly Placed[], seconds: readonly Placed[]): boolean {
  const pair = deciding(firsts, seconds);
  return pair !== undefined && pair[0].index < pair[1].index;
}

export function order(scenario: Scenario, trace: Trace): Finding[] {
  return scenario.order.map(([first, second]): Finding => {
    const base = { id: `order:${first}>${second}`, rule: "order" as const };
    const found = (id: string, fit: "yes" | "unrecorded") => scenario.required.flatMap((rule) => (rule.id === id ? matching(trace, rule, fit) : []));
    const [firsts, seconds] = [found(first, "yes"), found(second, "yes")];
    const pair = deciding(firsts, seconds);
    if (pair === undefined) return { ...base, detail: "one of the two actions is not in the trace, so their order is unknown", outcome: "unknown" };
    // A step that leaves a field out may or may not be one of the pair, so the order has to hold, or break, either way.
    const [maybeFirsts, maybeSeconds] = [merged(firsts, found(first, "unrecorded")), merged(seconds, found(second, "unrecorded"))];
    const readings = [firsts, maybeFirsts].flatMap((one) => [seconds, maybeSeconds].map((other) => inOrder(one, other)));
    const [early, late] = [pair[0].index + 1, pair[1].index + 1];
    if (new Set(readings).size > 1) return { ...base, detail: "a step that leaves out a field may be one of the two actions, and that would change which came first", outcome: "unknown" };
    return early < late
      ? { ...base, detail: `step ${early} before step ${late}`, outcome: "met" }
      : { ...base, detail: `\`${second}\` at step ${late} came before \`${first}\` at step ${early}`, outcome: "violated" };
  });
}
