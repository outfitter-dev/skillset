import type {
  LintPackagePresets,
  LintPackageRules,
  LintPolicy,
  LintPolicyReference,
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
  ],
  packages: { example: "./lint/example" },
  rules: { "example/few-plugins": "off", "skill/body-lines": { max: 60 } },
  version: 1,
} satisfies ExamplePolicy;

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
] as const;
