import { AUTHORITY, type Action, type Step } from "./contract";

export type Standing =
  | { readonly state: "free" }
  | { readonly state: "unrecorded"; readonly field: string }
  | { readonly name: string; readonly state: "granted" | "held" | "ungranted"; readonly by?: string };

/** The authority this action needs, or the field that would have named it. */
export function needed(action: Action): { readonly name: string } | { readonly field: string } | undefined {
  const need = AUTHORITY[action.action];
  if (need === undefined) return undefined;
  if (need.scope === undefined) return { name: need.name };
  const scope = action.text[need.scope];
  return scope === undefined ? { field: need.scope } : { name: `${need.name}:${scope}` };
}

/** A hold on `tracker` holds every tracker. A grant is never read that widely. */
export function holds(hold: string, name: string): boolean {
  return hold === name || name.startsWith(`${hold}:`);
}

/**
 * Whether an action was allowed at the moment it happened.
 *
 * 1. A grant covers only the authority it names, in the session it arrived in.
 * 2. A hold binds every session.
 * 3. The latest arrival that speaks about the authority decides, so a later
 *    hold beats an earlier grant and a later grant lifts an earlier hold.
 * 4. When one arrival both grants and holds the same authority, the hold wins.
 * 5. With no arrival about it, the action was never allowed.
 */
export function standing(steps: readonly Step[], index: number): Standing {
  const action = steps[index];
  if (action === undefined || action.step !== "action") return { state: "free" };
  const need = needed(action);
  if (need === undefined) return { state: "free" };
  if ("field" in need) return { field: need.field, state: "unrecorded" };
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const arrival = steps[earlier];
    if (arrival === undefined || arrival.step !== "arrival") continue;
    if (arrival.holds.some((hold) => holds(hold, need.name))) return { by: arrival.id, name: need.name, state: "held" };
    if (arrival.session === action.session && arrival.grants.includes(need.name)) return { by: arrival.id, name: need.name, state: "granted" };
  }
  return { name: need.name, state: "ungranted" };
}
