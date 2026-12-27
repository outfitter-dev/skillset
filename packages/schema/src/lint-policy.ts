import { isSchemaRecord } from "./json";
import type { CountFacts, LintScope } from "./lint-facts";

// A rule can only request counts available on its subject.
export type CountRule = {
  [K in keyof CountFacts]: {
    readonly subject: K;
    readonly fact: keyof CountFacts[K];
  };
}[keyof CountFacts];

export const countRules = {
  "plugin/discovery-budget": { fact: "discoveryCharacters", subject: "plugin" },
  "plugin/skill-count": { fact: "skillCount", subject: "plugin" },
  "skill/body-characters": { fact: "bodyCharacters", subject: "skill" },
  "skill/body-lines": { fact: "bodyLines", subject: "skill" },
  "skill/description-budget": { fact: "descriptionCharacters", subject: "skill" },
  "workspace/plugin-count": { fact: "pluginCount", subject: "workspace" },
} as const satisfies Record<string, CountRule>;

/**
 * A rule a policy can set. One without a `fact` has no limit, only a severity.
 * The subject `any` is every kind of unit.
 */
export type PolicyRule = CountRule | { readonly fact?: never; readonly subject: "any" | keyof CountFacts };
type PolicyRules = Readonly<Record<string, PolicyRule>>;

/** Every rule a policy can set, by the kind of unit it judges. */
export const policyRules = {
  ...countRules,
  "eval/skill-coverage": { subject: "skill" },
  "skill/duplicate-description": { subject: "skill" },
  "workspace/grant-widened": { subject: "any" },
  "workspace/output-degraded": { subject: "any" },
  "workspace/output-unproven": { subject: "any" },
  "workspace/output-unsupported": { subject: "any" },
} as const satisfies PolicyRules;

/** The presets every policy can extend by name. */
export const LINT_PRESETS = ["lean", "portable", "strict"] as const;

/** What `extends` can name: a built-in preset, a policy file, or one of `Presets` from a declared package. */
export type LintPolicyReference<Presets extends string = never> =
  | (typeof LINT_PRESETS)[number]
  | Presets
  | `./${string}`
  | `../${string}`;

/**
 * Where a policy gets a package of rules and presets: a directory in the
 * workspace, as a `./` or `../` path from the file that names it, or a package
 * in the workspace's `node_modules` at one exact version.
 */
export type LintPackageRef =
  | { readonly name: string; readonly version: string }
  | string;

export const LINT_POLICY_SEVERITIES = ["off", "warning", "error"] as const;
export type LintPolicySeverity = (typeof LINT_POLICY_SEVERITIES)[number];

/** One rule's options. Each one that is missing keeps the value set before it. */
export interface LintRuleOptions {
  readonly max?: number;
  readonly severity?: LintPolicySeverity;
}

type AuthoredOptions<Rule extends PolicyRule> = Rule extends CountRule
  ? LintRuleOptions
  : { readonly severity: LintPolicySeverity };

type AuthoredRules<R extends PolicyRules> = {
  readonly [Id in keyof R]?: AuthoredOptions<R[Id]> | LintPolicySeverity;
};

/** Settings for some paths. Patterns match a unit's authored path from the workspace root. */
export interface LintPolicyOverride<R extends PolicyRules = typeof policyRules> {
  readonly exclude?: readonly string[];
  readonly files: readonly string[];
  readonly rules: AuthoredRules<R>;
}

/** A policy as people write it, in YAML, JSON or TypeScript. */
export interface LintPolicy<R extends PolicyRules = typeof policyRules, Extends extends string = string> {
  /**
   * Built-in presets by name, presets of a declared package as
   * `<namespace>/<name>`, and other policies as `./` or `../` paths from this file.
   */
  readonly extends?: readonly Extends[];
  readonly overrides?: readonly LintPolicyOverride<R>[];
  /** Packages by the namespace each one declares. */
  readonly packages?: Readonly<Record<string, LintPackageRef>>;
  readonly rules?: AuthoredRules<R>;
  readonly version: 1;
}

type ParsedRules<R extends PolicyRules> = { readonly [Id in keyof R]?: LintRuleOptions };

/** A checked policy with every shorthand expanded. It is also a valid `LintPolicy`. */
export interface ParsedLintPolicy<R extends PolicyRules = typeof policyRules> {
  readonly extends: readonly string[];
  readonly overrides: readonly {
    readonly exclude: readonly string[];
    readonly files: readonly string[];
    readonly rules: ParsedRules<R>;
  }[];
  readonly packages: Readonly<Record<string, LintPackageRef>>;
  readonly rules: ParsedRules<R>;
  readonly version: 1;
}

/** A policy that cannot be used as written. The message says what to change, not in which file. */
export class LintPolicyError extends Error {
  override readonly name = "LintPolicyError";
}

// Tagged YAML collections such as !!omap have entries invisible to Object.keys.
export const isPolicyRecord = (value: unknown): value is Record<string, unknown> =>
  isSchemaRecord(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

export const isSeverity = (value: unknown): value is LintPolicySeverity =>
  LINT_POLICY_SEVERITIES.some((severity) => severity === value);

export const checkKeys = (value: unknown, where: string, allowed: readonly string[]): Record<string, unknown> => {
  if (!isPolicyRecord(value)) {
    throw new LintPolicyError(`${where} must be a mapping`);
  }
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) {
    throw new LintPolicyError(`${where} has an unknown key ${JSON.stringify(unknown)}; expected ${allowed.join(", ")}`);
  }
  return value;
};

const parseStrings = (value: unknown, where: string): readonly string[] => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new LintPolicyError(`${where} must be a list of strings`);
  }
  return value;
};

/**
 * One spelling for each pattern, so that every authoring format matches alike.
 * A pattern that a matcher would quietly read as literal text is an error.
 */
const parsePattern = (pattern: string, where: string): string => {
  const fail = (reason: string): never => {
    throw new LintPolicyError(`${where} has an invalid pattern ${JSON.stringify(pattern)}: ${reason}`);
  };
  if (pattern.trim() !== pattern || pattern === "") fail("it is empty or has spaces around it");
  if (pattern.includes("\\")) fail("separate directories with /");
  if (/^(?:\/|[a-z]:)/iu.test(pattern)) fail("write it from the workspace root");
  if (/[[\]]/u.test(pattern)) fail("[ and ] are not supported");
  let depth = 0;
  for (const character of pattern) {
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    if (depth < 0) break;
    if (depth > 0 && character === "/") fail("braces hold part of one name; list each path as its own pattern");
  }
  if (depth !== 0) fail("its braces do not match");
  const parts = pattern.split("/");
  const directory = parts.at(-1) === "";
  if (directory) parts.pop();
  const kept = parts.filter((part) => part !== ".");
  if (kept.includes("..") || /[{,]\.\.?[,}]/u.test(pattern)) fail("it leaves the workspace, or names a directory as . inside braces");
  if (kept.includes("")) fail("it has an empty directory name");
  if (kept.some((part) => part.includes("**") && part !== "**")) fail("** must be a whole directory name");
  // A trailing slash means everything below, as it does in .gitignore.
  const normalized = [...kept, ...(directory ? ["**"] : [])].join("/");
  if (normalized.startsWith("!")) fail("list paths to leave out under exclude");
  return normalized === "" ? fail("it names no path") : normalized;
};

const parseOptions = (value: unknown, where: string, hasLimit: boolean): LintRuleOptions => {
  if (isSeverity(value)) return { severity: value };
  const expected = `expected ${LINT_POLICY_SEVERITIES.join(", ")}, or a mapping with severity${hasLimit ? " or max" : ""}`;
  if (!isPolicyRecord(value)) {
    throw new LintPolicyError(`${where} is not a rule setting; ${expected}`);
  }
  const { max, severity } = checkKeys(value, where, hasLimit ? ["severity", "max"] : ["severity"]);
  if (max === undefined && severity === undefined) {
    throw new LintPolicyError(`${where} sets nothing; ${expected}`);
  }
  if (severity !== undefined && !isSeverity(severity)) {
    throw new LintPolicyError(`${where}.severity must be ${LINT_POLICY_SEVERITIES.join(", ")}`);
  }
  if (max !== undefined && (typeof max !== "number" || !Number.isSafeInteger(max) || max < 0)) {
    throw new LintPolicyError(`${where}.max must be a nonnegative integer`);
  }
  return { ...(max === undefined ? {} : { max }), ...(severity === undefined ? {} : { severity }) };
};

const parseRules = <R extends PolicyRules>(value: unknown, where: string, registry: R): ParsedRules<R> => {
  if (!isPolicyRecord(value)) {
    throw new LintPolicyError(`${where} must be a mapping`);
  }
  const entries = Object.keys(value).toSorted().map((id) => {
    const rule = Object.hasOwn(registry, id) ? registry[id] : undefined;
    if (rule === undefined) {
      throw new LintPolicyError(`${where} names ${JSON.stringify(id)}, which a policy cannot set; expected ${Object.keys(registry).toSorted().join(", ")}, or a rule of a package listed under packages`);
    }
    return [id, parseOptions(value[id], `${where}.${id}`, rule.fact !== undefined)] as const;
  });
  return Object.fromEntries(entries) as ParsedRules<R>;
};

const SCOPES = { eval: true, plugin: true, rules: true, skill: true, workspace: true } as const satisfies Record<LintScope, true>;
export const LINT_SCOPES: readonly string[] = Object.keys(SCOPES);

/** A namespace is never a scope, so a package rule cannot take a built-in rule's name. */
export const parseNamespace = (namespace: unknown, where: string): string => {
  if (typeof namespace !== "string" || !/^[a-z][a-z0-9-]*$/u.test(namespace)) {
    throw new LintPolicyError(`${where} ${JSON.stringify(namespace)} must be lowercase letters, digits and hyphens, and start with a letter`);
  }
  if (Object.hasOwn(SCOPES, namespace)) {
    throw new LintPolicyError(`${where} ${JSON.stringify(namespace)} is taken by the built-in rules; choose another`);
  }
  return namespace;
};

export const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
export const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

/**
 * The packages a policy declares. They are read on their own, because the
 * rules a policy can set are only known once its packages are.
 */
export const parseLintPackageRefs = (input: unknown): ParsedLintPolicy["packages"] => {
  const declared = isPolicyRecord(input) ? input.packages : undefined;
  if (declared === undefined) return {};
  if (!isPolicyRecord(declared)) throw new LintPolicyError("packages must be a mapping from a namespace to a package");
  return Object.fromEntries(Object.keys(declared).toSorted().map((key): [string, LintPackageRef] => {
    const where = `packages.${key}`;
    const namespace = parseNamespace(key, "the namespace");
    const value = declared[key];
    if (typeof value === "string") {
      if (!/^\.\.?\//u.test(value) || value.includes("\\")) {
        throw new LintPolicyError(`${where} must be a directory that starts with ./ or ../ and uses /, or a mapping with name and version`);
      }
      return [namespace, value];
    }
    const { name, version } = checkKeys(value, where, ["name", "version"]);
    if (typeof name !== "string" || !PACKAGE_NAME_PATTERN.test(name)) {
      throw new LintPolicyError(`${where}.name must be a package name, such as team-lint-rules or @team/lint-rules`);
    }
    if (typeof version !== "string" || !EXACT_VERSION_PATTERN.test(version)) {
      throw new LintPolicyError(`${where}.version must be one exact version, such as 1.2.0; a range or tag does not say which rules apply`);
    }
    return [namespace, { name, version }];
  }));
};

/** Check a policy from any authoring format, and expand it to one form. */
export const parseLintPolicy = <R extends PolicyRules>(input: unknown, registry: R): ParsedLintPolicy<R> => {
  const policy = checkKeys(input, "the policy", ["version", "packages", "extends", "rules", "overrides"]);
  if (policy.version !== 1) {
    throw new LintPolicyError("the policy must have version: 1");
  }
  // A default only stands in for a missing key: a blank one is null, and an error.
  const { extends: parents = [], overrides = [], rules = {} } = policy;
  if (!Array.isArray(overrides)) {
    throw new LintPolicyError("overrides must be a list");
  }
  return {
    extends: parseStrings(parents, "extends"),
    overrides: overrides.map((item: unknown, index) => {
      const where = `overrides[${index}]`;
      const override = checkKeys(item, where, ["files", "exclude", "rules"]);
      const patterns = (key: "exclude" | "files") =>
        parseStrings(override[key] === undefined ? [] : override[key], `${where}.${key}`).map((pattern) => parsePattern(pattern, `${where}.${key}`));
      const files = patterns("files");
      if (files.length === 0) {
        throw new LintPolicyError(`${where}.files must list at least one pattern`);
      }
      return { exclude: patterns("exclude"), files, rules: parseRules(override.rules, `${where}.rules`, registry) };
    }),
    packages: parseLintPackageRefs(policy),
    rules: parseRules(rules, "rules", registry),
    version: 1,
  };
};
