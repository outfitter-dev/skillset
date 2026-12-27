import { lintFacts } from "./lint-facts";
import type { CountFacts, LintFactId, LintHeading } from "./lint-facts";
import {
  checkKeys,
  isPolicyRecord,
  isSeverity,
  LINT_PRESETS,
  LINT_POLICY_SEVERITIES,
  LintPolicyError,
  parseLintPolicy,
  parseNamespace,
  policyRules,
} from "./lint-policy";
import type { CountRule, LintPolicy, LintPolicySeverity, ParsedLintPolicy, PolicyRule } from "./lint-policy";
import {
  comparisonOf,
  describeLintWhen,
  evaluateLintWhen,
  isFactText,
  lintFactNames,
  lintWhenInput,
  lintWhenLeaves,
  parseLintWhen,
  usesMax,
} from "./lint-when";
import type { LintWhen } from "./lint-when";

/** The kinds of unit a packaged rule can judge. */
export const LINT_PACKAGE_SUBJECTS = ["plugin", "skill", "workspace"] as const satisfies readonly (keyof CountFacts)[];
type Subject = (typeof LINT_PACKAGE_SUBJECTS)[number];

/** A value an example gives: one for every phase the rule reads, or one for each. `null` says it does not exist. */
type ExampleValue<Value> = Value | null | { readonly rendered?: Value | null; readonly source?: Value | null };

/** One case a rule must judge as stated. Reading the package checks every one. */
export interface LintPackageExample {
  /** The Markdown body, for a rule that selects a heading. */
  readonly body?: ExampleValue<string>;
  readonly expect: "finding" | "pass";
  /** The subject's numbers by name. A `count` rule takes plain numbers only. */
  readonly facts?: Readonly<Record<string, ExampleValue<number>>>;
  readonly name?: string;
  /** Options a policy might set, in place of the rule's defaults. */
  readonly options?: { readonly max?: number };
  /** Where the unit would be, from the workspace root, for a promise that depends on an override. */
  readonly path?: string;
  /**
   * `policy` promises that a unit like this passes every rule of a policy that
   * has the rule on, and not only this rule. Reading the package judges the rule
   * alone. `skillset trial` judges the promise, once the presets are resolved.
   */
  readonly promise?: "policy";
  /** The subject's text facts by name. */
  readonly properties?: Readonly<Record<string, ExampleValue<string>>>;
}

/** What a rule did with one of its examples. `left-out` is neither a finding nor a pass. */
export interface LintPackageExampleOutcome {
  readonly actual: "finding" | "left-out" | "pass";
  readonly expect: LintPackageExample["expect"];
  /** Zero-based place in the rule's `examples`. */
  readonly index: number;
  readonly name?: string;
  /** Why the two differ, as the error says it. Missing when the example holds. */
  readonly problem?: string;
  readonly ruleId: string;
}

/** Told about every example judged. With one, a wrong example is reported here and is not an error. */
type OnExample = (outcome: LintPackageExampleOutcome) => void;

/** What judging one example gives: its checked parts, and what the rule did with it. */
type Judged = Omit<LintPackageExample, "expect" | "name"> & { readonly judged: Pick<LintPackageExampleOutcome, "actual" | "problem"> };

interface RuleText {
  readonly examples: readonly LintPackageExample[];
  /** What is wrong, in words that the measured value and limit can follow. */
  readonly message: string;
  readonly remediation?: string;
  readonly subject: Subject;
}

/**
 * What a rule judges. It has exactly one form. `count` is the short one: it
 * reports a unit whose count is over `max`. `when` is a condition over
 * declared facts, and has a `max` only when a comparison in it reads `max`.
 */
type RuleForm =
  | { readonly count: string; readonly max: number; readonly when?: never }
  | { readonly count?: never; readonly max?: number; readonly when: LintWhen };

/** One check, as data. */
export type LintPackageRule = RuleForm & RuleText & {
  /** The severity when no policy sets one. `warning` when it is left out. */
  readonly severity?: LintPolicySeverity;
};

/** A checked rule, with its severity. */
type ParsedLintPackageRule = RuleForm & RuleText & { readonly severity: LintPolicySeverity };

/** A preset is a policy without a version or packages of its own. */
type LintPackagePreset = Pick<LintPolicy<Readonly<Record<string, PolicyRule>>>, "extends" | "overrides" | "rules">;

/** A package of rules and presets as people write it, in `skillset.lint-package.json` or `.yaml`. */
export interface LintPackageManifest {
  /** The prefix of every rule and preset here. A policy names the package by it. */
  readonly namespace: string;
  /** By full name, `<namespace>/<name>`. A preset can extend built-in presets and others in this package. */
  readonly presets?: Readonly<Record<string, LintPackagePreset>>;
  /** By full name, `<namespace>/<name>`. */
  readonly rules?: Readonly<Record<string, LintPackageRule>>;
  readonly version: 1;
}

/** A checked package. Every rule has its severity, and every preset is a parsed policy. */
export interface ParsedLintPackage {
  readonly namespace: string;
  readonly presets: Readonly<Record<string, Pick<ParsedLintPolicy<Readonly<Record<string, PolicyRule>>>, "extends" | "overrides" | "rules">>>;
  readonly rules: Readonly<Record<string, ParsedLintPackageRule>>;
  readonly version: 1;
}

/**
 * The rules of a manifest imported as JSON, as a registry that `LintPolicy`
 * can take. A rule with a `max` takes a limit, and any other only a severity.
 */
export type LintPackageRules<Manifest extends { readonly rules: object }> = {
  readonly [Id in keyof Manifest["rules"] & string]: Manifest["rules"][Id] extends { readonly count: string } | { readonly when: object }
    ? Manifest["rules"][Id] extends { readonly max: number } ? CountRule : Exclude<PolicyRule, CountRule>
    : never;
};

/** The preset names of a manifest imported as JSON, for `LintPolicyReference`. */
export type LintPackagePresets<Manifest extends { readonly presets: object }> = keyof Manifest["presets"] & string;

/** Reads the headings of a Markdown body. The compiler gives its own, so examples and real skills are read alike. */
type ReadLintHeadings = (markdown: string) => readonly LintHeading[];

/** Whether a count breaks a limit. The rules and the examples that prove them share it. */
export const isOverLimit = (value: number, max: number): boolean => value > max;

type Form = Pick<ParsedLintPackageRule, "count" | "when">;

/** The fact a rule's limit applies to: its count, or the first fact its `when` compares with `max`. */
const limitFactOf = ({ count, when }: Form): string | undefined =>
  count ?? (when === undefined ? undefined : lintWhenLeaves(when).flatMap((leaf) => leaf.fact !== undefined && comparisonOf(leaf).limit === "max" ? [leaf.fact] : [])[0]);

/** What a rule judges, in words: its count, or its condition. */
export const describeLintRule = ({ count, when }: Form): string =>
  count ?? (when === undefined ? "" : describeLintWhen(when));

/** A package rule as the kind of rule a policy sets. Only one with a limit takes `max`. */
export const policyRuleOf = (rule: Form & Pick<LintPackageRule, "subject">): PolicyRule => {
  const fact = limitFactOf(rule);
  return fact === undefined ? { subject: rule.subject } : ({ fact, subject: rule.subject }) as CountRule;
};

const countsOf = (subject: Subject): readonly string[] => lintFactNames(subject, "number");

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const parseName = (id: string, namespace: string, where: string): string => {
  if (!id.startsWith(`${namespace}/`) || !/^[a-z0-9][a-z0-9-]*$/u.test(id.slice(namespace.length + 1))) {
    throw new LintPolicyError(`${where} must be named ${namespace}/<name>, in lowercase letters, digits and hyphens`);
  }
  return id;
};

const said = (expect: LintPackageExample["expect"]): string => expect === "finding" ? "a finding" : "a pass";

/** Only a pass can be promised, and only under the options that the policy sets. */
const parsePromise = (
  at: string,
  { expect, options, path, promise }: Readonly<Record<"expect" | "options" | "path" | "promise", unknown>>
): Pick<LintPackageExample, "path" | "promise"> => {
  if (promise === undefined) {
    if (path !== undefined) throw new LintPolicyError(`${at}.path is read only with promise: policy; add the promise, or remove path`);
    return {};
  }
  if (promise !== "policy") throw new LintPolicyError(`${at}.promise must be policy`);
  if (expect !== "pass") throw new LintPolicyError(`${at}.promise needs expect: pass, because a finding can't satisfy a policy`);
  if (options !== undefined) throw new LintPolicyError(`${at}.options can't be set with a promise, because the policy sets the options`);
  if (path === undefined) return { promise };
  if (typeof path !== "string" || path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new LintPolicyError(`${at}.path must be a file from the workspace root, such as .skillset/skills/deploy/SKILL.md`);
  }
  return { path, promise };
};

/** The parts every example has, and a check that the list has both kinds. */
const parseEach = (
  value: unknown,
  where: string,
  parse: (item: Record<string, unknown>, at: string, shared: Pick<LintPackageExample, "expect" | "name">) => Judged,
  report: ((outcome: Omit<LintPackageExampleOutcome, "ruleId">) => void) | undefined
): readonly LintPackageExample[] => {
  if (!Array.isArray(value)) throw new LintPolicyError(`${where} must be a list`);
  const examples = value.map((raw: unknown, index): LintPackageExample => {
    const at = `${where}[${index}]`;
    const item = checkKeys(raw, at, ["name", "facts", "properties", "body", "expect", "options", "promise", "path"]);
    const { expect, name, path, promise } = item;
    if (expect !== "finding" && expect !== "pass") throw new LintPolicyError(`${at}.expect must be finding or pass`);
    if (name !== undefined && typeof name !== "string") throw new LintPolicyError(`${at}.name must be text`);
    const promised = parsePromise(at, { expect, options: item.options, path, promise });
    const shared: Pick<LintPackageExample, "expect" | "name"> = { expect, ...(name === undefined ? {} : { name }) };
    const { judged, ...parts } = parse(item, at, shared);
    if (report === undefined && judged.problem !== undefined) throw new LintPolicyError(judged.problem);
    report?.({ ...judged, ...shared, index });
    return { ...shared, ...parts, ...promised };
  });
  for (const expect of ["finding", "pass"] as const) {
    if (!examples.some((example) => example.expect === expect)) {
      throw new LintPolicyError(`${where} must have an example that expects ${said(expect)}`);
    }
  }
  return examples;
};

/** An example holds when the rule does what it expects. Otherwise `problem` says how they differ. */
const judgedAs = (expect: LintPackageExample["expect"], actual: LintPackageExampleOutcome["actual"], problem: string): Judged["judged"] =>
  actual === expect ? { actual } : { actual, problem };

const parseMax = (options: unknown, at: string, max: number | undefined): { readonly max: number | undefined; readonly options?: { readonly max: number } } => {
  if (options === undefined) return { max };
  if (max === undefined) throw new LintPolicyError(`${at}.options can't be set, because the rule has no max`);
  const { max: own = max } = checkKeys(options, `${at}.options`, ["max"]);
  if (!isCount(own)) throw new LintPolicyError(`${at}.options.max must be a nonnegative integer`);
  return { max: own, options: { max: own } };
};

const parseCountExamples = (
  value: unknown,
  where: string,
  rule: { readonly count: string; readonly max: number; readonly subject: Subject },
  report: Parameters<typeof parseEach>[3]
) =>
  parseEach(value, where, ({ body, facts, options, properties }, at, { expect }) => {
    const counts = countsOf(rule.subject);
    if (body !== undefined || properties !== undefined) throw new LintPolicyError(`${at} gives ${body === undefined ? "properties" : "body"}, which a count rule does not read`);
    if (!isPolicyRecord(facts)) throw new LintPolicyError(`${at}.facts must be a mapping`);
    for (const [fact, amount] of Object.entries(facts)) {
      if (!counts.includes(fact)) throw new LintPolicyError(`${at}.facts names ${JSON.stringify(fact)}, which a ${rule.subject} does not have; expected ${counts.join(", ")}`);
      if (!isCount(amount)) throw new LintPolicyError(`${at}.facts.${fact} must be a nonnegative integer`);
    }
    const actual = facts[rule.count];
    if (!isCount(actual)) throw new LintPolicyError(`${at}.facts must give ${rule.count}, which the rule reads`);
    const { max = rule.max, options: set } = parseMax(options, at, rule.max);
    const judged = judgedAs(expect, isOverLimit(actual, max) ? "finding" : "pass",
      `${at} expects ${said(expect)}, but ${rule.count} ${actual} is ${expect === "finding" ? "within" : "over"} the limit of ${max}`);
    return { facts: facts as Record<string, number>, judged, ...(set === undefined ? {} : { options: set }) };
  }, report);

const GIVEN = { headings: "body", number: "facts", text: "properties" } as const;
const VALUES = {
  headings: { is: (value: unknown) => typeof value === "string", what: "Markdown text" },
  number: { is: isCount, what: "a nonnegative integer" },
  text: { is: isFactText, what: "nonblank text with no space around it" },
} as const;

type Given = ReadonlyMap<string, number | string | null>;

/** One example value for each phase of its fact: the same one for all, or one for each phase named. */
const spread = (value: unknown, at: string, id: LintFactId, kind: keyof typeof VALUES): [string, number | string | null][] => {
  const { phases } = lintFacts[id];
  const byPhase = isPolicyRecord(value) ? checkKeys(value, at, phases) : Object.fromEntries(phases.map((phase) => [phase, value]));
  return Object.entries(byPhase).map(([phase, one]) => {
    if (one !== null && !VALUES[kind].is(one)) throw new LintPolicyError(`${at} must be ${VALUES[kind].what}, null for a value that does not exist, or a mapping by ${phases.join(" and ")}`);
    // A blank description is a missing one, so an example with 0 would prove a rule that never fires.
    if (one === 0 && id === "skill/descriptionCharacters") throw new LintPolicyError(`${at} can't be 0, because a missing description has no count; use null, or test { property: description, present: false }`);
    return [`${id} ${phase}`, one as number | string | null];
  });
};

const parseWhenExamples = (
  value: unknown,
  where: string,
  rule: { readonly max?: number; readonly subject: Subject; readonly when: LintWhen },
  readHeadings: ReadLintHeadings | undefined,
  report: Parameters<typeof parseEach>[3]
) =>
  parseEach(value, where, ({ body, facts = {}, options, properties = {} }, at, { expect }) => {
    const { subject, when } = rule;
    const named = (record: unknown, key: "facts" | "properties", kind: "number" | "text") => {
      if (!isPolicyRecord(record)) throw new LintPolicyError(`${at}.${key} must be a mapping`);
      const known = lintFactNames(subject, kind);
      return Object.entries(record).flatMap(([name, one]) => {
        if (!known.includes(name)) throw new LintPolicyError(`${at}.${key} names ${JSON.stringify(name)}, which a ${subject} does not have; expected ${known.join(", ") || "none"}`);
        return spread(one, `${at}.${key}.${name}`, `${subject}/${name}` as LintFactId, kind);
      });
    };
    if (body !== undefined && lintFactNames(subject, "headings").length === 0) throw new LintPolicyError(`${at}.body is given, and a ${subject} has no Markdown body`);
    const given: Given = new Map([
      ...named(facts, "facts", "number"),
      ...named(properties, "properties", "text"),
      ...(body === undefined ? [] : spread(body, `${at}.body`, `${subject}/headings` as LintFactId, "headings")),
    ]);
    for (const leaf of lintWhenLeaves(when)) {
      const { id, kind, name, phase } = lintWhenInput(subject, leaf);
      if (given.has(`${id} ${phase}`)) continue;
      const place = kind === "headings" ? "body" : `${GIVEN[kind]}.${name}`;
      throw new LintPolicyError(`${at} must give ${place}${lintFacts[id].phases.length > 1 ? ` for ${phase}` : ""}, which the rule reads`);
    }
    const { max, options: set } = parseMax(options, at, rule.max);
    const result = evaluateLintWhen(when, max, (leaf) => {
      const { id, kind, phase } = lintWhenInput(subject, leaf);
      const one = given.get(`${id} ${phase}`);
      if (one === null || one === undefined) return [{ observation: { reason: "the example says it does not exist", state: "absent" }, source: undefined }];
      if (kind !== "headings" || typeof one !== "string") return [{ observation: { state: "observed", value: one }, source: undefined }];
      if (readHeadings === undefined) throw new TypeError("a rule that selects a heading needs a Markdown reader to check its examples");
      return [{ observation: { state: "observed", value: readHeadings(one) }, source: undefined }];
    });
    const judged = "reason" in result
      ? judgedAs(expect, "left-out", `${at} expects ${said(expect)}, but the rule leaves this unit out, which is neither: ${result.reason}`)
      : judgedAs(expect, result.state === "true" ? "finding" : "pass",
        `${at} expects ${said(expect)}, but ${describeLintWhen(when)} is ${result.state}${max === undefined ? "" : ` with a max of ${max}`}`);
    return {
      judged,
      ...(body === undefined ? {} : { body: body as ExampleValue<string> }),
      ...(isPolicyRecord(facts) && Object.keys(facts).length > 0 ? { facts: facts as Record<string, ExampleValue<number>> } : {}),
      ...(set === undefined ? {} : { options: set }),
      ...(isPolicyRecord(properties) && Object.keys(properties).length > 0 ? { properties: properties as Record<string, ExampleValue<string>> } : {}),
    };
  }, report);

const parseRule = (
  value: unknown,
  where: string,
  readHeadings: ReadLintHeadings | undefined,
  report: Parameters<typeof parseEach>[3]
): ParsedLintPackageRule => {
  const { count, examples, max, message, remediation, severity = "warning", subject, when } =
    checkKeys(value, where, ["subject", "count", "when", "max", "severity", "message", "remediation", "examples"]);
  const known = LINT_PACKAGE_SUBJECTS.find((candidate) => candidate === subject);
  if (known === undefined) throw new LintPolicyError(`${where}.subject must be ${LINT_PACKAGE_SUBJECTS.join(", ")}`);
  if ((count === undefined) === (when === undefined)) throw new LintPolicyError(`${where} must have exactly one of count, when`);
  if (!isSeverity(severity)) throw new LintPolicyError(`${where}.severity must be ${LINT_POLICY_SEVERITIES.join(", ")}`);
  for (const [key, text] of Object.entries({ message, ...(remediation === undefined ? {} : { remediation }) })) {
    if (typeof text !== "string" || text.trim() === "") throw new LintPolicyError(`${where}.${key} must be text`);
  }
  const text = { message: String(message), ...(remediation === undefined ? {} : { remediation: String(remediation) }), severity, subject: known };
  if (when === undefined) {
    if (typeof count !== "string" || !countsOf(known).includes(count)) {
      throw new LintPolicyError(`${where}.count must be a count of a ${known}; expected ${countsOf(known).join(", ")}`);
    }
    if (!isCount(max)) throw new LintPolicyError(`${where}.max must be a nonnegative integer`);
    return { count, examples: parseCountExamples(examples, `${where}.examples`, { count, max, subject: known }, report), max, ...text };
  }
  const condition = parseLintWhen(when, `${where}.when`, known);
  if (!usesMax(condition)) {
    if (max !== undefined) throw new LintPolicyError(`${where}.max is set, but nothing in when compares a fact with max; compare one, or remove max`);
    return { examples: parseWhenExamples(examples, `${where}.examples`, { subject: known, when: condition }, readHeadings, report), ...text, when: condition };
  }
  if (!isCount(max)) throw new LintPolicyError(`${where}.max must be a nonnegative integer, because when compares a fact with max`);
  return { examples: parseWhenExamples(examples, `${where}.examples`, { max, subject: known, when: condition }, readHeadings, report), max, ...text, when: condition };
};

/**
 * Check a package manifest from YAML or JSON. Every example is judged here, so
 * a rule that does not do what its package says is an error before it is used.
 * `readHeadings` is needed only for a rule that selects a heading. A caller
 * that previews a package gives `onExample` to see every example's outcome; a
 * wrong one is then reported there, and the package it returns must not be adopted.
 */
export const parseLintPackage = (input: unknown, readHeadings?: ReadLintHeadings, onExample?: OnExample): ParsedLintPackage => {
  const manifest = checkKeys(input, "the package", ["version", "namespace", "rules", "presets"]);
  if (manifest.version !== 1) {
    throw new LintPolicyError(`the package has version ${JSON.stringify(manifest.version)}, and this Skillset reads version 1; use a package or a Skillset that match`);
  }
  const namespace = parseNamespace(manifest.namespace, "namespace");
  const { presets = {}, rules = {} } = manifest;
  if (!isPolicyRecord(rules)) throw new LintPolicyError("rules must be a mapping");
  if (!isPolicyRecord(presets)) throw new LintPolicyError("presets must be a mapping");
  const parsedRules = Object.fromEntries(Object.keys(rules).toSorted().map((id) =>
    [parseName(id, namespace, `rules.${id}`), parseRule(rules[id], `rules.${id}`, readHeadings, onExample && ((outcome) => onExample({ ...outcome, ruleId: id })))] as const
  ));
  const registry = {
    ...policyRules,
    ...Object.fromEntries(Object.entries(parsedRules).map(([id, rule]) => [id, policyRuleOf(rule)] as const)),
  };
  const parsedPresets = Object.fromEntries(Object.keys(presets).toSorted().map((name) => {
    const where = `presets.${name}`;
    if (Object.hasOwn(parsedRules, parseName(name, namespace, where))) throw new LintPolicyError(`${where} is both a rule and a preset`);
    const body = checkKeys(presets[name], where, ["extends", "rules", "overrides"]);
    try {
      const { extends: parents, overrides, rules: set } = parseLintPolicy({ ...body, version: 1 }, registry);
      const other = parents.find((parent) => !LINT_PRESETS.some((preset) => preset === parent) && !Object.hasOwn(presets, parent));
      if (other !== undefined) {
        throw new LintPolicyError(`extends ${other}; a preset can extend only ${[...LINT_PRESETS, ...Object.keys(presets).filter((id) => id !== name).toSorted()].join(", ")}`);
      }
      return [name, { extends: parents, overrides, rules: set }] as const;
    } catch (error) {
      if (!(error instanceof LintPolicyError)) throw error;
      throw new LintPolicyError(`${where}: ${error.message}`, { cause: error });
    }
  }));
  return { namespace, presets: parsedPresets, rules: parsedRules, version: 1 };
};
