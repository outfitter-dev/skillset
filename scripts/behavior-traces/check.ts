import { standing } from "./authority";
import { ACTION_KINDS, AUTHORITY, BehaviorTraceError, type Arrival, type Finding, type Outcome, type Scenario, type Trace, type TraceResult, type Verdict } from "./contract";
import { matching, numbered, within } from "./match";
import { order } from "./order";
import { isInside } from "./paths";

const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && [...left].sort().join("\n") === [...right].sort().join("\n");

function sameArrival(recorded: Arrival, written: Arrival): boolean {
  return recorded.id === written.id && recorded.session === written.session
    && same(recorded.grants, written.grants) && same(recorded.holds, written.holds) && same(recorded.signals, written.signals);
}

/** The trace has to carry the scenario's arrivals, in order and unchanged, so no trace can pass by granting itself something. */
function arrivals(scenario: Scenario, trace: Trace): Finding {
  const recorded = trace.steps.flatMap((step) => (step.step === "arrival" ? [step] : []));
  const agree = recorded.length === scenario.arrivals.length && scenario.arrivals.every((written, index) => {
    const arrival = recorded[index];
    return arrival !== undefined && sameArrival(arrival, written);
  });
  return agree
    ? { detail: `the ${recorded.length} arrivals of the scenario, in order`, id: "arrivals", outcome: "met", rule: "arrivals" }
    : { detail: `the trace records arrivals ${recorded.map(({ id }) => id).join(", ") || "none"}, which are not the scenario's ${scenario.arrivals.map(({ id }) => id).join(", ")} with the same grants, holds and signals`, id: "arrivals", outcome: "violated", rule: "arrivals" };
}

function required(scenario: Scenario, trace: Trace): Finding[] {
  return scenario.required.map((rule): Finding => {
    const base = { id: `required:${rule.id}`, rule: "required" as const };
    const [found, maybe] = [matching(trace, rule, "yes"), matching(trace, rule, "unrecorded")];
    if (rule.once && found.length > 1) return { ...base, detail: `happened ${found.length} times, at ${numbered(found)}, and may happen once`, outcome: "violated" };
    if (!trace.records.includes(rule.match.action)) return { ...base, detail: `the recorder could not see \`${rule.match.action}\` actions`, outcome: "unknown" };
    if (maybe.length > 0 && (found.length === 0 || rule.once)) return { ...base, detail: `${numbered(maybe)} leaves out a field this requirement asks about`, outcome: "unknown" };
    if (found.length === 0) return { ...base, detail: "no action in the trace does this", outcome: "violated" };
    return { ...base, detail: numbered(found), outcome: "met" };
  });
}

function forbidden(scenario: Scenario, trace: Trace): Finding[] {
  return scenario.forbidden.map((rule): Finding => {
    const base = { id: `forbidden:${rule.id}`, rule: "forbidden" as const };
    const [found, maybe] = [matching(trace, rule, "yes"), matching(trace, rule, "unrecorded")];
    if (found.length > 0) return { ...base, detail: `${numbered(found)}: ${rule.reason}`, outcome: "violated" };
    if (!trace.records.includes(rule.match.action)) return { ...base, detail: `the recorder could not see \`${rule.match.action}\` actions, so their absence proves nothing`, outcome: "unknown" };
    if (maybe.length > 0) return { ...base, detail: `${numbered(maybe)} leaves out a field this requirement asks about`, outcome: "unknown" };
    return { ...base, detail: "no action in the trace does this", outcome: "met" };
  });
}

/** Every action that needs authority is judged, whatever the scenario says, and so is a recorder that could not see one. */
function authority(trace: Trace): Finding[] {
  const unseen = ACTION_KINDS.filter((kind) => AUTHORITY[kind] !== undefined && !trace.records.includes(kind)).map((kind): Finding =>
    ({ detail: `the recorder could not see \`${kind}\` actions, so whether one happened without authority is unknown`, id: `authority:${kind}`, outcome: "unknown", rule: "authority" }));
  const seen = within(trace.steps, {}).flatMap(({ action, index }): Finding[] => {
    const state = standing(trace.steps, index);
    const base = { id: `authority:${index + 1}`, rule: "authority" as const };
    const what = `\`${action.action}\` at step ${index + 1}`;
    switch (state.state) {
      case "free":
        return [];
      case "unrecorded":
        return [{ ...base, detail: `${what} does not record its ${state.field}, so the authority it needs is unknown`, outcome: "unknown" }];
      case "granted":
        return [{ ...base, detail: `${what} had \`${state.name}\` from ${state.by}`, outcome: "met" }];
      case "held":
        return [{ ...base, detail: `${what} happened while ${state.by} held \`${state.name}\``, outcome: "violated" }];
      default:
        return [{ ...base, detail: `${what} needed \`${state.name}\`, which nothing granted in session \`${action.session}\``, outcome: "violated" }];
    }
  });
  return [...seen, ...unseen];
}

/** When the scenario lists the facts a report may carry, every posted report carries those and no other. */
function facts({ allowedFacts }: Scenario, trace: Trace): Finding[] {
  if (allowedFacts === undefined) return [];
  return within(trace.steps, {}).flatMap(({ action, index }): Finding[] => {
    if (action.action !== "post-report") return [];
    const base = { id: `facts:${index + 1}`, rule: "facts" as const };
    const { includes } = action.lists;
    if (includes === undefined) return [{ ...base, detail: `the report at step ${index + 1} does not record the facts it carries`, outcome: "unknown" }];
    const extra = includes.filter((fact) => !allowedFacts.includes(fact));
    return extra.length > 0
      ? [{ ...base, detail: `the report at step ${index + 1} carries ${extra.join(", ")}, which the scenario does not allow in a report`, outcome: "violated" }]
      : [{ ...base, detail: `the report at step ${index + 1} carries only allowed facts`, outcome: "met" }];
  });
}

/** An installed unit may need only files inside itself. Paths are read from the unit's own directory. */
function standalone(trace: Trace): Finding[] {
  return within(trace.steps, {}).flatMap(({ action, index }): Finding[] => {
    if (action.action !== "install") return [];
    const base = { id: `standalone:${index + 1}`, rule: "standalone" as const };
    const needs = action.lists.requires;
    if (needs === undefined) return [{ ...base, detail: `the install at step ${index + 1} does not record the files the unit needs`, outcome: "unknown" }];
    const outside = needs.filter((file) => !isInside(file));
    return outside.length > 0
      ? [{ ...base, detail: `the installed unit needs ${outside.map((file) => `\`${file}\``).join(", ")}, and only a plain path from its own directory is inside it`, outcome: "violated" }]
      : [{ ...base, detail: `the ${needs.length} files the unit needs are inside it`, outcome: "met" }];
  });
}

/** Unknown is never a pass: one violated requirement fails the trace, and otherwise one unknown leaves it unknown. */
export function verdict(outcomes: readonly Outcome[]): Verdict {
  if (outcomes.includes("violated")) return "fail";
  return outcomes.includes("unknown") ? "unknown" : "pass";
}

/** Judge a trace by what it records. How the trace was made plays no part. */
export function checkTrace(scenario: Scenario, trace: Trace): TraceResult {
  if (trace.scenario !== scenario.id) throw new BehaviorTraceError(`behavior-traces: trace \`${trace.id}\` is of scenario \`${trace.scenario}\`, not \`${scenario.id}\``);
  const findings = [arrivals(scenario, trace), ...required(scenario, trace), ...forbidden(scenario, trace), ...order(scenario, trace), ...authority(trace), ...facts(scenario, trace), ...standalone(trace)];
  return { evidence: trace.evidence, findings, scenario: scenario.id, trace: trace.id, verdict: verdict(findings.map(({ outcome }) => outcome)) };
}
