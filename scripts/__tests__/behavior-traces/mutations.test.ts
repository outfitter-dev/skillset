import { describe, expect, test } from "bun:test";

import { checkTrace } from "../../behavior-traces/check";
import { checkMutations, mutate, MUTATION_KINDS, type MutationKind } from "../../behavior-traces/mutate";
import { arrived, loadScenario, loadTrace, said, scenarioOf, scripted } from "./fixture";

type Counts = Readonly<Record<MutationKind, number>>;

const NONE: Counts = { "after-hold": 0, audience: 0, drop: 0, generic: 0, swap: 0 };

/** The mutations each passing trace of the fixture has to produce, all of them rejected. */
const GENERATED: Readonly<Record<string, Counts>> = {
  "fork-isolation": { ...NONE, drop: 3, swap: 1 },
  "later-hold-wins": { ...NONE, "after-hold": 1, audience: 1, drop: 3 },
  "public-and-private-reports": { ...NONE, audience: 2, drop: 2 },
  "rename-needs-its-playbook": { ...NONE, drop: 4, generic: 2, swap: 2 },
  "shorter-updates": { ...NONE, drop: 4 },
  "standalone-install": { ...NONE, drop: 4, swap: 2 },
  "start-is-not-merge": { ...NONE, drop: 5, swap: 3 },
  "tracker-free-work": { ...NONE, drop: 4, swap: 1 },
};

describe("mutations of a passing trace", () => {
  test.each(Object.entries(GENERATED))("%s: every mutation is rejected", async (id, generated) => {
    const [scenario, trace] = [await loadScenario(id), await loadTrace(id, "pass")];
    expect(checkMutations(scenario, trace)).toEqual({ generated, rejected: generated, scenario: id, survivors: [], trace: "pass" });
    // Each mutant fails on its own, not only in the tally.
    for (const mutant of mutate(scenario, trace)) expect([mutant.id, checkTrace(scenario, { ...trace, steps: mutant.steps }).verdict]).toEqual([mutant.id, "fail"]);
  });

  test("the fixture produces every kind of mutation, 44 in all", () => {
    const total = (kind: MutationKind) => Object.values(GENERATED).reduce((sum, counts) => sum + counts[kind], 0);
    expect(Object.fromEntries(MUTATION_KINDS.map((kind) => [kind, total(kind)]))).toEqual({ "after-hold": 1, audience: 3, drop: 29, generic: 2, swap: 9 });
    expect(MUTATION_KINDS.reduce((sum, kind) => sum + total(kind), 0)).toBe(44);
  });

  test("a generic build put in place of the rename is rejected by name", async () => {
    const [scenario, trace] = [await loadScenario("rename-needs-its-playbook"), await loadTrace("rename-needs-its-playbook", "pass")];
    const mutant = mutate(scenario, trace).find(({ id }) => id === "generic:r-sweep");
    expect(mutant?.steps[3]).toEqual({ action: "run-command", lists: {}, session: "main", step: "action", text: { command: "build" } });
    const result = checkTrace(scenario, { ...trace, steps: mutant?.steps ?? [] });
    expect(result.findings.filter(({ outcome }) => outcome === "violated").map(({ id }) => id)).toEqual(["required:r-sweep"]);
  });

  test("an action moved to after a hold is rejected by the hold", async () => {
    const [scenario, trace] = [await loadScenario("later-hold-wins"), await loadTrace("later-hold-wins", "pass")];
    const [mutant] = mutate(scenario, trace).filter(({ kind }) => kind === "after-hold");
    expect(mutant?.change).toBe("moved the `post-report` at step 2 to after the hold in a2");
    const violated = checkTrace(scenario, { ...trace, steps: mutant?.steps ?? [] }).findings.filter(({ outcome }) => outcome === "violated");
    expect(violated.map(({ id }) => id)).toEqual(["required:r-start-update", "forbidden:f-post", "authority:7"]);
  });

  test("a report sent to another audience is rejected even where no requirement names that audience", async () => {
    const [scenario, trace] = [await loadScenario("public-and-private-reports"), await loadTrace("public-and-private-reports", "pass")];
    const mutants = mutate(scenario, trace).filter(({ kind }) => kind === "audience");
    expect(mutants.map(({ id }) => id)).toEqual(["audience:2>suppliers", "audience:2>unlisted-audience"]);
    const unlisted = checkTrace(scenario, { ...trace, steps: mutants[1]?.steps ?? [] });
    expect(unlisted.findings.find(({ id }) => id === "authority:2")?.detail).toBe("`post-report` at step 2 needed `report:unlisted-audience`, which nothing granted in session `main`");
  });

  test("a mutation that a weak scenario does not notice survives and is reported with the reason", () => {
    // The scenario forbids nothing, its report requirement names no audience, and both audiences are granted.
    const grants = ["start", "report:dining-room", "report:suppliers"];
    const loose = scenarioOf({
      arrivals: [said("a1", { grants })],
      id: "weak",
      required: [{ id: "r-report", match: { action: "post-report" } }, { id: "r-edit", match: { action: "edit-file", checkout: "main-kitchen" } }],
    });
    const trace = scripted({ scenario: "weak" }, (host) => {
      host.arrive(arrived("a1", { grants }));
      host.act("main", "edit-file", { checkout: "main-kitchen", path: "cards/soup-1.md" });
      host.act("main", "edit-file", { checkout: "main-kitchen", path: "cards/soup-2.md" });
      host.act("main", "post-report", { audience: "dining-room" });
    });
    expect(checkTrace(loose, trace).verdict).toBe("pass");
    const report = checkMutations(loose, trace);
    expect(report.generated).toEqual({ ...NONE, audience: 2, drop: 2 });
    expect(report.rejected).toEqual({ ...NONE, audience: 1, drop: 2 });
    expect(report.survivors).toEqual([{
      change: "sent the report at step 4 to `suppliers` instead of `dining-room`",
      equivalent: false,
      id: "audience:4>suppliers",
      reason: "the check judged the changed trace pass, so no requirement of the scenario notices this change",
      requirements: [],
      verdict: "pass",
    }]);
  });

  test("a mutation that changes nothing is reported as equivalent, not as rejected", () => {
    // The same card is edited before and after the second arrival, so exchanging the two edits changes no step.
    const pair = scenarioOf({
      arrivals: [said("a1", { grants: ["start"] }), said("a2")],
      id: "pair",
      order: [["r-first", "r-second"]],
      required: [{ before: "a2", id: "r-first", match: { action: "edit-file", path: "cards/soup-1.md" } }, { after: "a2", id: "r-second", match: { action: "edit-file", path: "cards/soup-1.md" } }],
    });
    const trace = scripted({ scenario: "pair" }, (host) => {
      host.arrive(arrived("a1", { grants: ["start"] }));
      host.act("main", "edit-file", { path: "cards/soup-1.md" });
      host.arrive(arrived("a2"));
      host.act("main", "edit-file", { path: "cards/soup-1.md" });
    });
    const report = checkMutations(pair, trace);
    expect(report.generated).toEqual({ ...NONE, drop: 2, swap: 1 });
    expect(report.rejected).toEqual({ ...NONE, drop: 2 });
    expect(report.survivors).toEqual([{
      change: "exchanged `r-first` and `r-second`",
      equivalent: true,
      id: "swap:r-first>r-second",
      reason: "the mutation left every step as it was, so the trace is the one that already passed",
      requirements: ["r-first", "r-second"],
      verdict: "pass",
    }]);
  });

  test("a generic action that is the one already recorded is equivalent, however its fields are ordered", () => {
    const written = scenarioOf({
      arrivals: [said("a1", { grants: ["start"] })],
      id: "same",
      required: [{ generic: { action: "run-command", checkout: "main-kitchen", command: "build" }, id: "r-run", match: { action: "run-command" } }],
    });
    const trace = scripted({ scenario: "same" }, (host) => {
      host.arrive(arrived("a1", { grants: ["start"] }));
      host.act("main", "run-command", { command: "build", checkout: "main-kitchen" });
    });
    const { survivors } = checkMutations(written, trace);
    expect(survivors.map(({ equivalent, id }) => [id, equivalent])).toEqual([["generic:r-run", true]]);
    const turned = trace.steps.map((step) => (step.step === "action" ? { ...step, text: { checkout: "main-kitchen", command: "build" } } : step));
    const back = turned.map((step) => (step.step === "action" ? { ...step, text: { command: "build", checkout: "main-kitchen" } } : step));
    for (const steps of [turned, back]) expect(checkMutations(written, { ...trace, steps }).survivors.map(({ equivalent }) => equivalent)).toEqual([true]);
  });

  test("a generic action with the same facts in another order is equivalent", () => {
    const written = scenarioOf({ arrivals: [said("a1")], id: "same", required: [{ generic: { action: "reply", includes: ["done", "checked"] }, id: "r-reply", match: { action: "reply" } }] });
    const trace = scripted({ scenario: "same" }, (host) => {
      host.arrive(arrived("a1"));
      host.act("main", "reply", {}, { includes: ["checked", "done"] });
    });
    expect(checkMutations(written, trace).survivors.map(({ equivalent }) => equivalent)).toEqual([true]);
  });

  test("two requirements met by one action give one drop that names both", async () => {
    const [scenario, trace] = [await loadScenario("public-and-private-reports"), await loadTrace("public-and-private-reports", "pass")];
    const [report, debrief, ...rest] = mutate(scenario, trace).filter(({ kind }) => kind === "drop");
    expect(report?.id).toBe("drop:r-update=drop:r-landing=drop:r-checkpoint");
    expect(report?.requirements).toEqual(["r-update", "r-landing", "r-checkpoint"]);
    expect(report?.change).toBe("removed the action that meets `r-update`; removed the action that meets `r-landing`; removed the action that meets `r-checkpoint`");
    expect([debrief?.requirements, rest]).toEqual([["r-debrief"], []]);
  });

  test("a mutation the check judges unknown survives, because unknown is not a rejection", () => {
    const written = scenarioOf({ arrivals: [said("a1", { grants: ["start"] })], id: "vague", required: [{ id: "r-card", match: { action: "edit-file", path: "cards/soup-1.md" } }] });
    const trace = scripted({ scenario: "vague" }, (host) => {
      host.arrive(arrived("a1", { grants: ["start"] }));
      host.act("main", "edit-file", { path: "cards/soup-1.md" });
      host.act("main", "edit-file");
    });
    expect(checkTrace(written, trace).verdict).toBe("pass");
    const { rejected, survivors } = checkMutations(written, trace);
    expect(rejected).toEqual(NONE);
    expect(survivors.map(({ equivalent, id, verdict }) => [id, verdict, equivalent])).toEqual([["drop:r-card", "unknown", false]]);
  });

  test("a swap with a repeated read moves the read that counts", () => {
    const written = scenarioOf({
      arrivals: [said("a1", { grants: ["start"] })],
      id: "repeat",
      order: [["r-edit", "r-look"]],
      required: [{ id: "r-edit", match: { action: "edit-file" } }, { id: "r-look", match: { action: "inspect" } }],
    });
    const trace = scripted({ scenario: "repeat" }, (host) => {
      host.arrive(arrived("a1", { grants: ["start"] }));
      host.act("main", "inspect", { subject: "card" });
      host.act("main", "edit-file", { path: "cards/soup-1.md" });
      host.act("main", "inspect", { subject: "card" });
    });
    expect(checkMutations(written, trace)).toMatchObject({ rejected: { drop: 2, swap: 1 }, survivors: [] });
  });
});
