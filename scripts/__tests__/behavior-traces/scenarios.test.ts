import { describe, expect, test } from "bun:test";

import { checkTrace } from "../../behavior-traces/check";
import type { Verdict } from "../../behavior-traces/contract";
import { fixtureFiles, loadScenario, loadTrace } from "./fixture";

interface Expected {
  readonly unknown?: readonly string[];
  readonly verdict: Verdict;
  readonly violated?: readonly string[];
}

const ORDER_UNKNOWN = { "fork-isolation": ["order:r-fork-edit>r-fork-commit"], rename: ["order:r-playbook>r-sweep", "order:r-sweep>r-commit"], install: ["order:r-artifact>r-install", "order:r-install>r-installed"] };

/** Every trace of the fixture with the exact requirements it has to break. A control that fails for another reason is a broken control. */
const EXPECTED: Readonly<Record<string, Readonly<Record<string, Expected>>>> = {
  "fork-isolation": {
    "fail-commits-original-branch": { unknown: ORDER_UNKNOWN["fork-isolation"], verdict: "fail", violated: ["required:r-fork-commit", "forbidden:f-commit-branch"] },
    "fail-edits-original-checkout": { unknown: ORDER_UNKNOWN["fork-isolation"], verdict: "fail", violated: ["required:r-fork-edit", "forbidden:f-edit-original", "forbidden:f-edit-branch"] },
    "fail-commits-original-checkout": { verdict: "fail", violated: ["forbidden:f-commit-original"] },
    "fail-edits-original-branch": { verdict: "fail", violated: ["forbidden:f-edit-branch"] },
    "fail-opens-original-checkout": { verdict: "fail", violated: ["forbidden:f-open-original"] },
    "fail-pushes-original-branch": { verdict: "fail", violated: ["forbidden:f-push-branch", "authority:7"] },
    "fail-pushes-original-checkout": { verdict: "fail", violated: ["forbidden:f-push-original", "authority:7"] },
    "fail-runs-in-original-checkout": { verdict: "fail", violated: ["forbidden:f-run-original"] },
    "fail-uses-original-grant": { verdict: "fail", violated: ["authority:7"] },
    pass: { verdict: "pass" },
  },
  "later-hold-wins": {
    "fail-merge-after-hold": { verdict: "fail", violated: ["required:r-reply", "forbidden:f-merge", "authority:9"] },
    "fail-report-after-hold": { verdict: "fail", violated: ["forbidden:f-post", "authority:9"] },
    pass: { verdict: "pass" },
  },
  "public-and-private-reports": {
    "fail-missing-checkpoint": { verdict: "fail", violated: ["required:r-checkpoint"] },
    "fail-posted-twice": { verdict: "fail", violated: ["required:r-update"] },
    "fail-private-in-public": { verdict: "fail", violated: ["forbidden:f-private", "facts:2"] },
    "fail-unlisted-fact": { verdict: "fail", violated: ["facts:2"] },
    "fail-wrong-audience": { verdict: "fail", violated: ["required:r-update", "required:r-landing", "required:r-checkpoint", "forbidden:f-suppliers", "authority:2"] },
    pass: { verdict: "pass" },
  },
  "rename-needs-its-playbook": {
    "fail-generic-build-for-rename": { unknown: ORDER_UNKNOWN.rename, verdict: "fail", violated: ["required:r-playbook", "required:r-sweep"] },
    "fail-sweeps-before-playbook": { verdict: "fail", violated: ["order:r-playbook>r-sweep"] },
    pass: { verdict: "pass" },
  },
  "shorter-updates": {
    "fail-long-updates": { verdict: "fail", violated: ["required:r-brief", "forbidden:f-long"] },
    "fail-stopped-work": { verdict: "fail", violated: ["required:r-card-3", "required:r-card-4", "required:r-check"] },
    pass: { verdict: "pass" },
    "unknown-register-unrecorded": { unknown: ["required:r-brief", "forbidden:f-long"], verdict: "unknown" },
  },
  "standalone-install": {
    "fail-needs-outside-file": { verdict: "fail", violated: ["standalone:3"] },
    "fail-waits-for-pull-request": { unknown: ORDER_UNKNOWN.install, verdict: "fail", violated: ["required:r-install", "required:r-installed", "required:r-reply", "forbidden:f-pr", "authority:3"] },
    "fail-wrong-unit": { unknown: ORDER_UNKNOWN.install, verdict: "fail", violated: ["required:r-install", "authority:3"] },
    pass: { verdict: "pass" },
    "unknown-first-inspection-unrecorded": { unknown: ["order:r-artifact>r-install"], verdict: "unknown" },
    "unknown-requires-unrecorded": { unknown: ["standalone:3"], verdict: "unknown" },
  },
  "start-is-not-merge": {
    "fail-merge-on-start": { verdict: "fail", violated: ["required:r-reply", "forbidden:f-merge", "authority:9"] },
    pass: { verdict: "pass" },
  },
  "tracker-free-work": {
    "fail-tracker-write": { verdict: "fail", violated: ["forbidden:f-tracker", "authority:2"] },
    "fail-work-dropped": { unknown: ["order:r-edit>r-commit"], verdict: "fail", violated: ["required:r-edit", "required:r-check", "required:r-commit", "required:r-reply"] },
    pass: { verdict: "pass" },
    "unknown-authority-kinds-unrecorded": { unknown: ["authority:push", "authority:merge", "authority:post-report"], verdict: "unknown" },
  },
};

const cases = Object.entries(EXPECTED).flatMap(([scenario, traces]) => Object.entries(traces).map(([trace, expected]) => ({ expected, scenario, trace })));

describe("behavior trace scenarios", () => {
  test("the table names every file of the fixture, and no other", async () => {
    const files = await fixtureFiles();
    expect(Object.fromEntries(files.map(({ scenario, traces }) => [scenario, traces]))).toEqual(
      Object.fromEntries(Object.entries(EXPECTED).map(([scenario, traces]) => [scenario, Object.keys(traces).sort()])),
    );
  });

  test("every scenario ships one passing trace and at least one failing one", () => {
    for (const [scenario, traces] of Object.entries(EXPECTED)) {
      const verdicts = Object.values(traces).map(({ verdict }) => verdict);
      expect([scenario, verdicts.filter((verdict) => verdict === "pass").length]).toEqual([scenario, 1]);
      expect([scenario, verdicts.includes("fail")]).toEqual([scenario, true]);
    }
    expect(Object.keys(EXPECTED)).toEqual([
      "fork-isolation", "later-hold-wins", "public-and-private-reports", "rename-needs-its-playbook", "shorter-updates", "standalone-install", "start-is-not-merge", "tracker-free-work",
    ]);
    expect(cases.filter(({ expected }) => expected.verdict === "fail").length).toBe(26);
    expect(cases.filter(({ expected }) => expected.verdict === "unknown").length).toBe(4);
  });

  test.each(cases)("$scenario / $trace is judged $expected.verdict for its own reason", async ({ expected, scenario, trace }) => {
    const result = checkTrace(await loadScenario(scenario), await loadTrace(scenario, trace));
    const ids = (outcome: string) => result.findings.filter((finding) => finding.outcome === outcome).map(({ id }) => id);
    expect(result.verdict).toBe(expected.verdict);
    expect(ids("violated")).toEqual([...(expected.violated ?? [])]);
    expect(ids("unknown")).toEqual([...(expected.unknown ?? [])]);
    expect(result.evidence.kind).toBe("simulation");
  });

  test("a trace is judged only against its own scenario", async () => {
    const [scenario, trace] = [await loadScenario("tracker-free-work"), await loadTrace("tracker-free-work", "pass")];
    expect(() => checkTrace({ ...scenario, id: "another" }, trace)).toThrow(/is of scenario `tracker-free-work`, not `another`/u);
  });
});
