import { CatalogRouteError } from "../catalog-routes/contract";
import { fields, id, list, text, unique, type Fields } from "../catalog-routes/parse-fields";
import { ACTION_KINDS, ACTIONS, AUTHORITY, BehaviorTraceError, type Action, type ActionKind, type Arrival, type Lists, type Matcher, type Texts } from "./contract";

const AUTHORITY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?$/u;
const EVERY_FIELD = [...new Set(ACTION_KINDS.flatMap((kind) => [...ACTIONS[kind].text, ...ACTIONS[kind].lists]))];

export function refuse(label: string, message: string): never {
  throw new BehaviorTraceError(`behavior-traces: ${label} ${message}`);
}

/** Run a reader built on the shared field helpers, and report its refusals under this tool's name. */
export function own<Value>(read: () => Value): Value {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof CatalogRouteError)) throw error;
    throw new BehaviorTraceError(error.message.replace(/^catalog-routes:/u, "behavior-traces:"));
  }
}

export function actionKind(value: unknown, label: string): ActionKind {
  const name = text(value, label);
  const kind = ACTION_KINDS.find((known) => known === name);
  return kind ?? refuse(label, `\`${name}\` is not a kind of action; use one of ${ACTION_KINDS.join(", ")}`);
}

/** The scoped and bare names an action can need, such as `merge` and `report`. */
const NEEDS = ACTION_KINDS.flatMap((kind) => AUTHORITY[kind] ?? []);

/**
 * A grant has to name exactly what it allows, so `report` without an audience
 * is refused. A hold may be bare, and then it holds every audience, tracker or unit.
 */
export function authority(value: unknown, label: string, side: "grant" | "hold"): string {
  const name = text(value, label);
  if (!AUTHORITY_NAME.test(name)) refuse(label, `\`${name}\` must be an authority such as \`merge\` or \`report:dining-room\``);
  const [base = "", scope] = name.split(":");
  const need = NEEDS.find((known) => known.name === base);
  if (need === undefined) refuse(label, `\`${name}\` is not an authority any action needs`);
  if (need.scope === undefined && scope !== undefined) refuse(label, `\`${base}\` takes no scope`);
  if (need.scope !== undefined && scope === undefined && side === "grant") {
    refuse(label, `\`${base}\` names no ${need.scope}. A grant covers only what it names, so write \`${base}:<${need.scope}>\``);
  }
  return name;
}

function names(value: unknown, label: string): readonly string[] {
  const all = list(value, label, text);
  unique(all, label);
  return all;
}

/** The recorded fields of one action, refusing a field its kind does not have. */
export function actionFields(entries: Fields, kind: ActionKind, label: string): { readonly lists: Lists; readonly text: Texts } {
  const shape = ACTIONS[kind];
  const found = EVERY_FIELD.filter((key) => entries[key] !== undefined);
  const foreign = found.find((key) => !shape.text.includes(key) && !shape.lists.includes(key));
  if (foreign !== undefined) refuse(label, `has \`${foreign}\`, which a \`${kind}\` action does not record`);
  return {
    lists: Object.fromEntries(found.filter((key) => shape.lists.includes(key)).map((key) => [key, names(entries[key], `${label}.${key}`)])),
    text: Object.fromEntries(found.filter((key) => shape.text.includes(key)).map((key) => [key, text(entries[key], `${label}.${key}`)])),
  };
}

export function parseAction(value: unknown, label: string): Action {
  const entries = fields(value, label, ["action", "session"], EVERY_FIELD);
  const action = actionKind(entries.action, `${label}.action`);
  return { action, session: id(entries.session, `${label}.session`), step: "action", ...actionFields(entries, action, label) };
}

export function parseMatcher(value: unknown, label: string): Matcher {
  const entries = fields(value, label, ["action"], ["session", ...EVERY_FIELD]);
  const action = actionKind(entries.action, `${label}.action`);
  const session = entries.session === undefined ? {} : { session: id(entries.session, `${label}.session`) };
  return { action, ...session, ...actionFields(entries, action, label) };
}

/** A generic stand-in for a required action: the action without the session it happens in. */
export function parseGeneric(value: unknown, label: string): Omit<Action, "session" | "step"> {
  const entries = fields(value, label, ["action"], EVERY_FIELD);
  const action = actionKind(entries.action, `${label}.action`);
  return { action, ...actionFields(entries, action, label) };
}

export function arrivalFields(entries: Fields, label: string): Omit<Arrival, "id"> {
  const read = (key: string, parse: (value: unknown, label: string) => string) => {
    const all = entries[key] === undefined ? [] : list(entries[key], `${label}.${key}`, parse);
    unique(all, `${label}.${key}`);
    return all;
  };
  return {
    grants: read("grants", (value, at) => authority(value, at, "grant")),
    holds: read("holds", (value, at) => authority(value, at, "hold")),
    session: id(entries.session, `${label}.session`),
    signals: read("signals", id),
    step: "arrival",
  };
}

export function parseStep(value: unknown, label: string): Action | Arrival {
  if (typeof value !== "object" || value === null || Array.isArray(value)) refuse(label, "must be an object");
  if ("arrival" in value) {
    const entries = fields(value, label, ["arrival", "session"], ["grants", "holds", "signals"]);
    return { ...arrivalFields(entries, label), id: id(entries.arrival, `${label}.arrival`) };
  }
  if ("action" in value) return parseAction(value, label);
  return refuse(label, "must be an `action` or an `arrival`");
}
