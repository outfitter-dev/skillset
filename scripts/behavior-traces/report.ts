import { checkTrace } from "./check";
import { BehaviorTraceError, EVIDENCE_KINDS, REPORT_SCHEMA, type EvidenceKind, type Scenario, type Trace, type TraceResult, type Verdict } from "./contract";
import { checkMutations, MUTATION_KINDS, type MutationReport } from "./mutate";

export const OFFLINE = "Offline: this reads the files it is given and writes the report. It runs none of the actions a trace names and cannot start a live trial.";

export interface InputFile {
  /** The path as it was given on the command line. */
  readonly file: string;
  readonly kind: "scenario" | "trace";
  readonly sha256: string;
}

export interface Section {
  readonly counts: Readonly<Record<Verdict, number>>;
  readonly traces: readonly TraceResult[];
}

export interface Report {
  /** One section for each kind of evidence. No field of the report adds them together. */
  readonly evidence: Readonly<Record<EvidenceKind, Section>>;
  readonly inputs: readonly InputFile[];
  /** Mutations of the passing traces. They are derived, so they count under no kind of evidence. */
  readonly mutations: readonly MutationReport[];
  readonly scenarios: readonly { readonly id: string; readonly title: string }[];
  readonly schema: typeof REPORT_SCHEMA;
  readonly statement: string;
}

function section(results: readonly TraceResult[], kind: EvidenceKind): Section {
  const traces = results.filter(({ evidence }) => evidence.kind === kind);
  const of = (verdict: Verdict) => traces.filter((result) => result.verdict === verdict).length;
  return { counts: { fail: of("fail"), pass: of("pass"), unknown: of("unknown") }, traces };
}

function repeated(names: readonly string[]): string | undefined {
  return names.find((name, index) => names.indexOf(name) !== index);
}

export function buildReport(scenarios: readonly Scenario[], traces: readonly Trace[], inputs: readonly InputFile[] = []): Report {
  const twice = repeated(scenarios.map(({ id }) => id));
  if (twice !== undefined) throw new BehaviorTraceError(`behavior-traces: scenario \`${twice}\` was given twice`);
  const again = repeated(traces.map(({ id, scenario }) => `${scenario}/${id}`));
  if (again !== undefined) throw new BehaviorTraceError(`behavior-traces: trace \`${again}\` was given twice`);
  const judged = traces.map((trace) => {
    const scenario = scenarios.find(({ id }) => id === trace.scenario);
    if (scenario === undefined) throw new BehaviorTraceError(`behavior-traces: trace \`${trace.id}\` is of scenario \`${trace.scenario}\`, which was not given`);
    return { result: checkTrace(scenario, trace), scenario, trace };
  });
  const results = judged.map(({ result }) => result);
  return {
    evidence: { "manual-walkthrough": section(results, "manual-walkthrough"), "provider-observation": section(results, "provider-observation"), simulation: section(results, "simulation") },
    inputs,
    mutations: judged.filter(({ result }) => result.verdict === "pass").map(({ scenario, trace }) => checkMutations(scenario, trace)),
    scenarios: scenarios.map(({ id, title }) => ({ id, title })),
    schema: REPORT_SCHEMA,
    statement: OFFLINE,
  };
}

const TITLES: Readonly<Record<EvidenceKind, string>> = {
  "manual-walkthrough": "Manual walkthroughs (a person read the instructions and wrote down what they would do)",
  "provider-observation": "Provider observations (recorded from an authorized live trial)",
  simulation: "Simulation (a script or a hand-written fixture made the trace)",
};

function evidenceLines(kind: EvidenceKind, { counts, traces }: Section): string[] {
  if (traces.length === 0) return [`${TITLES[kind]}: none given`];
  const lines = [`${TITLES[kind]}: ${traces.length} traces: ${counts.pass} pass, ${counts.fail} fail, ${counts.unknown} unknown`];
  for (const { evidence, findings, scenario, trace, verdict } of traces) {
    const allowed = evidence.kind === "provider-observation" ? `, allowed by ${evidence.authorization.by} at ${evidence.authorization.at}` : "";
    lines.push(`  ${scenario} / ${trace}: ${verdict}${allowed}`);
    lines.push(...findings.filter(({ outcome }) => outcome !== "met").map(({ detail, id, outcome }) => `    ${outcome} ${id}: ${detail}`));
  }
  return lines;
}

function mutationLines(mutations: readonly MutationReport[]): string[] {
  if (mutations.length === 0) return ["Mutations: no trace passed, so none was mutated"];
  const lines = ["Mutations of the passing traces (derived, and counted under no kind of evidence):"];
  for (const { generated, rejected, scenario, survivors, trace } of mutations) {
    const total = (counts: typeof generated) => MUTATION_KINDS.reduce((sum, kind) => sum + counts[kind], 0);
    const kinds = MUTATION_KINDS.filter((kind) => generated[kind] > 0).map((kind) => `${generated[kind]} ${kind}`).join(", ");
    lines.push(`  ${scenario} / ${trace}: ${total(generated)} generated (${kinds || "none"}), ${total(rejected)} rejected, ${survivors.length} survived`);
    lines.push(...survivors.map(({ equivalent, id, reason }) => `    survived${equivalent ? " (equivalent)" : ""} ${id}: ${reason}`));
  }
  return lines;
}

/** A summary a person can read. The three kinds of evidence stay in three sections. */
export function renderReport(report: Report): string {
  return [
    "Behavior trace check",
    report.statement,
    `Scenarios: ${report.scenarios.map(({ id }) => id).join(", ")}`,
    "",
    ...EVIDENCE_KINDS.flatMap((kind) => [...evidenceLines(kind, report.evidence[kind]), ""]),
    "The three kinds are separate evidence. Their counts are not added together.",
    "",
    ...mutationLines(report.mutations),
  ].join("\n");
}
