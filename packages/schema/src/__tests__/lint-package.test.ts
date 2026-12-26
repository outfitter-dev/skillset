import { describe, expect, test } from "bun:test";

import { parseLintPackage } from "../lint-package";
import { parseLintPackageRefs, parseLintPolicy, policyRules } from "../lint-policy";

const RULE = {
  count: "bodyCharacters",
  examples: [{ expect: "pass", facts: { bodyCharacters: 10 } }, { expect: "finding", facts: { bodyCharacters: 11 } }],
  max: 10,
  message: "Too long",
  subject: "skill",
};
const pack = (extra: object = {}) => ({ namespace: "acme", rules: { "acme/short": RULE }, version: 1, ...extra });
const withRule = (change: object) => pack({ rules: { "acme/short": { ...RULE, ...change } } });
const withExamples = (...examples: object[]) => withRule({ examples });

describe("lint package manifest", () => {
  test("a rule gets its default severity, and a preset is a parsed policy", () => {
    const parsed = parseLintPackage(pack({
      presets: {
        "acme/base": { rules: { "acme/short": "error", "skill/body-lines": { max: 5 } } },
        "acme/team": { extends: ["strict", "acme/base"], overrides: [{ files: ["drafts/"], rules: { "acme/short": "off" } }] },
      },
    }));
    expect(parsed.rules["acme/short"]).toEqual({ ...RULE, severity: "warning" } as never);
    expect(parsed.presets["acme/team"]).toEqual({
      extends: ["strict", "acme/base"],
      overrides: [{ exclude: [], files: ["drafts/**"], rules: { "acme/short": { severity: "off" } } }],
      rules: {},
    });
    expect(parseLintPackage({ namespace: "acme", version: 1 })).toEqual({ namespace: "acme", presets: {}, rules: {}, version: 1 });
  });

  test.each([
    ["a later schema", pack({ version: 2 }), "the package has version 2, and this Skillset reads version 1"],
    ["no schema version", { namespace: "acme" }, "the package has version undefined"],
    ["an unknown key", pack({ dependencies: {} }), `the package has an unknown key "dependencies"`],
    ["a namespace that is a built-in scope", pack({ namespace: "skill" }), `namespace "skill" is taken by the built-in rules`],
    ["a namespace with a slash", pack({ namespace: "acme/x" }), "must be lowercase letters, digits and hyphens"],
    ["a rule under a built-in name", pack({ rules: { "skill/body-lines": RULE } }), "rules.skill/body-lines must be named acme/<name>"],
    ["a rule under another namespace", pack({ rules: { "other/short": RULE } }), "rules.other/short must be named acme/<name>"],
    ["a rule without a namespace", pack({ rules: { short: RULE } }), "rules.short must be named acme/<name>"],
    ["a subject that has no counts here", withRule({ subject: "rules" }), "subject must be plugin, skill, workspace"],
    ["a count of another subject", withRule({ count: "skillCount" }), "count must be a count of a skill; expected bodyCharacters"],
    ["a text fact", withRule({ count: "description" }), "count must be a count of a skill"],
    ["no limit", withRule({ max: undefined }), "rules.acme/short.max must be a nonnegative integer"],
    ["an unknown severity", withRule({ severity: "warn" }), "severity must be off, warning, error"],
    ["no message", withRule({ message: " " }), "rules.acme/short.message must be text"],
    ["an unknown rule key", withRule({ when: {} }), `rules.acme/short has an unknown key "when"`],
    ["no examples", withRule({ examples: undefined }), "rules.acme/short.examples must be a list"],
    ["only passing examples", withExamples(RULE.examples[0] ?? {}), "must have an example that expects a finding"],
    ["only failing examples", withExamples(RULE.examples[1] ?? {}), "must have an example that expects a pass"],
    ["an example that should fail and passes", withExamples({ expect: "finding", facts: { bodyCharacters: 10 } }), "examples[0] expects a finding, but bodyCharacters 10 is within the limit of 10"],
    ["an example that should pass and fails", withExamples({ expect: "pass", facts: { bodyCharacters: 11 } }), "examples[0] expects a pass, but bodyCharacters 11 is over the limit of 10"],
    ["an example judged by its own limit", withExamples({ expect: "pass", facts: { bodyCharacters: 11 }, options: { max: 5 } }), "is over the limit of 5"],
    ["an example without the rule's count", withExamples({ expect: "pass", facts: { bodyLines: 1 } }), "facts must give bodyCharacters"],
    ["an example with an unknown fact", withExamples({ expect: "pass", facts: { bodyCharacters: 1, words: 1 } }), `facts names "words", which a skill does not have`],
    ["an example with a fraction", withExamples({ expect: "pass", facts: { bodyCharacters: 0.5 } }), "must be a nonnegative integer"],
    ["a preset under another namespace", pack({ presets: { base: {} } }), "presets.base must be named acme/<name>"],
    ["a preset named as a rule", pack({ presets: { "acme/short": {} } }), "acme/short is both a rule and a preset"],
    ["a preset that sets an unknown rule", pack({ presets: { "acme/base": { rules: { "acme/typo": "off" } } } }), `presets.acme/base: rules names "acme/typo", which a policy cannot set`],
    ["a preset that extends a file", pack({ presets: { "acme/base": { extends: ["./team.yaml"] } } }), "presets.acme/base: extends ./team.yaml; a preset can extend only lean, portable, strict"],
    ["a preset that extends another package's", pack({ presets: { "acme/base": { extends: ["team/base"] }, "acme/more": {} } }), "presets.acme/base: extends team/base; a preset can extend only lean, portable, strict, acme/more"],
    ["a preset with packages of its own", pack({ presets: { "acme/base": { packages: {} } } }), `presets.acme/base has an unknown key "packages"`],
  ])("%s is an error", (_name, manifest, message) => {
    expect(() => parseLintPackage(manifest)).toThrow(message);
  });
});

describe("packages in a policy", () => {
  test("a directory is a path, and a pinned package has a name and one version", () => {
    const packages = { acme: "./lint/acme", team: { name: "@team/lint-rules", version: "1.2.0-rc.1" } };
    const parsed = parseLintPolicy({ packages, version: 1 }, policyRules);
    expect(parsed.packages).toEqual(packages);
    expect(parseLintPolicy(parsed, policyRules)).toEqual(parsed);
  });

  test.each([
    ["a list", [], "packages must be a mapping"],
    ["a bare name", { acme: "acme-rules" }, "packages.acme must be a directory that starts with ./ or ../"],
    ["a Windows path", { acme: ".\\lint" }, "packages.acme must be a directory"],
    ["a range", { acme: { name: "acme-rules", version: "^1.2.0" } }, "packages.acme.version must be one exact version"],
    ["a tag", { acme: { name: "acme-rules", version: "latest" } }, "packages.acme.version must be one exact version"],
    ["no version", { acme: { name: "acme-rules" } }, "packages.acme.version must be one exact version"],
    ["a name that is a path", { acme: { name: "../acme", version: "1.0.0" } }, "packages.acme.name must be a package name"],
    ["a namespace that is a built-in scope", { plugin: "./lint" }, `the namespace "plugin" is taken by the built-in rules`],
    ["an unknown key", { acme: { name: "acme-rules", url: "https://example.com", version: "1.0.0" } }, `packages.acme has an unknown key "url"`],
  ])("%s is an error", (_name, packages, message) => {
    expect(() => parseLintPackageRefs({ packages })).toThrow(message);
  });
});
