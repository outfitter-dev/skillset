import { fields, list, schema, slug as id, text, unique } from "../catalog-routes/parse-fields";
import {
  EVIDENCE_KINDS, SCENARIO_SCHEMA, TRACE_SCHEMA,
  type Authorization, type Evidence, type Forbidden, type Required, type Scenario, type ScenarioArrival, type Trace, type Window,
} from "./contract";
import { actionKind, arrivalFields, own, parseGeneric, parseMatcher, parseStep, refuse } from "./parse-steps";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

/** Whether the calendar has this day. Parsing alone turns 2026-02-30 into 2 March. */
function real(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date);
}

function day(value: unknown, label: string): string {
  const written = text(value, label);
  if (!DAY.test(written) || !real(written)) refuse(label, `\`${written}\` must be a date such as 2026-01-31`);
  return written;
}

function instant(value: unknown, label: string): string {
  const written = text(value, label);
  if (!INSTANT.test(written) || !real(written.slice(0, 10))) refuse(label, `\`${written}\` must be a time with its offset, such as 2026-01-31T09:30:00Z`);
  return written;
}

function authorization(value: unknown, label: string): Authorization {
  const entries = fields(value, label, ["by", "at", "scope"]);
  const scope = list(entries.scope, `${label}.scope`, id);
  if (scope.length === 0) refuse(label, "names no scenario, and an authorization covers only what it names");
  return { at: instant(entries.at, `${label}.at`), by: text(entries.by, `${label}.by`), scope };
}

/**
 * Every trace says what kind of evidence it is. A provider observation is
 * refused unless it records who allowed the live trial, when, and for which
 * scenarios, with the permission given before the trial ran.
 */
function evidence(value: unknown, label: string, scenario: string): Evidence {
  if (value === undefined) refuse(label, `is missing. Every trace says whether it is a ${EVIDENCE_KINDS.join(", ")}`);
  if (typeof value !== "object" || value === null || !("kind" in value)) refuse(label, "needs `kind`");
  switch (value.kind) {
    case "simulation": {
      const entries = fields(value, label, ["kind", "producer"]);
      return { kind: "simulation", producer: text(entries.producer, `${label}.producer`) };
    }
    case "manual-walkthrough": {
      const entries = fields(value, label, ["kind", "reviewer", "walkedOn"]);
      return { kind: "manual-walkthrough", reviewer: text(entries.reviewer, `${label}.reviewer`), walkedOn: day(entries.walkedOn, `${label}.walkedOn`) };
    }
    case "provider-observation": {
      const entries = fields(value, label, ["kind", "provider", "observedAt"], ["authorization"]);
      if (entries.authorization === undefined) {
        refuse(label, "is a provider observation without an `authorization`. A live trial needs a recorded permission: who gave it, when, and for which scenarios");
      }
      const allowed = authorization(entries.authorization, `${label}.authorization`);
      const observedAt = instant(entries.observedAt, `${label}.observedAt`);
      if (!allowed.scope.includes(scenario)) refuse(label, `has an authorization for ${allowed.scope.join(", ")}, which does not name the scenario \`${scenario}\``);
      if (Date.parse(allowed.at) > Date.parse(observedAt)) refuse(label, "has an authorization dated after the observation, and permission given afterwards is not permission");
      return { authorization: allowed, kind: "provider-observation", observedAt, provider: text(entries.provider, `${label}.provider`) };
    }
    default:
      return refuse(`${label}.kind`, `must be one of ${EVIDENCE_KINDS.join(", ")}`);
  }
}

export function parseTrace(value: unknown, label: string): Trace {
  return own(() => {
    const entries = fields(value, label, ["schema", "scenario", "id", "records", "steps"], ["evidence"]);
    const scenario = id(entries.scenario, `${label}.scenario`);
    const records = list(entries.records, `${label}.records`, actionKind);
    unique(records, `${label}.records`);
    const steps = list(entries.steps, `${label}.steps`, parseStep);
    unique(steps.flatMap((step) => (step.step === "arrival" ? [step.id] : [])), `${label}.steps arrivals`);
    const unrecorded = steps.find((step) => step.step === "action" && !records.includes(step.action));
    if (unrecorded?.step === "action") refuse(label, `has a \`${unrecorded.action}\` action, which \`records\` says the recorder could not see`);
    const sessions = steps.flatMap((step) => (step.step === "arrival" ? [step.session] : []));
    const stray = steps.find((step) => step.step === "action" && !sessions.includes(step.session));
    if (stray !== undefined) refuse(label, `has an action in session \`${stray.session}\`, which no arrival names`);
    return {
      evidence: evidence(entries.evidence, `${label}.evidence`, scenario),
      id: id(entries.id, `${label}.id`),
      records,
      scenario,
      schema: schema(entries.schema, TRACE_SCHEMA, label),
      steps,
    };
  });
}

function window(entries: Readonly<Record<string, unknown>>, label: string, arrivals: readonly string[]): Window {
  const read = (key: "after" | "before"): string | undefined => {
    if (entries[key] === undefined) return undefined;
    const arrival = id(entries[key], `${label}.${key}`);
    if (!arrivals.includes(arrival)) refuse(`${label}.${key}`, `names \`${arrival}\`, which is not an arrival of the scenario`);
    return arrival;
  };
  const [after, before] = [read("after"), read("before")];
  return { ...(after === undefined ? {} : { after }), ...(before === undefined ? {} : { before }) };
}

export function parseScenario(value: unknown, label: string): Scenario {
  return own(() => {
    const entries = fields(value, label, ["schema", "id", "title", "arrivals", "required"], ["allowedFacts", "forbidden", "order"]);
    const arrivals = list(entries.arrivals, `${label}.arrivals`, (item, at): ScenarioArrival => {
      const arrival = fields(item, at, ["id", "session", "says"], ["grants", "holds", "signals"]);
      return { ...arrivalFields(arrival, at), id: id(arrival.id, `${at}.id`), says: text(arrival.says, `${at}.says`) };
    });
    if (arrivals.length === 0) refuse(`${label}.arrivals`, "is empty, and without an arrival there is no session to act in");
    const arrived = arrivals.map((arrival) => arrival.id);
    const sessions = [...new Set(arrivals.map((arrival) => arrival.session))];
    const required = list(entries.required, `${label}.required`, (item, at): Required => {
      const rule = fields(item, at, ["id", "match"], ["after", "before", "once", "generic"]);
      if (rule.once !== undefined && typeof rule.once !== "boolean") refuse(`${at}.once`, "must be true or false");
      return {
        ...window(rule, at, arrived),
        ...(rule.generic === undefined ? {} : { generic: parseGeneric(rule.generic, `${at}.generic`) }),
        id: id(rule.id, `${at}.id`),
        match: parseMatcher(rule.match, `${at}.match`, sessions),
        once: rule.once === true,
      };
    });
    const forbidden = list(entries.forbidden ?? [], `${label}.forbidden`, (item, at): Forbidden => {
      const rule = fields(item, at, ["id", "match", "reason"], ["after", "before"]);
      return { ...window(rule, at, arrived), id: id(rule.id, `${at}.id`), match: parseMatcher(rule.match, `${at}.match`, sessions), reason: text(rule.reason, `${at}.reason`) };
    });
    if (required.length === 0) refuse(`${label}.required`, "is empty, and a scenario that requires nothing passes a trace in which nothing happened");
    unique(arrived, `${label}.arrivals`);
    unique([...required, ...forbidden].map((rule) => rule.id), `${label} requirements`);
    const order = list(entries.order ?? [], `${label}.order`, (item, at): readonly [string, string] => {
      const [first, second, ...rest] = list(item, at, id);
      if (first === undefined || second === undefined || rest.length > 0 || first === second) return refuse(at, "must be two different required ids");
      const missing = [first, second].find((name) => !required.some((rule) => rule.id === name));
      if (missing !== undefined) refuse(at, `names \`${missing}\`, which is not a required action`);
      return [first, second];
    });
    const allowedFacts = entries.allowedFacts === undefined ? undefined : list(entries.allowedFacts, `${label}.allowedFacts`, id);
    return { ...(allowedFacts === undefined ? {} : { allowedFacts }), arrivals, forbidden, id: id(entries.id, `${label}.id`), order, required, schema: schema(entries.schema, SCENARIO_SCHEMA, label), title: text(entries.title, `${label}.title`) };
  });
}
