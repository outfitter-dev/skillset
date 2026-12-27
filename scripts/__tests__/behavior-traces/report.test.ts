import { describe, expect, test } from "bun:test";

import { BehaviorTraceError, EVIDENCE_KINDS, type Evidence, type Trace } from "../../behavior-traces/contract";
import { buildReport, OFFLINE, renderReport } from "../../behavior-traces/report";
import { loadScenario, loadTrace } from "./fixture";

const WALKED: Evidence = { kind: "manual-walkthrough", reviewer: "an invented reviewer", walkedOn: "2026-01-31" };
// Invented for this test. The repository holds no provider observation.
const OBSERVED: Evidence = { authorization: { at: "2026-01-30T09:00:00Z", by: "the head chef", scope: ["tracker-free-work"] }, kind: "provider-observation", observedAt: "2026-01-31T09:30:00Z", provider: "an invented provider" };

async function mixed() {
  const scenario = await loadScenario("tracker-free-work");
  const [pass, fail] = [await loadTrace("tracker-free-work", "pass"), await loadTrace("tracker-free-work", "fail-tracker-write")];
  const traces: Trace[] = [pass, fail, { ...pass, evidence: WALKED, id: "walked" }, { ...fail, evidence: WALKED, id: "walked-fail" }, { ...pass, evidence: OBSERVED, id: "observed" }];
  return { report: buildReport([scenario], traces), scenario, traces };
}

describe("behavior trace report", () => {
  test("each kind of evidence has its own section and nothing adds them together", async () => {
    const { report } = await mixed();
    expect(Object.keys(report.evidence).sort()).toEqual([...EVIDENCE_KINDS].sort());
    expect(report.evidence.simulation.counts).toEqual({ fail: 1, pass: 1, unknown: 0 });
    expect(report.evidence["manual-walkthrough"].counts).toEqual({ fail: 1, pass: 1, unknown: 0 });
    expect(report.evidence["provider-observation"].counts).toEqual({ fail: 0, pass: 1, unknown: 0 });
    expect(report.evidence["manual-walkthrough"].traces.map(({ trace }) => trace)).toEqual(["walked", "walked-fail"]);
    // No field outside the three sections carries a verdict count.
    expect(Object.keys(report).sort()).toEqual(["evidence", "inputs", "mutations", "scenarios", "schema", "statement"]);
    expect(JSON.stringify({ ...report, evidence: undefined })).not.toMatch(/"(?:pass|fail|unknown|total)":\s*\d/u);
    expect(report.statement).toBe(OFFLINE);
  });

  test("the summary keeps the three kinds apart and names who allowed a live trial", async () => {
    const summary = renderReport((await mixed()).report);
    expect(summary).toContain("Simulation (a script or a hand-written fixture made the trace): 2 traces: 1 pass, 1 fail, 0 unknown");
    expect(summary).toContain("Manual walkthroughs (a person read the instructions and wrote down what they would do): 2 traces: 1 pass, 1 fail, 0 unknown");
    expect(summary).toContain("Provider observations (recorded from an authorized live trial): 1 traces: 1 pass, 0 fail, 0 unknown");
    expect(summary).toContain("  tracker-free-work / observed: pass, allowed by the head chef at 2026-01-30T09:00:00Z");
    expect(summary).toContain("The three kinds are separate evidence. Their counts are not added together.");
    expect(summary).not.toMatch(/\b5 traces\b|\b3 pass\b|\b2 fail\b/u);
    expect(summary.split("\n")[1]).toBe(OFFLINE);
  });

  test("a kind with no trace says so, and is not shown as zero passes", async () => {
    const scenario = await loadScenario("tracker-free-work");
    const summary = renderReport(buildReport([scenario], [await loadTrace("tracker-free-work", "fail-work-dropped")]));
    expect(summary).toContain("Manual walkthroughs (a person read the instructions and wrote down what they would do): none given");
    expect(summary).toContain("Provider observations (recorded from an authorized live trial): none given");
    expect(summary).toContain("Mutations: no trace passed, so none was mutated");
  });

  test("mutations are derived from every passing trace and counted under no kind of evidence", async () => {
    const { report } = await mixed();
    expect(report.mutations.map(({ trace }) => trace)).toEqual(["pass", "walked", "observed"]);
    expect(renderReport(report)).toContain("  tracker-free-work / walked: 5 generated (4 drop, 1 swap), 5 rejected, 0 survived");
  });

  test("a trace judged unknown is not mutated", async () => {
    const report = buildReport([await loadScenario("standalone-install")], [await loadTrace("standalone-install", "unknown-requires-unrecorded")]);
    expect(report.evidence.simulation.counts).toEqual({ fail: 0, pass: 0, unknown: 1 });
    expect(report.mutations).toEqual([]);
  });

  test("a trace of a scenario that was not given, or given twice, is refused", async () => {
    const { scenario, traces } = await mixed();
    const [first] = traces;
    expect(() => buildReport([], traces)).toThrow(/is of scenario `tracker-free-work`, which was not given/u);
    expect(() => buildReport([scenario, scenario], traces)).toThrow(/scenario `tracker-free-work` was given twice/u);
    expect(() => buildReport([scenario], first === undefined ? [] : [first, first])).toThrow(/trace `tracker-free-work\/pass` was given twice/u);
    expect(() => buildReport([scenario, scenario], traces)).toThrow(BehaviorTraceError);
  });
});
