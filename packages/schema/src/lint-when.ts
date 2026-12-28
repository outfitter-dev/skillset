import { lintFacts } from "./lint-facts";
import type { LintFactId, LintHeading, LintObservation, LintPhase, LintScope } from "./lint-facts";
import { checkKeys, isPolicyRecord, LintPolicyError } from "./lint-policy";

/** How a number is compared with a limit: over, at least, under, at most, equal, and not equal. */
export const LINT_COMPARISONS = ["gt", "gte", "lt", "lte", "eq", "ne"] as const;
type Comparison = (typeof LINT_COMPARISONS)[number];

/** The most a `when` can hold. `depth` counts the condition itself, so a bare test has depth 1. */
export const LINT_WHEN_LIMITS = { depth: 4, headingCharacters: 200, nodes: 16 } as const;

/** A number, or `max` for the rule's limit, which a policy can set. */
type Limit = number | "max";

export const LINT_HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

type Key = Comparison | "all" | "any" | "equals" | "fact" | "heading" | "level" | "not" | "phase" | "present" | "property";

/** A mapping with the keys of `Shape`, and no other key a condition can have. */
type Only<Shape> = Readonly<Shape> & { readonly [Other in Exclude<Key, keyof Shape>]?: never };

/**
 * Compare one numeric fact of the subject with a number, using exactly one
 * operator. Only `gt` can read `max`, because a limit is the most a value can be.
 */
type LintComparison = {
  [Operator in Comparison]: Only<{ fact: string; phase?: LintPhase } & Record<Operator, Operator extends "gt" ? Limit : number>>;
}[Comparison];

/** Test one text fact of the subject: that it equals a text exactly, or that it exists. */
type LintPropertyTest =
  | Only<{ equals: string; phase?: LintPhase; property: string }>
  | Only<{ phase?: LintPhase; present: boolean; property: string }>;

/** Match a heading of the body by its exact text, at one level or at any. */
type LintHeadingTest = Only<{ heading: string; level?: (typeof LINT_HEADING_LEVELS)[number]; phase?: LintPhase }>;

export type LintWhenLeaf = LintComparison | LintHeadingTest | LintPropertyTest;

/**
 * What a rule reports, as data: tests of declared facts, joined by `all`, `any`
 * and `not`. Nothing in it is run, matched as a pattern, or read from a path.
 */
export type LintWhen =
  | LintWhenLeaf
  | Only<{ all: readonly [LintWhen, ...LintWhen[]] }>
  | Only<{ any: readonly [LintWhen, ...LintWhen[]] }>
  | Only<{ not: LintWhen }>;

type Subject = LintScope;
type Kind = "headings" | "number" | "text";

const KEYS = ["all", "any", "not", "fact", "property", "heading"] as const;
const SYMBOLS: Readonly<Record<Comparison, string>> = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=", ne: "!=" };
const TESTS: Readonly<Record<Comparison, (value: number, limit: number) => boolean>> = {
  eq: (value, limit) => value === limit,
  gt: (value, limit) => value > limit,
  gte: (value, limit) => value >= limit,
  lt: (value, limit) => value < limit,
  lte: (value, limit) => value <= limit,
  ne: (value, limit) => value !== limit,
};

const kindOf = (id: LintFactId): Kind => {
  const { unit } = lintFacts[id];
  return unit === "text" || unit === "headings" ? unit : "number";
};

/** The facts of one kind that a subject has, by the name after its scope. */
export const lintFactNames = (subject: Subject, kind: Kind): readonly string[] =>
  (Object.keys(lintFacts) as LintFactId[]).flatMap((id) =>
    id.startsWith(`${subject}/`) && kindOf(id) === kind ? [id.slice(subject.length + 1)] : []
  );

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Text as facts hold it: a blank value is absent, and no value has space around it. */
export const isFactText = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.trim() === value;

const isLeaf = (when: LintWhen): when is LintWhenLeaf => when.all === undefined && when.any === undefined && when.not === undefined;

/** Every test in a condition, in the order written. */
export const lintWhenLeaves = (when: LintWhen): readonly LintWhenLeaf[] => {
  if (when.all !== undefined) return when.all.flatMap(lintWhenLeaves);
  if (when.any !== undefined) return when.any.flatMap(lintWhenLeaves);
  return when.not === undefined ? [when] : lintWhenLeaves(when.not);
};

/** The operator and limit of a comparison. A checked one has exactly one. */
export const comparisonOf = (leaf: LintComparison): { readonly limit: Limit; readonly operator: Comparison } => {
  const operator = LINT_COMPARISONS.find((candidate) => leaf[candidate] !== undefined);
  const limit = operator === undefined ? undefined : leaf[operator];
  if (operator === undefined || limit === undefined) throw new TypeError(`no comparison for ${leaf.fact}`);
  return { limit, operator };
};

/** The fact a test reads, and in which phase. A checked test always names its phase. */
export const lintWhenInput = (subject: Subject, leaf: LintWhenLeaf): { readonly id: LintFactId; readonly kind: Kind; readonly name: string; readonly phase: LintPhase } => {
  const [kind, name]: [Kind, string] = leaf.fact !== undefined ? ["number", leaf.fact] : leaf.property !== undefined ? ["text", leaf.property] : ["headings", "headings"];
  const id = `${subject}/${name}` as LintFactId;
  return { id, kind, name, phase: leaf.phase ?? lintFacts[id].phases[0] };
};

/** Whether any comparison reads the rule's `max`, so that a policy can tune it. */
export const usesMax = (when: LintWhen): boolean =>
  lintWhenLeaves(when).some((leaf) => leaf.fact !== undefined && comparisonOf(leaf).limit === "max");

const parseName = (value: unknown, where: string, subject: Subject, kind: Kind, wrong: string): string => {
  const known = lintFactNames(subject, kind);
  if (typeof value !== "string") throw new LintPolicyError(`${where} must be the name of a ${subject} fact${known.length === 0 ? "" : `; expected ${known.join(", ")}`}`);
  if (known.includes(value)) return value;
  if (Object.hasOwn(lintFacts, `${subject}/${value}`)) throw new LintPolicyError(`${where} is ${value}, which is ${wrong}`);
  const expected = known.length === 0 ? `a ${subject} has none` : `expected ${known.join(", ")}`;
  throw new LintPolicyError(`${where} names ${JSON.stringify(value)}, which a ${subject} does not have; ${expected}`);
};

/** The phase a test reads, filled in when the fact has one, so that two ways to write a test are equal. */
const parsePhase = (value: unknown, where: string, id: LintFactId): { readonly phase: LintPhase } => {
  const { phases } = lintFacts[id];
  const known = phases.find((phase) => phase === value);
  if (known !== undefined) return { phase: known };
  if (value !== undefined) throw new LintPolicyError(`${where}.phase must be ${phases.join(" or ")}`);
  if (phases.length > 1) throw new LintPolicyError(`${where} must give a phase, ${phases.join(" or ")}, because ${id.split("/")[1]} is measured in both`);
  return { phase: phases[0] };
};

const parseLeaf = (value: Record<string, unknown>, where: string, subject: Subject, negated: boolean): LintWhenLeaf => {
  if ("fact" in value) {
    const leaf = checkKeys(value, where, ["fact", "phase", ...LINT_COMPARISONS]);
    const fact = parseName(leaf.fact, `${where}.fact`, subject, "number", "not a number; test it with property or heading");
    const operators = LINT_COMPARISONS.filter((operator) => leaf[operator] !== undefined);
    const [operator] = operators;
    if (operator === undefined || operators.length > 1) throw new LintPolicyError(`${where} must compare with exactly one of ${LINT_COMPARISONS.join(", ")}`);
    const limit = leaf[operator];
    if (limit !== "max" && !isCount(limit)) throw new LintPolicyError(`${where}.${operator} must be a nonnegative integer${operator === "gt" ? ", or max for the rule's limit" : ""}`);
    // A report says a value is over its limit, so no other comparison can read the limit.
    if (limit === "max" && operator !== "gt") throw new LintPolicyError(`${where}.${operator} cannot be max, which is the most a value can be; compare with gt, or give a number`);
    if (limit === "max" && negated) throw new LintPolicyError(`${where}.${operator} cannot be max below a not, which would report the values within the limit; for the least a value can be, compare with lt and a number`);
    return { fact, ...parsePhase(leaf.phase, where, `${subject}/${fact}` as LintFactId), [operator]: limit } as LintComparison;
  }
  if ("property" in value) {
    const { equals, phase, present, property } = checkKeys(value, where, ["property", "phase", "equals", "present"]);
    const name = parseName(property, `${where}.property`, subject, "text", "not text; compare it as a fact");
    const at = parsePhase(phase, where, `${subject}/${name}` as LintFactId);
    if ((equals === undefined) === (present === undefined)) throw new LintPolicyError(`${where} must have exactly one of equals, present`);
    if (present !== undefined) {
      if (typeof present !== "boolean") throw new LintPolicyError(`${where}.present must be true or false`);
      return { ...at, present, property: name };
    }
    if (!isFactText(equals)) throw new LintPolicyError(`${where}.equals must be nonblank text with no space around it`);
    return { equals, ...at, property: name };
  }
  const { heading, level, phase } = checkKeys(value, where, ["heading", "level", "phase"]);
  if (lintFactNames(subject, "headings").length === 0) throw new LintPolicyError(`${where} selects a heading, and a ${subject} has no Markdown body`);
  if (!isFactText(heading) || /[\r\n]/u.test(heading) || [...heading].length > LINT_WHEN_LIMITS.headingCharacters) {
    throw new LintPolicyError(`${where}.heading must be the heading's exact text: one line of at most ${LINT_WHEN_LIMITS.headingCharacters} characters, with no space around it`);
  }
  const known = LINT_HEADING_LEVELS.find((candidate) => candidate === level);
  if (level !== undefined && known === undefined) throw new LintPolicyError(`${where}.level must be 1 to 6`);
  return { heading, ...(known === undefined ? {} : { level: known }), ...parsePhase(phase, where, `${subject}/headings` as LintFactId) };
};

/**
 * Check a `when` from YAML or JSON. Only the keys listed here are read, so a
 * script, a pattern or a path has nowhere to go, and is an error. The result
 * has every phase filled in and no list of one, so that conditions which mean
 * the same compare as equal however they are written.
 */
export const parseLintWhen = (input: unknown, where: string, subject: Subject): LintWhen => {
  let nodes = 0;
  const parse = (value: unknown, at: string, depth: number, negated: boolean): LintWhen => {
    const expected = `exactly one of ${KEYS.join(", ")}`;
    if (!isPolicyRecord(value)) throw new LintPolicyError(`${at} must be a mapping with ${expected}`);
    nodes += 1;
    if (nodes > LINT_WHEN_LIMITS.nodes) throw new LintPolicyError(`${where} has more than ${LINT_WHEN_LIMITS.nodes} parts, counting each all, any and not; split the rule`);
    if (depth > LINT_WHEN_LIMITS.depth) throw new LintPolicyError(`${at} is nested more than ${LINT_WHEN_LIMITS.depth} deep; split the rule`);
    const kinds = KEYS.filter((key) => Object.hasOwn(value, key));
    const [kind] = kinds;
    if (kind === undefined || kinds.length > 1) throw new LintPolicyError(`${at} must have ${expected}; it has ${Object.keys(value).map((key) => JSON.stringify(key)).join(", ") || "no key"}`);
    if (kind === "not") return { not: parse(checkKeys(value, at, ["not"]).not, `${at}.not`, depth + 1, true) };
    if (kind !== "all" && kind !== "any") return parseLeaf(value, at, subject, negated);
    const list = checkKeys(value, at, [kind])[kind];
    const [first, ...rest] = Array.isArray(list) ? list.map((item: unknown, index) => parse(item, `${at}.${kind}[${index}]`, depth + 1, negated)) : [];
    if (first === undefined) throw new LintPolicyError(`${at}.${kind} must be a list of at least one condition`);
    if (rest.length === 0) return first;
    return kind === "all" ? { all: [first, ...rest] } : { any: [first, ...rest] };
  };
  return parse(input, where, 1, false);
};

/** A condition in words, such as `bodyCharacters (rendered) > max and not heading "Usage"`. */
export const describeLintWhen = (when: LintWhen): string => {
  const inner = (part: LintWhen) => isLeaf(part) || part.not !== undefined ? describeLintWhen(part) : `(${describeLintWhen(part)})`;
  if (when.all !== undefined) return when.all.map(inner).join(" and ");
  if (when.any !== undefined) return when.any.map(inner).join(" or ");
  if (when.not !== undefined) return `not ${inner(when.not)}`;
  const phase = when.phase === undefined ? "" : ` (${when.phase})`;
  if (when.fact !== undefined) {
    const { limit, operator } = comparisonOf(when);
    return `${when.fact}${phase} ${SYMBOLS[operator]} ${limit}`;
  }
  if (when.property !== undefined) {
    const test = when.present === undefined ? `= ${JSON.stringify(when.equals)}` : `is ${when.present ? "" : "not "}set`;
    return `${when.property}${phase} ${test}`;
  }
  return `heading ${JSON.stringify(when.heading)}${when.level === undefined ? "" : ` at level ${when.level}`}${phase}`;
};

type Value = LintHeading | number | string;

/** One value a test can read, and whatever the caller wants back when it matches. */
interface LintReading<Source> {
  readonly observation: LintObservation<number | string | readonly LintHeading[]>;
  readonly source: Source;
}

/** One value that made a test true. */
export interface LintWhenMatch<Source> {
  readonly leaf: LintWhenLeaf;
  readonly source: Source;
  readonly value: Value;
}

/**
 * `true` reports the unit and `false` passes it. `absent` means the answer
 * rests on a value that does not exist, and `unavailable` on one that could
 * not be read. Neither is a pass or a finding.
 */
type LintWhenResult<Source> = LintWhenTrue<Source> | LintWhenUnsettled | { readonly state: "false" };

interface LintWhenUnsettled {
  readonly reason: string;
  readonly state: "absent" | "unavailable";
}

interface LintWhenTrue<Source> {
  /** The value a higher `max` has to reach before the unit passes. A condition that no `max` can turn has none. */
  readonly limit?: LintWhenMatch<Source>;
  readonly matches: readonly LintWhenMatch<Source>[];
  readonly state: "true";
  /** Why the unit may not pass at `limit`: the answer there rests on a value that is not there. */
  readonly unsettled?: LintWhenUnsettled;
}

const matchesIn = (leaf: LintWhenLeaf, max: number | undefined, value: number | string | readonly LintHeading[]): readonly Value[] => {
  if (leaf.fact !== undefined) {
    const { limit, operator } = comparisonOf(leaf);
    const against = limit === "max" ? max : limit;
    if (against === undefined) throw new TypeError(`${leaf.fact} is compared with max, and the rule has none`);
    return typeof value === "number" && TESTS[operator](value, against) ? [value] : [];
  }
  if (leaf.property !== undefined) return typeof value === "string" && (leaf.present === true || value === leaf.equals) ? [value] : [];
  return typeof value === "string" || typeof value === "number"
    ? []
    : value.filter(({ level, text }) => text === leaf.heading && (leaf.level === undefined || leaf.level === level));
};

const judgeLeaf = <Source>(leaf: LintWhenLeaf, max: number | undefined, readings: readonly LintReading<Source>[]): LintWhenResult<Source> => {
  const matches: LintWhenMatch<Source>[] = [];
  const reasons: { absent?: string; unavailable?: string } = {};
  let observed = false;
  for (const { observation, source } of readings) {
    if (observation.state !== "observed") {
      reasons[observation.state] ??= observation.reason;
      continue;
    }
    observed = true;
    matches.push(...matchesIn(leaf, max, observation.value).map((value) => ({ leaf, source, value })));
  }
  const unknown = reasons.unavailable === undefined ? undefined : { reason: reasons.unavailable, state: "unavailable" } as const;
  if (leaf.present !== undefined) {
    // Presence asks whether the value exists, so a value that does not is an answer.
    if (!observed && unknown !== undefined) return unknown;
    return observed === leaf.present ? { matches, state: "true" } : { state: "false" };
  }
  if (matches.length > 0) {
    const limit = leaf.fact !== undefined && comparisonOf(leaf).limit === "max" ? farthest(matches, "largest") : undefined;
    return { ...(limit === undefined ? {} : { limit, ...(unknown === undefined ? {} : { unsettled: unknown }) }), matches, state: "true" };
  }
  if (unknown !== undefined) return unknown;
  return observed ? { state: "false" } : { reason: reasons.absent ?? "nothing measures it", state: "absent" };
};

/**
 * Judge a condition for one unit. `read` gives every value a test can read: a
 * skill has one body for each rendered file, so a test holds when any of them
 * holds it. `all` is false as soon as one part is, and `any` true as soon as one
 * is, whatever else is unknown. Otherwise a value that could not be read wins
 * over one that does not exist, and `not` keeps both as they are.
 */
export const evaluateLintWhen = <Source>(
  when: LintWhen,
  max: number | undefined,
  read: (leaf: LintWhenLeaf) => readonly LintReading<Source>[]
): LintWhenResult<Source> => {
  if (isLeaf(when)) return judgeLeaf(when, max, read(when));
  if (when.not !== undefined) {
    const inner = evaluateLintWhen(when.not, max, read);
    if (inner.state === "true") return { state: "false" };
    return inner.state === "false" ? { matches: [], state: "true" } : inner;
  }
  const results = (when.all ?? when.any).map((part) => evaluateLintWhen(part, max, read));
  const held = results.flatMap((result) => result.state === "true" ? [result] : []);
  const unsettled = results.flatMap((result) => result.state === "absent" || result.state === "unavailable" ? [result] : []);
  const open = unsettled.find(({ state }) => state === "unavailable") ?? unsettled[0];
  if (when.all === undefined) return held.length > 0 ? heldByAny(held, open) : open ?? { state: "false" };
  return results.some(({ state }) => state === "false") ? { state: "false" } : open ?? heldByAll(held);
};

/** One part of `any` that no limit can turn, or that is not settled, leaves the whole of it so. */
const heldByAny = <Source>(held: readonly LintWhenTrue<Source>[], open: LintWhenUnsettled | undefined): LintWhenTrue<Source> => {
  const limits = held.flatMap(({ limit }) => limit ?? []);
  const limit = limits.length < held.length ? undefined : farthest(limits, "largest");
  return heldAt(held, limit, held.find(({ unsettled }) => unsettled !== undefined)?.unsettled ?? open);
};

/** The first part of `all` to pass settles it, whatever the others rest on. */
const heldByAll = <Source>(held: readonly LintWhenTrue<Source>[]): LintWhenTrue<Source> => {
  const limit = farthest(held.flatMap((part) => part.limit ?? []), "smallest");
  const first = held.filter((part) => limit !== undefined && part.limit?.value === limit.value);
  return heldAt(held, limit, first.every(({ unsettled }) => unsettled !== undefined) ? first[0]?.unsettled : undefined);
};

const heldAt = <Source>(
  held: readonly LintWhenTrue<Source>[],
  limit: LintWhenMatch<Source> | undefined,
  unsettled: LintWhenUnsettled | undefined
): LintWhenTrue<Source> => ({
  ...(limit === undefined ? {} : { limit, ...(unsettled === undefined ? {} : { unsettled }) }),
  matches: held.flatMap(({ matches }) => matches),
  state: "true",
});

const farthest = <Source>(matches: readonly LintWhenMatch<Source>[], which: "largest" | "smallest"): LintWhenMatch<Source> | undefined =>
  matches.toSorted((left, right) => (Number(left.value) - Number(right.value)) * (which === "smallest" ? 1 : -1))[0];
