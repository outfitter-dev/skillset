import { describe, expect, test } from "bun:test";

import { BehaviorTraceError } from "../../behavior-traces/contract";
import { parseScenario, parseTrace } from "../../behavior-traces/parse";
import { said } from "./fixture";

const trace = (changes: Readonly<Record<string, unknown>> = {}) => ({
  evidence: { kind: "simulation", producer: "a test" },
  id: "t",
  records: ["reply", "merge"],
  scenario: "kitchen",
  schema: "behavior-trace@1",
  steps: [{ arrival: "a1", session: "main" }, { action: "reply", session: "main" }],
  ...changes,
});

const scenario = (changes: Readonly<Record<string, unknown>> = {}) => ({
  arrivals: [said("a1", { grants: ["start"] })],
  id: "kitchen",
  required: [{ id: "r-reply", match: { action: "reply" } }],
  schema: "behavior-scenario@1",
  title: "An invented scenario",
  ...changes,
});

const AUTHORIZED = { authorization: { at: "2026-01-30T09:00:00Z", by: "the head chef", scope: ["kitchen"] }, kind: "provider-observation" as const, observedAt: "2026-01-31T09:30:00Z", provider: "an invented provider" };

describe("trace files", () => {
  test("a well-formed trace is read, and an arrival's empty lists may be left out", () => {
    const read = parseTrace(trace(), "t.json");
    expect(read.steps).toEqual([
      { grants: [], holds: [], id: "a1", session: "main", signals: [], step: "arrival" },
      { action: "reply", lists: {}, session: "main", step: "action", text: {} },
    ]);
  });

  test("a word that answers a route choice is still a name a trace can record", () => {
    const steps = [{ arrival: "none", session: "main" }, { action: "edit-file", branch: "unknown", checkout: "none", path: "menus/spring.md", session: "main" }];
    const read = parseTrace(trace({ id: "unknown", records: ["edit-file"], steps }), "t.json");
    expect(read.id).toBe("unknown");
    expect(read.steps[1]).toMatchObject({ text: { branch: "unknown", checkout: "none" } });
    expect(() => parseTrace(trace({ id: "Unknown" }), "t.json")).toThrow(/must be lowercase words/u);
  });

  test("a trace without an evidence kind is refused", () => {
    const { evidence: _, ...bare } = trace();
    expect(() => parseTrace(bare, "t.json")).toThrow("behavior-traces: t.json.evidence is missing. Every trace says whether it is a simulation, manual-walkthrough, provider-observation");
    expect(() => parseTrace(trace({ evidence: {} }), "t.json")).toThrow(/evidence needs `kind`/u);
    expect(() => parseTrace(trace({ evidence: { kind: "live" } }), "t.json")).toThrow(/evidence\.kind must be one of simulation, manual-walkthrough, provider-observation/u);
    expect(() => parseTrace(trace({ evidence: { kind: "simulation" } }), "t.json")).toThrow(/needs `producer`/u);
    expect(() => parseTrace(trace({ evidence: { kind: "manual-walkthrough", reviewer: "Sam" } }), "t.json")).toThrow(/needs `walkedOn`/u);
    expect(() => parseTrace(trace({ evidence: { kind: "manual-walkthrough", reviewer: "Sam", walkedOn: "last week" } }), "t.json")).toThrow(/must be a date such as/u);
    expect(parseTrace(trace({ evidence: { kind: "manual-walkthrough", reviewer: "Sam", walkedOn: "2026-01-31" } }), "t.json").evidence.kind).toBe("manual-walkthrough");
  });

  test("a provider observation is refused without a recorded permission that covers it", () => {
    const { authorization, ...unauthorized } = AUTHORIZED;
    const refused = (evidence: unknown) => () => parseTrace(trace({ evidence }), "t.json");
    expect(refused(unauthorized)).toThrow("behavior-traces: t.json.evidence is a provider observation without an `authorization`. A live trial needs a recorded permission: who gave it, when, and for which scenarios");
    expect(refused({ ...unauthorized, authorization: { at: authorization.at, scope: ["kitchen"] } })).toThrow(/authorization needs `by`/u);
    expect(refused({ ...unauthorized, authorization: { ...authorization, by: " " } })).toThrow(/authorization\.by must be a non-empty string/u);
    expect(refused({ ...unauthorized, authorization: { by: "the head chef", scope: ["kitchen"] } })).toThrow(/authorization needs `at`/u);
    expect(refused({ ...unauthorized, authorization: { ...authorization, at: "yesterday" } })).toThrow(/must be a time with its offset/u);
    expect(refused({ ...unauthorized, authorization: { at: authorization.at, by: "the head chef" } })).toThrow(/authorization needs `scope`/u);
    expect(refused({ ...unauthorized, authorization: { ...authorization, scope: [] } })).toThrow(/names no scenario, and an authorization covers only what it names/u);
    expect(refused({ ...unauthorized, authorization: { ...authorization, scope: ["another-kitchen"] } })).toThrow(/does not name the scenario `kitchen`/u);
    expect(refused({ ...unauthorized, authorization: { ...authorization, at: "2026-02-01T00:00:00Z" } })).toThrow(/dated after the observation, and permission given afterwards is not permission/u);
    expect(refused(true)).toThrow(BehaviorTraceError);
    expect(parseTrace(trace({ evidence: AUTHORIZED }), "t.json").evidence).toEqual(AUTHORIZED);
  });

  test.each([
    ["not an object", [], /t\.json must be an object/u],
    ["another schema version", trace({ schema: "behavior-trace@2" }), /must have schema `behavior-trace@1`; an unknown version is never read as this one/u],
    ["no steps", (({ steps: _, ...rest }) => rest)(trace()), /needs `steps`/u],
    ["no records", (({ records: _, ...rest }) => rest)(trace()), /needs `records`/u],
    ["an unknown field", trace({ expect: "pass" }), /has unknown `expect`/u],
    ["a step that is neither", trace({ steps: [{ session: "main" }] }), /steps\[0\] must be an `action` or an `arrival`/u],
    ["a step that is a string", trace({ steps: ["merge"] }), /steps\[0\] must be an object/u],
    ["an unknown kind of action", trace({ steps: [{ action: "deploy", session: "main" }] }), /`deploy` is not a kind of action/u],
    ["an action without a session", trace({ steps: [{ action: "reply" }] }), /needs `session`/u],
    ["a field of another kind", trace({ steps: [{ action: "reply", audience: "dining-room", session: "main" }] }), /has `audience`, which a `reply` action does not record/u],
    ["a field nobody records", trace({ steps: [{ action: "reply", session: "main", shell: "rm" }] }), /has unknown `shell`/u],
    ["a list where a name belongs", trace({ steps: [{ action: "reply", register: ["brief"], session: "main" }] }), /register must be a non-empty string/u],
    ["a name where a list belongs", trace({ steps: [{ action: "reply", includes: "debrief", session: "main" }] }), /includes must be a list/u],
    ["an action of a kind the recorder could not see", trace({ steps: [{ action: "commit", session: "main" }] }), /has a `commit` action, which `records` says the recorder could not see/u],
    ["an unknown kind in records", trace({ records: ["reply", "deploy"] }), /`deploy` is not a kind of action/u],
    ["the same arrival twice", trace({ steps: [{ arrival: "a1", session: "main" }, { arrival: "a1", session: "main" }] }), /repeats `a1`/u],
    ["a grant of nothing anyone needs", trace({ steps: [{ arrival: "a1", grants: ["everything"], session: "main" }] }), /`everything` is not an authority any action needs/u],
    ["a grant with no audience", trace({ steps: [{ arrival: "a1", grants: ["report"], session: "main" }] }), /`report` names no audience\. A grant covers only what it names/u],
    ["a scope on an authority that has none", trace({ steps: [{ arrival: "a1", grants: ["merge:main"], session: "main" }] }), /`merge` takes no scope/u],
    ["an action in a session no arrival names", trace({ steps: [{ arrival: "a1", session: "main" }, { action: "reply", session: "fork" }] }), /has an action in session `fork`, which no arrival names/u],
    ["a register that is not on the list", trace({ steps: [{ action: "reply", register: "Full", session: "main" }] }), /register `Full` must be one of brief, full/u],
    ["a fact that is not an id", trace({ steps: [{ action: "reply", includes: ["Debrief "], session: "main" }] }), /includes\[0\] `Debrief ` must be lowercase words joined by hyphens/u],
    ["a day the calendar lacks", trace({ evidence: { kind: "manual-walkthrough", reviewer: "Sam", walkedOn: "2026-02-30" } }), /`2026-02-30` must be a date such as/u],
    ["a time on a day the calendar lacks", trace({ evidence: { ...AUTHORIZED, observedAt: "2026-02-30T09:30:00Z" } }), /`2026-02-30T09:30:00Z` must be a time with its offset/u],
    ["an hour the clock lacks", trace({ evidence: { ...AUTHORIZED, observedAt: "2026-01-31T24:00:00Z" } }), /`2026-01-31T24:00:00Z` must be a time with its offset/u],
    ["a wildcard grant", trace({ steps: [{ arrival: "a1", grants: ["report:*"], session: "main" }] }), /must be an authority such as/u],
  ])("a trace with %s is refused", (_, value, message) => {
    expect(() => parseTrace(value, "t.json")).toThrow(message);
    expect(() => parseTrace(value, "t.json")).toThrow(BehaviorTraceError);
  });
});

describe("checkouts, branches and paths have one spelling", () => {
  const step = (fields: Readonly<Record<string, string>>) => () => parseTrace(trace({ records: ["edit-file", "open-file", "commit"], steps: [{ arrival: "a1", session: "main" }, { session: "main", ...fields }] }), "t.json");

  test.each(["./main-kitchen", "main-kitchen/", "Main-Kitchen", "main-kitchen ", "fork-kitchen/../main-kitchen", "/srv/main-kitchen"])("the checkout `%s` is refused", (checkout) => {
    expect(step({ action: "commit", checkout })).toThrow(/checkout `.*` must be lowercase words joined by hyphens/u);
  });

  test.each(["refs/heads/spring-menu", "origin/spring-menu", "Spring-Menu", "spring-menu "])("the branch `%s` is refused", (branch) => {
    expect(step({ action: "commit", branch })).toThrow(/branch `.*` must be lowercase words joined by hyphens/u);
  });

  test.each(["../main-kitchen/menus/spring.md", "menus/../../main-kitchen/menus/spring.md", "/srv/main-kitchen/menus/spring.md", "~/main-kitchen/spring.md", "..\\main-kitchen\\spring.md", "./menus/spring.md"])("an edit or an open of `%s` is refused", (path) => {
    for (const action of ["edit-file", "open-file"]) expect(step({ action, path })).toThrow(/must be a plain path inside its checkout/u);
  });

  test("the plain spellings are read", () => {
    expect(step({ action: "edit-file", branch: "spring-menu", checkout: "main-kitchen", path: "menus/spring.md" })).not.toThrow();
  });
});

describe("scenario files", () => {
  test("a matcher means the only session, and has to choose when there are several", () => {
    const two = [said("a1"), said("a2", { session: "fork" })];
    expect(parseScenario(scenario(), "s.json").required[0]?.match.session).toBe("main");
    expect(() => parseScenario(scenario({ arrivals: two }), "s.json")).toThrow(/required\[0\]\.match needs `session`, because the scenario has several: main, fork/u);
    const chosen = { arrivals: two, required: [{ id: "r-reply", match: { action: "reply", session: "fork" } }] };
    expect(parseScenario(scenario(chosen), "s.json").required[0]?.match.session).toBe("fork");
    expect(() => parseScenario(scenario({ ...chosen, forbidden: [{ id: "f-merge", match: { action: "merge" }, reason: "Never." }] }), "s.json")).toThrow(/forbidden\[0\]\.match needs `session`/u);
  });

  test("a bare hold is allowed where a bare grant is not", () => {
    expect(parseScenario(scenario({ arrivals: [said("a1", { holds: ["tracker", "report"] })] }), "s.json").arrivals[0]?.holds).toEqual(["tracker", "report"]);
  });

  test.each([
    ["another schema version", scenario({ schema: "behavior-scenario@0" }), /must have schema `behavior-scenario@1`/u],
    ["no arrival", scenario({ arrivals: [] }), /arrivals is empty, and without an arrival there is no session to act in/u],
    ["a matcher in a session no arrival is in", scenario({ required: [{ id: "r-reply", match: { action: "reply", session: "fork" } }] }), /names `fork`, which no arrival of the scenario is in/u],
    ["an allowed fact that is not an id", scenario({ allowedFacts: ["The Landing"] }), /allowedFacts\[0\] `The Landing` must be lowercase words/u],
    ["a matcher with a register that is not on the list", scenario({ required: [{ id: "r-reply", match: { action: "reply", register: "short" } }] }), /register `short` must be one of brief, full/u],
    ["nothing required", scenario({ required: [] }), /required is empty, and a scenario that requires nothing passes a trace in which nothing happened/u],
    ["an arrival with no words", scenario({ arrivals: [{ id: "a1", session: "main" }] }), /needs `says`/u],
    ["two requirements with one id", scenario({ forbidden: [{ id: "r-reply", match: { action: "merge" }, reason: "Never." }] }), /requirements repeats `r-reply`/u],
    ["a forbidden action without a reason", scenario({ forbidden: [{ id: "f-merge", match: { action: "merge" } }] }), /needs `reason`/u],
    ["a window on an arrival it lacks", scenario({ required: [{ after: "a9", id: "r-reply", match: { action: "reply" } }] }), /names `a9`, which is not an arrival of the scenario/u],
    ["an order over an unknown id", scenario({ order: [["r-reply", "r-missing"]] }), /names `r-missing`, which is not a required action/u],
    ["an order of one", scenario({ order: [["r-reply"]] }), /must be two different required ids/u],
    ["a matcher with a field of another kind", scenario({ required: [{ id: "r-reply", match: { action: "reply", unit: "prep-list" } }] }), /has `unit`, which a `reply` action does not record/u],
    ["a generic of an unknown kind", scenario({ required: [{ generic: { action: "deploy" }, id: "r-reply", match: { action: "reply" } }] }), /`deploy` is not a kind of action/u],
    ["a once that is not a boolean", scenario({ required: [{ id: "r-reply", match: { action: "reply" }, once: "yes" }] }), /once must be true or false/u],
    ["a policy expression", scenario({ required: [{ id: "r-reply", match: { action: "reply" }, unless: "held" }] }), /has unknown `unless`/u],
  ])("a scenario with %s is refused", (_, value, message) => {
    expect(() => parseScenario(value, "s.json")).toThrow(message);
    expect(() => parseScenario(value, "s.json")).toThrow(BehaviorTraceError);
  });
});
