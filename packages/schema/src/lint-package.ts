import { lintFacts } from "./lint-facts";
import type { CountFacts } from "./lint-facts";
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

/** The kinds of unit a packaged rule can judge. */
export const LINT_PACKAGE_SUBJECTS = ["plugin", "skill", "workspace"] as const satisfies readonly (keyof CountFacts)[];
type Subject = (typeof LINT_PACKAGE_SUBJECTS)[number];

/** One case a rule must judge as stated. Reading the package checks every one. */
export interface LintPackageExample {
  readonly expect: "finding" | "pass";
  /** The subject's counts by name. It must include the one the rule reads. */
  readonly facts: Readonly<Record<string, number>>;
  readonly name?: string;
  /** Options a policy might set, in place of the rule's defaults. */
  readonly options?: { readonly max?: number };
}

/**
 * One check, as data. `count` is its only form in version 1: it reports a unit
 * whose count is over `max`. A later version can add other forms beside
 * `count`, and a rule keeps exactly one of them.
 */
export interface LintPackageRule {
  /** A numeric fact of the subject, such as `bodyCharacters` for a skill. */
  readonly count: string;
  readonly examples: readonly LintPackageExample[];
  /** The limit when no policy sets one. */
  readonly max: number;
  /** What is wrong, in words that the measured value and limit can follow. */
  readonly message: string;
  readonly remediation?: string;
  /** The severity when no policy sets one. `warning` when it is left out. */
  readonly severity?: LintPolicySeverity;
  readonly subject: Subject;
}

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
  readonly rules: Readonly<Record<string, Required<Omit<LintPackageRule, "remediation">> & Pick<LintPackageRule, "remediation">>>;
  readonly version: 1;
}

/** The rules of a manifest imported as JSON, as a registry that `LintPolicy` can take. */
export type LintPackageRules<Manifest extends { readonly rules: object }> = {
  readonly [Id in keyof Manifest["rules"] & string]: Manifest["rules"][Id] extends { readonly count: string } ? CountRule : never;
};

/** The preset names of a manifest imported as JSON, for `LintPolicyReference`. */
export type LintPackagePresets<Manifest extends { readonly presets: object }> = keyof Manifest["presets"] & string;

/** Whether a count breaks a limit. The rules and the examples that prove them share it. */
export const isOverLimit = (value: number, max: number): boolean => value > max;

/** A package rule as the kind of rule a policy sets. */
export const policyRuleOf = ({ count, subject }: Pick<LintPackageRule, "count" | "subject">): PolicyRule =>
  ({ fact: count, subject }) as CountRule;

const countsOf = (subject: Subject): readonly string[] =>
  Object.entries(lintFacts).flatMap(([id, { unit }]) =>
    id.startsWith(`${subject}/`) && unit !== "text" ? [id.slice(subject.length + 1)] : []
  );

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const parseName = (id: string, namespace: string, where: string): string => {
  if (!id.startsWith(`${namespace}/`) || !/^[a-z0-9][a-z0-9-]*$/u.test(id.slice(namespace.length + 1))) {
    throw new LintPolicyError(`${where} must be named ${namespace}/<name>, in lowercase letters, digits and hyphens`);
  }
  return id;
};

const parseExamples = (value: unknown, where: string, rule: Pick<LintPackageRule, "count" | "max" | "subject">): readonly LintPackageExample[] => {
  if (!Array.isArray(value)) throw new LintPolicyError(`${where} must be a list`);
  const counts = countsOf(rule.subject);
  const examples = value.map((item: unknown, index): LintPackageExample => {
    const at = `${where}[${index}]`;
    const { expect, facts, name, options } = checkKeys(item, at, ["name", "facts", "expect", "options"]);
    if (expect !== "finding" && expect !== "pass") throw new LintPolicyError(`${at}.expect must be finding or pass`);
    if (name !== undefined && typeof name !== "string") throw new LintPolicyError(`${at}.name must be text`);
    if (!isPolicyRecord(facts)) throw new LintPolicyError(`${at}.facts must be a mapping`);
    for (const [fact, amount] of Object.entries(facts)) {
      if (!counts.includes(fact)) throw new LintPolicyError(`${at}.facts names ${JSON.stringify(fact)}, which a ${rule.subject} does not have; expected ${counts.join(", ")}`);
      if (!isCount(amount)) throw new LintPolicyError(`${at}.facts.${fact} must be a nonnegative integer`);
    }
    const actual = facts[rule.count];
    if (!isCount(actual)) throw new LintPolicyError(`${at}.facts must give ${rule.count}, which the rule reads`);
    const { max = rule.max } = options === undefined ? {} : checkKeys(options, `${at}.options`, ["max"]);
    if (!isCount(max)) throw new LintPolicyError(`${at}.options.max must be a nonnegative integer`);
    if (isOverLimit(actual, max) !== (expect === "finding")) {
      throw new LintPolicyError(`${at} expects ${expect === "finding" ? "a finding" : "a pass"}, but ${rule.count} ${actual} is ${expect === "finding" ? "within" : "over"} the limit of ${max}`);
    }
    return { expect, facts: facts as Record<string, number>, ...(name === undefined ? {} : { name }), ...(options === undefined ? {} : { options: { max } }) };
  });
  for (const expect of ["finding", "pass"] as const) {
    if (!examples.some((example) => example.expect === expect)) {
      throw new LintPolicyError(`${where} must have an example that expects ${expect === "finding" ? "a finding" : "a pass"}`);
    }
  }
  return examples;
};

const parseRule = (value: unknown, where: string): ParsedLintPackage["rules"][string] => {
  const { count, examples, max, message, remediation, severity = "warning", subject } =
    checkKeys(value, where, ["subject", "count", "max", "severity", "message", "remediation", "examples"]);
  const known = LINT_PACKAGE_SUBJECTS.find((candidate) => candidate === subject);
  if (known === undefined) throw new LintPolicyError(`${where}.subject must be ${LINT_PACKAGE_SUBJECTS.join(", ")}`);
  if (typeof count !== "string" || !countsOf(known).includes(count)) {
    throw new LintPolicyError(`${where}.count must be a count of a ${known}; expected ${countsOf(known).join(", ")}`);
  }
  if (!isCount(max)) throw new LintPolicyError(`${where}.max must be a nonnegative integer`);
  if (!isSeverity(severity)) throw new LintPolicyError(`${where}.severity must be ${LINT_POLICY_SEVERITIES.join(", ")}`);
  for (const [key, text] of Object.entries({ message, ...(remediation === undefined ? {} : { remediation }) })) {
    if (typeof text !== "string" || text.trim() === "") throw new LintPolicyError(`${where}.${key} must be text`);
  }
  return {
    count,
    examples: parseExamples(examples, `${where}.examples`, { count, max, subject: known }),
    max,
    message: String(message),
    ...(remediation === undefined ? {} : { remediation: String(remediation) }),
    severity,
    subject: known,
  };
};

/**
 * Check a package manifest from YAML or JSON. Every example is judged here, so
 * a rule that does not do what its package says is an error before it is used.
 */
export const parseLintPackage = (input: unknown): ParsedLintPackage => {
  const manifest = checkKeys(input, "the package", ["version", "namespace", "rules", "presets"]);
  if (manifest.version !== 1) {
    throw new LintPolicyError(`the package has version ${JSON.stringify(manifest.version)}, and this Skillset reads version 1; use a package or a Skillset that match`);
  }
  const namespace = parseNamespace(manifest.namespace, "namespace");
  const { presets = {}, rules = {} } = manifest;
  if (!isPolicyRecord(rules)) throw new LintPolicyError("rules must be a mapping");
  if (!isPolicyRecord(presets)) throw new LintPolicyError("presets must be a mapping");
  const parsedRules = Object.fromEntries(Object.keys(rules).toSorted().map((id) =>
    [parseName(id, namespace, `rules.${id}`), parseRule(rules[id], `rules.${id}`)] as const
  ));
  const registry = {
    ...policyRules,
    ...Object.fromEntries(Object.entries(parsedRules).map(([id, rule]) => [id, policyRuleOf(rule)] as const)),
  };
  const parsedPresets = Object.fromEntries(Object.keys(presets).toSorted().map((name) => {
    const where = `presets.${name}`;
    if (Object.hasOwn(parsedRules, parseName(name, namespace, where))) throw new LintPolicyError(`${name} is both a rule and a preset`);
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
