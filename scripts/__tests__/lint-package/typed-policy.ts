import type {
  LintPackagePresets,
  LintPackageRule,
  LintPackageRules,
  LintPolicy,
  LintPolicyReference,
  LintWhen,
  policyRules,
} from "@skillset/schema";

import type manifest from "./fixture/skillset.lint-package.json";

type Manifest = typeof manifest;

/** A policy that can name this package's rules and presets beside the built-in ones. */
export type ExamplePolicy = LintPolicy<
  typeof policyRules & LintPackageRules<Manifest>,
  LintPolicyReference<LintPackagePresets<Manifest>>
>;

export const policy = {
  extends: ["example/recommended", "example/strict"],
  overrides: [
    {
      files: [".skillset/plugins/kit/skills/guide/"],
      rules: { "example/short-body": { max: 100_000 } },
    },
    {
      files: [".skillset/plugins/kit/skills/notes/"],
      rules: { "example/usage-heading": "warning" },
    },
  ],
  packages: { example: "./lint/example" },
  rules: {
    "example/expanded-body": { max: 800 },
    "example/few-plugins": "off",
    "skill/body-lines": { max: 60 },
  },
  version: 1,
} satisfies ExamplePolicy;

/**
 * Two of the fixture's rules as an author types them. The manifest holds the
 * same data, and the test compares them, so the typed form and the file agree.
 */
export const typedRules = {
  "example/expanded-body": {
    examples: [
      {
        expect: "pass",
        facts: { bodyCharacters: { rendered: 12_000, source: 900 } },
        name: "at the limit once includes expand",
      },
      {
        expect: "finding",
        facts: { bodyCharacters: { rendered: 12_001, source: 900 } },
        name: "small as authored, one over once includes expand",
      },
      {
        expect: "pass",
        facts: { bodyCharacters: 12_001 },
        name: "under a raised limit",
        options: { max: 20_000 },
      },
    ],
    max: 12_000,
    message: "A skill should stay small after its includes expand",
    remediation: "Link the largest include instead of including it.",
    subject: "skill",
    when: { fact: "bodyCharacters", gt: "max", phase: "rendered" },
  },
  "example/shared-reach": {
    examples: [
      {
        expect: "pass",
        facts: { sharedReaderCount: 5 },
        name: "five units read the file",
      },
      {
        expect: "finding",
        facts: { sharedReaderCount: 6 },
        name: "six units read the file",
      },
    ],
    max: 5,
    message: "A change to one shared file reaches many units",
    remediation: "Split the file, or raise the limit to accept the reach.",
    subject: "workspace",
    when: { fact: "sharedReaderCount", gt: "max" },
  },
} satisfies Record<string, LintPackageRule>;

// Checked by tsc: a condition takes only the keys and operators the language has.
export const rejectedRules = [
  {
    ...typedRules["example/shared-reach"],
    // @ts-expect-error a condition cannot hold code
    when: { script: "facts.sharedReaderCount > 5" },
  } satisfies LintPackageRule,
  {
    ...typedRules["example/shared-reach"],
    // @ts-expect-error a limit is a number or max, not an expression
    when: { fact: "sharedReaderCount", gt: "max * 2" },
  } satisfies LintPackageRule,
  {
    ...typedRules["example/shared-reach"],
    // @ts-expect-error a property is tested for one exact text, not a pattern
    when: { matches: "^MIT", property: "license" },
  } satisfies LintPackageRule,
] as const;

// Checked by tsc: each condition below must be a compile error.
export const rejectedConditions = [
  // @ts-expect-error a comparison has an operator
  { fact: "fileCount" } satisfies LintWhen,
  // @ts-expect-error and only one
  { fact: "fileCount", gt: "max", lt: 9 } satisfies LintWhen,
  // @ts-expect-error a test has one form
  { fact: "fileCount", gt: 1, heading: "Usage" } satisfies LintWhen,
  // @ts-expect-error a key belongs to its own form
  { fact: "fileCount", gt: 1, level: 2 } satisfies LintWhen,
  // @ts-expect-error a list is all or any, not both
  { all: [{ fact: "fileCount", gt: 1 }], any: [{ fact: "fileCount", gt: 2 }] } satisfies LintWhen,
  // @ts-expect-error a heading has a level from 1 to 6
  { heading: "Usage", level: 9, phase: "source" } satisfies LintWhen,
  // @ts-expect-error a list has at least one condition
  { all: [] } satisfies LintWhen,
  // @ts-expect-error a property has one test
  { equals: "MIT", phase: "source", present: true, property: "license" } satisfies LintWhen,
] as const;

// Checked by tsc: each line below must be a compile error.
export const rejected = [
  // @ts-expect-error the package has no such rule
  { ...policy, rules: { "example/typo": "off" } } satisfies ExamplePolicy,
  {
    ...policy,
    // @ts-expect-error a limit is a number
    rules: { "example/short-body": { max: "120" } },
  } satisfies ExamplePolicy,
  {
    ...policy,
    // @ts-expect-error a rule takes a severity and a limit, and nothing else
    rules: { "example/short-body": { min: 1 } },
  } satisfies ExamplePolicy,
  // @ts-expect-error the package has no such preset
  { ...policy, extends: ["example/typo"] } satisfies ExamplePolicy,
  // @ts-expect-error nor is it a built-in preset or a path
  { ...policy, extends: ["recommended"] } satisfies ExamplePolicy,
  {
    ...policy,
    // @ts-expect-error a rule whose condition reads no max takes only a severity
    rules: { "example/usage-heading": { max: 1 } },
  } satisfies ExamplePolicy,
] as const;
