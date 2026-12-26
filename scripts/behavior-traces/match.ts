import type { Action, Matcher, Step, Trace, Window } from "./contract";

/** `unrecorded` means the action fits everything it records and leaves out a field the matcher asks about. */
export type Fit = "yes" | "no" | "unrecorded";

export function fits(matcher: Matcher, action: Action): Fit {
  if (matcher.action !== action.action) return "no";
  if (matcher.session !== undefined && matcher.session !== action.session) return "no";
  let fit: Fit = "yes";
  for (const [field, wanted] of Object.entries(matcher.text)) {
    const recorded = action.text[field];
    if (recorded === undefined) fit = "unrecorded";
    else if (recorded !== wanted) return "no";
  }
  for (const [field, wanted] of Object.entries(matcher.lists)) {
    const recorded = action.lists[field];
    if (recorded === undefined) fit = "unrecorded";
    else if (!wanted.some((name) => recorded.includes(name))) return "no";
  }
  return fit;
}

export interface Placed {
  readonly action: Action;
  /** Position in the trace, counted from zero. */
  readonly index: number;
}

function position(steps: readonly Step[], arrival: string): number {
  return steps.findIndex((step) => step.step === "arrival" && step.id === arrival);
}

/** The actions inside a window. A window on an arrival the trace lacks holds nothing. */
export function within(steps: readonly Step[], { after, before }: Window): readonly Placed[] {
  const from = after === undefined ? -1 : position(steps, after);
  const to = before === undefined ? steps.length : position(steps, before);
  if ((after !== undefined && from === -1) || (before !== undefined && to === -1)) return [];
  return steps.flatMap((action, index) => (action.step === "action" && index > from && index < to ? [{ action, index }] : []));
}

export function matching(trace: Trace, rule: Window & { readonly match: Matcher }, fit: Fit): readonly Placed[] {
  return within(trace.steps, rule).filter(({ action }) => fits(rule.match, action) === fit);
}

/** Steps are numbered from one wherever a person reads them. */
export function numbered(placed: readonly Placed[]): string {
  return `${placed.length === 1 ? "step" : "steps"} ${placed.map(({ index }) => index + 1).join(", ")}`;
}
