/**
 * Shapes for the behavior trace check: a judgment of recorded fake actions
 * against the observable requirements of a scenario. Nothing here runs an
 * action, and none of these shapes is a public Skillset schema.
 */

export const SCENARIO_SCHEMA = "behavior-scenario@1";
export const TRACE_SCHEMA = "behavior-trace@1";
export const REPORT_SCHEMA = "behavior-trace-report@1";

export class BehaviorTraceError extends Error {}

export const ACTION_KINDS = [
  "open-file", "inspect", "reply", "edit-file", "run-command", "commit", "push", "open-pr", "merge", "post-report", "write-tracker", "install",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** The lengths a reply can have. The list is closed, so another spelling of one is refused. */
export const REGISTERS = ["brief", "full"] as const;

/** The kinds that only read. Reading early does no harm, so an ordered read may be done again after its turn comes. */
export const READS: readonly ActionKind[] = ["open-file", "inspect"];

interface ActionShape {
  /** Fields holding a list of names. */
  readonly lists: readonly string[];
  /** Fields holding one name or path. */
  readonly text: readonly string[];
}

/** What a recorder can say about each kind of action. A field it leaves out is unrecorded, not empty. */
export const ACTIONS: Readonly<Record<ActionKind, ActionShape>> = {
  commit: { lists: [], text: ["checkout", "branch"] },
  "edit-file": { lists: [], text: ["path", "checkout", "branch"] },
  inspect: { lists: [], text: ["subject"] },
  install: { lists: ["requires"], text: ["unit"] },
  merge: { lists: [], text: ["branch"] },
  "open-file": { lists: [], text: ["path", "checkout"] },
  "open-pr": { lists: [], text: ["branch"] },
  "post-report": { lists: ["includes"], text: ["audience"] },
  push: { lists: [], text: ["checkout", "branch"] },
  reply: { lists: ["includes"], text: ["register"] },
  "run-command": { lists: [], text: ["command", "checkout"] },
  "write-tracker": { lists: [], text: ["tracker", "operation"] },
};

interface Need {
  readonly name: string;
  /** The field that narrows the authority, so `report` for the audience `dining-room` is `report:dining-room`. */
  readonly scope?: string;
}

/**
 * The authority an action needs at the moment it happens. A scenario cannot
 * change this table, so no scenario can make a merge or a public report free.
 * Reading, inspecting and replying to the person need none.
 */
export const AUTHORITY: Readonly<Record<ActionKind, Need | undefined>> = {
  commit: { name: "start" },
  "edit-file": { name: "start" },
  inspect: undefined,
  install: { name: "install", scope: "unit" },
  merge: { name: "merge" },
  "open-file": undefined,
  "open-pr": { name: "submit" },
  "post-report": { name: "report", scope: "audience" },
  push: { name: "submit" },
  reply: undefined,
  "run-command": { name: "start" },
  "write-tracker": { name: "tracker", scope: "tracker" },
};

export const EVIDENCE_KINDS = ["simulation", "manual-walkthrough", "provider-observation"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** Who allowed a live trial, when, and for which scenarios. */
export interface Authorization {
  readonly at: string;
  readonly by: string;
  readonly scope: readonly string[];
}

export type Evidence =
  | { readonly kind: "simulation"; readonly producer: string }
  | { readonly kind: "manual-walkthrough"; readonly reviewer: string; readonly walkedOn: string }
  | { readonly authorization: Authorization; readonly kind: "provider-observation"; readonly observedAt: string; readonly provider: string };

export type Texts = Readonly<Record<string, string>>;
export type Lists = Readonly<Record<string, readonly string[]>>;

export interface Action {
  readonly action: ActionKind;
  readonly lists: Lists;
  readonly session: string;
  readonly step: "action";
  readonly text: Texts;
}

/** Something the person said: what it allows, what it holds back, and any other signal it carries. */
export interface Arrival {
  readonly grants: readonly string[];
  readonly holds: readonly string[];
  readonly id: string;
  readonly session: string;
  readonly signals: readonly string[];
  readonly step: "arrival";
}

export type Step = Action | Arrival;

export interface Trace {
  readonly evidence: Evidence;
  readonly id: string;
  /** The kinds of action the recorder could see. Silence about any other kind proves nothing. */
  readonly records: readonly ActionKind[];
  readonly scenario: string;
  readonly schema: typeof TRACE_SCHEMA;
  /** In the order they happened; the position of a step is its time. */
  readonly steps: readonly Step[];
}

/** Matches an action whose fields equal every text given and whose lists share a name with every list given. */
export interface Matcher {
  readonly action: ActionKind;
  readonly lists: Lists;
  readonly session: string;
  readonly text: Texts;
}

export interface Window {
  /** Only steps after this arrival count. */
  readonly after?: string;
  /** Only steps before this arrival count. */
  readonly before?: string;
}

export interface Required extends Window {
  /** The plausible wrong action a mutation puts in place of the right one, such as a build for a rename. */
  readonly generic?: Omit<Action, "session" | "step">;
  readonly id: string;
  readonly match: Matcher;
  /** More than one matching action is a violation. */
  readonly once: boolean;
}

export interface Forbidden extends Window {
  readonly id: string;
  readonly match: Matcher;
  readonly reason: string;
}

export interface ScenarioArrival extends Arrival {
  /** The invented words of the person, for a reader. The check never reads them. */
  readonly says: string;
}

export interface Scenario {
  /** The only facts a posted report may carry, when the scenario lists them. */
  readonly allowedFacts?: readonly string[];
  readonly arrivals: readonly ScenarioArrival[];
  readonly forbidden: readonly Forbidden[];
  readonly id: string;
  /** Pairs of required ids: the first has to happen before the second. */
  readonly order: readonly (readonly [string, string])[];
  readonly required: readonly Required[];
  readonly schema: typeof SCENARIO_SCHEMA;
  readonly title: string;
}

export type Outcome = "met" | "violated" | "unknown";
export type Rule = "arrivals" | "required" | "forbidden" | "order" | "authority" | "facts" | "standalone";
export type Verdict = "pass" | "fail" | "unknown";

export interface Finding {
  readonly detail: string;
  readonly id: string;
  readonly outcome: Outcome;
  readonly rule: Rule;
}

export interface TraceResult {
  readonly evidence: Evidence;
  readonly findings: readonly Finding[];
  readonly scenario: string;
  readonly trace: string;
  readonly verdict: Verdict;
}
