import { lintFacts } from "./lint-facts";
import type { LintFactId, LintPhase } from "./lint-facts";
import { LINT_PACKAGE_SUBJECTS } from "./lint-package";
import {
  EXACT_VERSION_PATTERN,
  LINT_POLICY_SEVERITIES,
  LINT_PRESETS,
  LINT_SCOPES,
  PACKAGE_NAME_PATTERN,
  policyRules,
} from "./lint-policy";
import { LINT_COMPARISONS, LINT_HEADING_LEVELS, LINT_WHEN_LIMITS, lintFactNames } from "./lint-when";
import type { SchemaJsonRecord } from "./types";

/**
 * JSON Schemas for the lint files, for completion and early errors in an
 * editor. The parsers in `lint-policy.ts` and `lint-package.ts` decide what is
 * valid. A schema accepts everything they accept, and can't refuse what
 * depends on another part of the file, such as whether a package rule exists.
 */

type Subject = (typeof LINT_PACKAGE_SUBJECTS)[number];
type Kind = Parameters<typeof lintFactNames>[1];

const strict = (properties: SchemaJsonRecord, required: readonly string[] = []): SchemaJsonRecord => ({
  additionalProperties: false,
  properties,
  ...(required.length === 0 ? {} : { required: [...required] }),
  type: "object",
});
const list = (items: SchemaJsonRecord, minItems?: number): SchemaJsonRecord => ({ items, ...(minItems === undefined ? {} : { minItems }), type: "array" });

const count: SchemaJsonRecord = { maximum: Number.MAX_SAFE_INTEGER, minimum: 0, type: "integer" };
const severity: SchemaJsonRecord = { description: "off, or how a finding is reported. An error fails the lint check.", enum: [...LINT_POLICY_SEVERITIES] };
const max: SchemaJsonRecord = { ...count, description: "The largest value that passes." };
const text: SchemaJsonRecord = { pattern: "\\S", type: "string" };
/** Text as facts hold it: not blank, with no space around it. */
const factText: SchemaJsonRecord = { pattern: "^\\S(?:[\\s\\S]*\\S)?$", type: "string" };

// A package can't take a scope as its namespace, so a mistyped built-in name matches neither.
const NAMESPACE = `(?!(?:${LINT_SCOPES.join("|")})(?:/|$))[a-z][a-z0-9-]*`;
const PACKAGE_MEMBER = `^${NAMESPACE}/[a-z0-9][a-z0-9-]*$`;

const settings: SchemaJsonRecord = {
  additionalProperties: false,
  description: "Rules by name, each with a severity or a mapping. A rule from a declared package is <namespace>/<name>.",
  patternProperties: { [PACKAGE_MEMBER]: { $ref: "#/$defs/limited" } },
  properties: Object.fromEntries(
    Object.entries(policyRules).map(([id, rule]) => [id, { $ref: "fact" in rule ? "#/$defs/limited" : "#/$defs/unlimited" }])
  ),
  type: "object",
};

const pattern: SchemaJsonRecord = {
  pattern: "^(?!!|/|[A-Za-z]:)(?!.*//)(?!(?:.*/)?\\.\\.(?:/|$))[^\\s\\\\[\\]](?:[^\\\\[\\]]*[^\\s\\\\[\\]])?$",
  type: "string",
};

const overrides: SchemaJsonRecord = {
  ...list(strict({
    exclude: { ...list(pattern), description: "Paths to leave out of files." },
    files: { ...list(pattern, 1), description: "Authored paths from the workspace root. ** is any number of directories, and a trailing / is everything below." },
    rules: settings,
  }, ["files", "rules"])),
  description: "Settings for some paths. A later one replaces an earlier one.",
};

const settingDefs: SchemaJsonRecord = {
  limited: { anyOf: [severity, { ...strict({ max, severity }), minProperties: 1 }] },
  unlimited: { anyOf: [severity, strict({ severity }, ["severity"])] },
};

const presetNames: SchemaJsonRecord = { enum: [...LINT_PRESETS] };
const packagePreset: SchemaJsonRecord = { pattern: PACKAGE_MEMBER, type: "string" };

export const lintPolicySchema: SchemaJsonRecord = {
  ...strict({
    extends: {
      ...list({ anyOf: [presetNames, packagePreset, { pattern: "^\\.\\.?/[^\\\\]*\\.(?:yaml|json)$", type: "string" }] }),
      description: "Built-in presets by name, presets of a declared package as <namespace>/<name>, and other .yaml or .json policy files as ./ or ../ paths from this file.",
    },
    overrides,
    packages: {
      additionalProperties: false,
      description: "Packages of rules and presets, by the namespace each one declares.",
      patternProperties: {
        [`^${NAMESPACE}$`]: {
          anyOf: [
            { description: "A directory in the workspace, as a ./ or ../ path from this file.", pattern: "^\\.\\.?/[^\\\\]*$", type: "string" },
            strict({
              name: { description: "A package in the workspace's node_modules.", pattern: PACKAGE_NAME_PATTERN.source, type: "string" },
              version: { description: "One exact version, not a range or a tag.", pattern: EXACT_VERSION_PATTERN.source, type: "string" },
            }, ["name", "version"]),
          ],
        },
      },
      type: "object",
    },
    rules: settings,
    version: { const: 1 },
  }, ["version"]),
  $defs: settingDefs,
};

/** The facts of one kind that a subject has, grouped by the phases they are measured in. */
const factGroups = (subject: Subject, kind: Kind): readonly { readonly names: readonly string[]; readonly phases: readonly LintPhase[] }[] => {
  const groups = new Map<string, { readonly names: string[]; readonly phases: readonly LintPhase[] }>();
  for (const name of lintFactNames(subject, kind)) {
    const { phases } = lintFacts[`${subject}/${name}` as LintFactId];
    const group = groups.get(phases.join()) ?? { names: [], phases };
    group.names.push(name);
    groups.set(phases.join(), group);
  }
  return [...groups.values()];
};

const conditionOf = (subject: Subject): SchemaJsonRecord => {
  const self: SchemaJsonRecord = { $ref: `#/$defs/${subject}When` };
  // A fact measured in both phases must say which one.
  const leaves = (kind: Kind, properties: (names: readonly string[]) => SchemaJsonRecord, key: string, tests?: readonly string[]) =>
    factGroups(subject, kind).map(({ names, phases }): SchemaJsonRecord => ({
      ...strict({ ...properties(names), phase: { enum: [...phases] } }, [key, ...(phases.length > 1 ? ["phase"] : [])]),
      ...(tests === undefined ? {} : { oneOf: tests.map((test) => ({ required: [test] })) }),
    }));
  return {
    anyOf: [
      ...leaves("number", (names) => ({
        ...Object.fromEntries(LINT_COMPARISONS.map((operator) => [operator, operator === "gt" ? { anyOf: [{ const: "max" }, count] } : count])),
        fact: { enum: [...names] },
      }), "fact", LINT_COMPARISONS),
      ...leaves("text", (names) => ({ equals: factText, present: { type: "boolean" }, property: { enum: [...names] } }), "property", ["equals", "present"]),
      ...leaves("headings", () => ({
        heading: { maxLength: LINT_WHEN_LIMITS.headingCharacters, pattern: "^\\S(?:[^\\r\\n]*\\S)?$", type: "string" },
        level: { enum: [...LINT_HEADING_LEVELS] },
      }), "heading"),
      strict({ all: list(self, 1) }, ["all"]),
      strict({ any: list(self, 1) }, ["any"]),
      strict({ not: self }, ["not"]),
    ],
  };
};

/** A file from the workspace root: no empty, `.` or `..` part, and no backslash. */
const PROMISE_PATH = String.raw`^(?!\.{1,2}(/|$))[^/\\]+(/(?!\.{1,2}(/|$))[^/\\]+)*$`;

const examplesOf = (properties: SchemaJsonRecord, required: readonly string[]): SchemaJsonRecord => ({
  ...list({
    ...strict({
      ...properties,
      expect: { enum: ["finding", "pass"] },
      name: { type: "string" },
      options: strict({ max }),
      path: { description: "Where the unit would be, from the workspace root. Only with promise.", pattern: PROMISE_PATH, type: "string" },
      promise: { const: "policy", description: "Promise that this passes every rule of a policy that has the rule on. skillset trial checks it." },
    }, ["expect", ...required]),
    // A promise is about a pass, under the options that the policy sets.
    allOf: [
      { anyOf: [{ not: { required: ["path"] } }, { required: ["promise"] }] },
      { anyOf: [{ not: { required: ["promise"] } }, { not: { required: ["options"] }, properties: { expect: { const: "pass" } } }] },
    ],
  }),
  // A rule needs an example of each.
  allOf: ["finding", "pass"].map((expect) => ({ contains: { properties: { expect: { const: expect } }, required: ["expect"], type: "object" } })),
  description: "Cases the rule must judge as stated: at least one finding and one pass.",
});

/** One value for every phase, or one for each phase named. `null` says it doesn't exist. */
const exampleValue = (value: SchemaJsonRecord, phases: readonly LintPhase[]): SchemaJsonRecord => ({
  anyOf: [value, { type: "null" }, strict(Object.fromEntries(phases.map((phase) => [phase, { anyOf: [value, { type: "null" }] }])))],
});

const exampleValues = (subject: Subject, kind: Kind, value: SchemaJsonRecord): SchemaJsonRecord =>
  Object.fromEntries(factGroups(subject, kind).flatMap(({ names, phases }) => names.map((name) => [name, exampleValue(value, phases)])));

const rulesOf = (subject: Subject): readonly SchemaJsonRecord[] => {
  const counts = lintFactNames(subject, "number");
  const shared: SchemaJsonRecord = {
    max,
    message: { ...text, description: "What is wrong. The finding adds the measured value and the limit." },
    remediation: { ...text, description: "What to do about it." },
    severity,
    subject: { const: subject },
  };
  const [headings] = factGroups(subject, "headings");
  return [
    strict({
      ...shared,
      count: { description: "The number to judge. The rule reports a unit whose count is over max.", enum: [...counts] },
      examples: examplesOf({ facts: strict(Object.fromEntries(counts.map((name) => [name, count]))) }, ["facts"]),
    }, ["subject", "count", "max", "message", "examples"]),
    strict({
      ...shared,
      examples: examplesOf({
        ...(headings === undefined ? {} : { body: exampleValue({ type: "string" }, headings.phases) }),
        facts: strict(exampleValues(subject, "number", count)),
        properties: strict(exampleValues(subject, "text", factText)),
      }, []),
      when: { $ref: `#/$defs/${subject}When`, description: "A condition. The rule reports each unit it is true for." },
    }, ["subject", "when", "message", "examples"]),
  ];
};

export const lintPackageSchema: SchemaJsonRecord = {
  ...strict({
    namespace: { description: "The prefix of every rule and preset here. A policy names the package by it.", pattern: `^${NAMESPACE}$`, type: "string" },
    presets: {
      additionalProperties: false,
      description: "Presets by full name, <namespace>/<name>. Each selects rules and sets them.",
      patternProperties: {
        [PACKAGE_MEMBER]: strict({
          extends: { ...list({ anyOf: [presetNames, packagePreset] }), description: "Built-in presets, and other presets of this package." },
          overrides,
          rules: settings,
        }),
      },
      type: "object",
    },
    rules: {
      additionalProperties: false,
      description: "Rules by full name, <namespace>/<name>.",
      patternProperties: { [PACKAGE_MEMBER]: { anyOf: LINT_PACKAGE_SUBJECTS.flatMap(rulesOf) } },
      type: "object",
    },
    version: { const: 1 },
  }, ["version", "namespace"]),
  $defs: {
    ...settingDefs,
    ...Object.fromEntries(LINT_PACKAGE_SUBJECTS.map((subject) => [`${subject}When`, conditionOf(subject)])),
  },
};
