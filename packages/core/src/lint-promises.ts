import {
  inactiveReason,
  originChain,
  packageRules,
  possibleSettings,
  ruleIdsFor,
  settingFor,
  type PackagedLintRule,
  type ResolvedLintPolicy,
} from "@skillset/lint";
import {
  countRules,
  evaluateLintWhen,
  isOverLimit,
  lintFacts,
  lintWhenInput,
  lintWhenLeaves,
  type LintFactId,
  type LintHeading,
  type LintPackageExample,
  type LintPhase,
  type LintPolicyOrigin,
  type LintPromiseConflict,
  type LintPromiseOutcome,
  type LintPromiseUnknown,
  type LintPromiseWitness,
  type LintRuleId,
  type LintRuleSetting,
} from "@skillset/schema";

import { countCharacters, countLines } from "./lint-facts";
import { markdownHeadings } from "./markdown-headings";

type Value = number | string | readonly LintHeading[] | null;
/** The one value an example gives for a fact in a phase, or why it gives none that can be used. */
type Reading = { readonly reason: string } | { readonly value: Value };
type Given = ReadonlyMap<string, Reading>;

/** What a rule does with an example under one setting. */
type Verdict =
  | { readonly message: string; readonly state: "finding"; readonly witness: readonly LintPromiseWitness[] }
  | { readonly reason: string; readonly state: "unknown" }
  | { readonly state: "pass" };

/**
 * Judge every example that promises to satisfy the whole policy by every rule
 * the policy has on for that kind of unit, the example's own rule included.
 * `label` names the policy in the result. An example whose own rule is off
 * everywhere in this policy is left out, because the policy doesn't use it.
 *
 * Without a path, a rule that an override could set differently is a conflict
 * only when it reports the example under every setting it could have.
 */
export function judgeLintPromises(policy: ResolvedLintPolicy, label: string): readonly LintPromiseOutcome[] {
  return [...packageRules(policy).values()].flatMap((rule) =>
    rule.examples.flatMap((example, index) => {
      if (example.promise === undefined || active(rule.id, settingsOf(policy, rule.id, example.path)).length === 0) return [];
      return [judgeOne(policy, label, rule, example, index)];
    })
  );
}

/**
 * The rules of a policy that report an example, and those that can't tell
 * because the example leaves out a value they read. An example without a path
 * is judged as one that no override names. A rule that reports it only where
 * an override applies can't tell either.
 */
export function rulesReporting(policy: ResolvedLintPolicy, subject: PackagedLintRule["subject"], example: LintPackageExample): {
  readonly found: readonly LintRuleId[];
  /** Those of the unknown ones that report it under some setting an override gives. */
  readonly scoped: readonly LintRuleId[];
  readonly unknown: readonly { readonly reason: string; readonly ruleId: LintRuleId }[];
} {
  const given = valuesOf(subject, example);
  const found: LintRuleId[] = [];
  const scoped: LintRuleId[] = [];
  const unknown: { readonly reason: string; readonly ruleId: LintRuleId }[] = [];
  for (const ruleId of ruleIdsFor(policy, subject)) {
    const judge = judgeOf(policy, ruleId, given);
    if (judge === undefined) continue;
    const verdictsOf = (settings: readonly LintRuleSetting[]): readonly Verdict[] => active(ruleId, settings).map(({ max }) => judge(max));
    const [own] = verdictsOf([settingFor(policy, ruleId, example.path)]);
    const verdicts = verdictsOf(settingsOf(policy, ruleId, example.path));
    const gap = verdicts.flatMap((verdict) => verdict.state === "unknown" ? [verdict.reason] : [])[0];
    if (own?.state === "finding") found.push(ruleId);
    else if (verdicts.some(({ state }) => state === "finding")) {
      scoped.push(ruleId);
      unknown.push({ reason: "an override decides, and the example has no path", ruleId });
    }
    else if (gap !== undefined) unknown.push({ reason: gap, ruleId });
  }
  return { found, scoped, unknown };
}

const settingsOf = (policy: ResolvedLintPolicy, ruleId: LintRuleId, path: string | undefined): readonly LintRuleSetting[] =>
  path === undefined ? possibleSettings(policy, ruleId) : [settingFor(policy, ruleId, path)];

const active = (ruleId: LintRuleId, settings: readonly LintRuleSetting[]): readonly LintRuleSetting[] =>
  settings.filter((setting) => inactiveReason(ruleId, setting) === undefined);

function judgeOne(
  policy: ResolvedLintPolicy,
  label: string,
  rule: PackagedLintRule,
  example: LintPackageExample,
  index: number
): LintPromiseOutcome {
  const { subject } = rule;
  const given = valuesOf(subject, example);
  const conflicts: LintPromiseConflict[] = [];
  const outside: LintRuleId[] = [];
  const unknown: LintPromiseUnknown[] = [];
  for (const ruleId of ruleIdsFor(policy, subject)) {
    const settings = settingsOf(policy, ruleId, example.path);
    const on = active(ruleId, settings);
    if (on.length === 0) continue;
    const judge = judgeOf(policy, ruleId, given);
    if (judge === undefined) {
      outside.push(ruleId);
      continue;
    }
    const verdicts = on.map((setting) => ({ setting, verdict: judge(setting.max) }));
    const gap = verdicts.flatMap(({ verdict }) => verdict.state === "unknown" ? [verdict] : [])[0];
    const found = verdicts.flatMap(({ setting, verdict }) => verdict.state === "finding" ? [{ setting, verdict }] : []);
    const [first] = found;
    if (first !== undefined && found.length === settings.length) {
      const { setting: { max, origins, severity }, verdict } = first;
      const origin = origins.max ?? origins.severity;
      conflicts.push({
        chain: originChain(policy, origin),
        ...(max === undefined ? {} : { max }),
        message: verdict.message,
        origin,
        ruleId,
        severity: severity === "error" ? "error" : "warning",
        target: "any",
        witness: verdict.witness,
      });
    } else if (first !== undefined) {
      unknown.push({ reason: `an override decides, and the example has no path; for some paths ${first.verdict.message}`, ruleId, why: "scope" });
    } else if (gap !== undefined) unknown.push({ reason: gap.reason, ruleId, why: "value" });
  }
  return {
    conflicts,
    index,
    ...(example.name === undefined ? {} : { name: example.name }),
    outside,
    ...(example.path === undefined ? {} : { path: example.path }),
    policy: label,
    ruleId: rule.id,
    state: conflicts.length > 0 ? "conflict" : unknown.length > 0 ? "inconclusive" : "holds",
    subject,
    unknown,
  };
}

/** What breaks a promise, one line for each rule that reports the example. */
export const brokenPromise = ({ conflicts, index, path, policy, ruleId }: LintPromiseOutcome): readonly string[] =>
  conflicts.map(({ chain, message, origin, ruleId: other }) =>
    `rules.${ruleId}.examples[${index}] promises to satisfy a whole policy, but under ${policy}${path === undefined ? "" : ` at ${path}`} ${other} reports it: ${message} (${describeOrigin(origin, chain)})`
  );

/** Who made the setting that a promise breaks, and what it was reached through. */
const describeOrigin = (origin: LintPolicyOrigin, chain: readonly string[]): string => {
  const override = "override" in origin && origin.override !== undefined ? ` in overrides[${origin.override}]` : "";
  if (origin.kind === "default") return "a Skillset default";
  if (origin.kind === "package" && origin.preset === undefined) return `a default of package ${origin.namespace}`;
  const own = origin.kind === "policy" ? origin.path : origin.kind === "preset" ? origin.name : origin.preset;
  return `set by ${own}${override}${chain.length < 2 ? "" : `; ${chain.join(" extends ")}`}`;
};

const keyOf = (id: LintFactId, phase: LintPhase): string => `${id} ${phase}`;

/**
 * The value an example gives for each fact and phase, and the counts that its
 * description and body have. Rendering can change text, so a rendered count that
 * is given stands. A source count that the text contradicts can't be used.
 */
function valuesOf(subject: PackagedLintRule["subject"], { body, facts = {}, properties = {} }: LintPackageExample): Given {
  const given = new Map<string, Reading>();
  const add = (id: string, value: unknown, read: (one: number | string) => Value = (one) => one) => {
    if (!isFactId(id)) return;
    const { phases } = lintFacts[id];
    const byPhase = typeof value === "object" && value !== null ? value : Object.fromEntries(phases.map((phase) => [phase, value]));
    for (const phase of phases) {
      const one: unknown = phase in byPhase ? Reflect.get(byPhase, phase) : undefined;
      if (one !== null && typeof one !== "number" && typeof one !== "string") continue;
      const value = one === null ? null : read(one);
      const earlier = given.get(keyOf(id, phase));
      if (earlier === undefined) given.set(keyOf(id, phase), { value });
      else if (phase === "source" && "value" in earlier && earlier.value !== value) {
        given.set(keyOf(id, phase), { reason: `the example gives ${nameOf(id)} as ${String(earlier.value)}, but its text has ${String(value)}` });
      }
    }
  };
  for (const [name, value] of [...Object.entries(facts), ...Object.entries(properties)]) add(`${subject}/${name}`, value);
  add(`${subject}/descriptionCharacters`, properties.description, (text) => countCharacters(String(text)));
  // Line endings are made the same before a real body is counted.
  const readBody = (count: (text: string) => Value) => (text: number | string): Value => count(String(text).replaceAll(/\r\n?/gu, "\n"));
  add(`${subject}/headings`, body, readBody((text) => markdownHeadings(text)));
  add(`${subject}/bodyCharacters`, body, readBody(countCharacters));
  add(`${subject}/bodyLines`, body, readBody(countLines));
  return given;
}

const isFactId = (id: string): id is LintFactId => Object.hasOwn(lintFacts, id);

const nameOf = (id: LintFactId): string => id.slice(id.indexOf("/") + 1);

const missing = (id: LintFactId, phase: LintPhase): string =>
  `the example doesn't give ${id === "skill/headings" ? "body" : nameOf(id)}${lintFacts[id].phases.length > 1 ? ` (${phase})` : ""}`;

/** A rule leaves out a unit without the value it reads, which is no pass. */
const leftOut = (id: LintFactId): string => `the example says ${nameOf(id)} does not exist, so the rule leaves it out`;

/** Why a value can't be judged, or `undefined` when it can. */
const gapOf = (given: Given, id: LintFactId, phase: LintPhase): string | undefined => {
  const reading = given.get(keyOf(id, phase));
  if (reading === undefined) return missing(id, phase);
  if ("reason" in reading) return reading.reason;
  return reading.value === null ? leftOut(id) : undefined;
};

/** How to judge the example by one rule, or `undefined` for a rule that needs more than the values of one unit. */
function judgeOf(policy: ResolvedLintPolicy, ruleId: LintRuleId, given: Given): ((max: number | undefined) => Verdict) | undefined {
  const rule = packageRules(policy).get(ruleId);
  if (rule?.when !== undefined) return judgeCondition(rule, rule.when, given);
  const budget = rule === undefined
    ? Object.entries(countRules).find(([id]) => id === ruleId)?.[1]
    : { fact: rule.count, subject: rule.subject };
  if (budget === undefined) return undefined;
  const id = `${budget.subject}/${budget.fact}`;
  if (!isFactId(id)) throw new TypeError(`${ruleId} counts ${id}, which is no fact`);
  return judgeCount(id, given, rule?.message);
}

/** A count is over when it is over in either phase, as lint judges it. */
const judgeCount = (id: LintFactId, given: Given, said: string | undefined) => (max: number | undefined): Verdict => {
  if (max === undefined) return { state: "pass" };
  const read = lintFacts[id].phases.flatMap((phase: LintPhase) => {
    const reading = given.get(keyOf(id, phase));
    return reading !== undefined && "value" in reading && typeof reading.value === "number" ? [{ fact: id, phase, value: reading.value }] : [];
  });
  const [largest] = read.filter(({ value }) => isOverLimit(value, max)).toSorted((left, right) => right.value - left.value);
  if (largest !== undefined) {
    const { value } = largest;
    return {
      message: `${said === undefined ? "" : `${said}: `}${nameOf(id)} is ${format(value)}, over the limit of ${format(max)}`,
      state: "finding",
      witness: read.filter((one) => one.value === value),
    };
  }
  const [gap] = lintFacts[id].phases.flatMap((phase: LintPhase) => gapOf(given, id, phase) ?? []);
  return gap === undefined ? { state: "pass" } : { reason: gap, state: "unknown" };
};

const judgeCondition = (rule: PackagedLintRule, when: NonNullable<PackagedLintRule["when"]>, given: Given) => (max: number | undefined): Verdict => {
  const result = evaluateLintWhen<LintPromiseWitness>(when, max, (leaf) => {
    const { id, phase } = lintWhenInput(rule.subject, leaf);
    const source = { fact: id, phase, value: null };
    const reading = given.get(keyOf(id, phase));
    if (reading === undefined) return [{ observation: { reason: missing(id, phase), state: "unavailable" }, source }];
    if ("reason" in reading) return [{ observation: { reason: reading.reason, state: "unavailable" }, source }];
    const { value } = reading;
    return [{ observation: value === null ? { reason: leftOut(id), state: "absent" } : { state: "observed", value }, source }];
  });
  if ("reason" in result) return { reason: result.reason, state: "unknown" };
  if (result.state === "false") return { state: "pass" };
  const matched = result.matches.map(({ source, value }): LintPromiseWitness => ({ ...source, value: typeof value === "object" ? value.text : value }));
  // A condition can hold because of what is not there. Then every value it read is the witness.
  const witness = matched.length > 0 ? matched : lintWhenLeaves(when).flatMap((leaf): readonly LintPromiseWitness[] => {
    const { id, phase } = lintWhenInput(rule.subject, leaf);
    const reading = given.get(keyOf(id, phase));
    if (reading === undefined || "reason" in reading) return [];
    const { value } = reading;
    if (typeof value !== "object" || value === null) return [{ fact: id, phase, value }];
    return value.length === 0 ? [{ fact: id, phase, value: null }] : value.map(({ text }) => ({ fact: id, phase, value: text }));
  });
  return {
    message: `${rule.message}: ${[...new Set(witness.map(describeWitness))].join(", ")}${max === undefined ? "" : `; the limit is ${format(max)}`}`,
    state: "finding",
    witness,
  };
};

const format = (value: number): string => value.toLocaleString("en-US");

const describeWitness = ({ fact, value }: LintPromiseWitness): string => {
  if (value === null) return fact === "skill/headings" ? "the body has no heading" : `${nameOf(fact)} does not exist`;
  if (fact === "skill/headings") return `heading ${JSON.stringify(value)}`;
  return `${nameOf(fact)} is ${typeof value === "number" ? format(value) : JSON.stringify(value)}`;
};
