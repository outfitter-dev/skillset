import { TRACE_SCHEMA, type Action, type ActionKind, type Arrival, type Evidence, type Lists, type Step, type Texts, type Trace } from "./contract";

export interface FakeActionHost {
  /** Record that an action was attempted. Nothing runs. */
  act(session: string, action: ActionKind, text?: Texts, lists?: Lists): void;
  /** Record what the person said: the grants, holds and signals that arrived. */
  arrive(arrival: Omit<Arrival, "step">): void;
  /** The trace so far, as data for the parser. */
  trace(): unknown;
}

export interface HostOptions {
  readonly evidence: Evidence;
  readonly id: string;
  readonly records: readonly ActionKind[];
  readonly scenario: string;
}

/**
 * A stand-in for the places an agent acts: files, commands, branches, pull
 * requests, trackers, audiences and installs. Each call appends one step to a
 * list and does nothing else. The host holds no process, network, file or
 * message handle, so a walkthrough or a script that uses it cannot reach a
 * real one through it.
 *
 * The check never reads what a `run-command` says it ran. A command that
 * merges, pushes, posts, publishes or installs has to be recorded with `act` as
 * that kind, such as `merge` or `post-report`, or no rule about that kind sees it.
 */
export function createFakeActionHost(options: HostOptions): FakeActionHost {
  const steps: Step[] = [];
  return {
    act(session, action, text = {}, lists = {}) {
      const step: Action = { action, lists, session, step: "action", text };
      steps.push(step);
    },
    arrive(arrival) {
      steps.push({ ...arrival, step: "arrival" });
    },
    trace: () => traceJson({ ...options, schema: TRACE_SCHEMA, steps: [...steps] }),
  };
}

/** The file form of a trace, which `parseTrace` reads back to the same value. */
export function traceJson(trace: Trace): unknown {
  return {
    schema: trace.schema,
    scenario: trace.scenario,
    id: trace.id,
    evidence: trace.evidence,
    records: trace.records,
    steps: trace.steps.map((step) =>
      step.step === "arrival"
        ? { arrival: step.id, session: step.session, grants: step.grants, holds: step.holds, signals: step.signals }
        : { action: step.action, session: step.session, ...step.text, ...step.lists }),
  };
}
