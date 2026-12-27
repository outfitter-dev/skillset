import { describe, expect, test } from "bun:test";

import { describeLintRule, parseLintPackage, policyRuleOf } from "../lint-package";
import { parseLintPackageRefs, parseLintPolicy, policyRules } from "../lint-policy";
import { packageSchemaAccepts, policySchemaAccepts } from "./lint-schema-fixture";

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

// A rule with a condition. Its limit is the `max` that a comparison names.
const WHEN = {
  examples: [
    { expect: "pass", facts: { bodyCharacters: { rendered: 10, source: 10 } } },
    { expect: "finding", facts: { bodyCharacters: { rendered: 11, source: 4 } } },
  ],
  max: 10,
  message: "Too long once its includes expand",
  subject: "skill",
  when: { all: [{ fact: "bodyCharacters", lte: 10, phase: "source" }, { fact: "bodyCharacters", gt: "max", phase: "rendered" }] },
};
// One without a limit: a policy can set only its severity.
const LICENSED = {
  examples: [{ expect: "pass", properties: { license: "MIT" } }, { expect: "finding", properties: { license: null } }],
  message: "A shipped skill declares a license",
  subject: "skill",
  when: { phase: "source", present: false, property: "license" },
};
const TITLED = {
  examples: [{ body: "# Review\n\n## Usage\n", expect: "pass" }, { body: "# Review\n", expect: "finding" }],
  message: "A skill says how to use it",
  subject: "skill",
  when: { not: { heading: "Usage", level: 2, phase: "source" } },
};
const withWhen = (change: object, rule: object = WHEN) => pack({ rules: { "acme/short": { ...rule, ...change } } });
/** Stands in for the compiler's reader: every line that starts with `#` outside a fence is a heading. */
const readHeadings = (markdown: string) => {
  let fenced = false;
  return markdown.split("\n").flatMap((line, index) => {
    if (line.startsWith("```")) fenced = !fenced;
    const marks = /^#+/u.exec(line)?.[0];
    return fenced || marks === undefined ? [] : [{ level: marks.length, line: index + 1, text: line.slice(marks.length).trim() }];
  });
};

// The editor schema refuses the same input, except what depends on another part of the file.
const PARSER_ONLY = [
  "a rule under another namespace",
  "a preset named as a rule",
  "a preset that sets an unknown rule",
  "a preset that extends another package's",
  "a limit that nothing reads",
  "no limit for a condition that reads one",
  // Whether an example fits its rule is judged, not described.
  "an example that should fail and passes",
  "an example that should pass and fails",
  "an example judged by its own limit",
  "an example without the rule's count",
  "an example without a fact the rule reads",
  "an example without one phase the rule reads",
  "an example without the property the rule reads",
  "an example without the body the rule reads",
  "an example with an empty description",
  "an example with a limit the rule lacks",
  "an example that should pass and is reported",
  "an example that should be reported and passes",
  "an example the rule leaves out",
];
/** Gives a rule's examples both kinds, so that the schema can't refuse a case for a missing one. */
const withBothKinds = (manifest: ReturnType<typeof pack>) => {
  const rule = (manifest.rules as Record<string, { examples?: unknown }>)["acme/short"];
  if (!Array.isArray(rule?.examples)) return manifest;
  const examples = [...rule.examples, { expect: "finding", facts: {} }, { expect: "pass", facts: {} }];
  return { ...manifest, rules: { "acme/short": { ...rule, examples } } };
};
const schemaAccepts = (name: string, manifest: object) =>
  packageSchemaAccepts(name.startsWith("only ") || !("rules" in manifest) ? manifest : withBothKinds(manifest as ReturnType<typeof pack>));

describe("lint package manifest", () => {
  test("a rule gets its default severity, and a preset is a parsed policy", () => {
    const manifest = pack({
      presets: {
        "acme/base": { rules: { "acme/short": "error", "skill/body-lines": { max: 5 } } },
        "acme/team": { extends: ["strict", "acme/base"], overrides: [{ files: ["drafts/"], rules: { "acme/short": "off" } }] },
      },
    });
    const parsed = parseLintPackage(manifest);
    expect([packageSchemaAccepts(manifest), packageSchemaAccepts(parsed)]).toEqual([true, true]);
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
    ["both forms at once", withRule({ when: { fact: "bodyLines", gt: 1, phase: "source" } }), "rules.acme/short must have exactly one of count, when"],
    ["neither form", withRule({ count: undefined }), "rules.acme/short must have exactly one of count, when"],
    ["an unknown rule key", withRule({ script: "exit 1" }), `rules.acme/short has an unknown key "script"`],
    ["a count example with a missing value", withExamples({ expect: "pass", facts: { bodyCharacters: null } }), "facts.bodyCharacters must be a nonnegative integer"],
    ["a count example with a body", withExamples({ body: "# Title", expect: "pass", facts: { bodyCharacters: 1 } }), "examples[0] gives body, which a count rule does not read"],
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
  ])("%s is an error", (name, manifest, message) => {
    expect(() => parseLintPackage(manifest)).toThrow(message);
    expect(schemaAccepts(name, manifest)).toBe(PARSER_ONLY.includes(name));
  });
});

describe("example outcomes", () => {
  test("a reader is told what each example expected and got, and a wrong one no longer throws", () => {
    const wrong = { expect: "pass", facts: { bodyCharacters: 12 }, name: "too long to pass" };
    const manifest = withExamples(...RULE.examples, wrong);
    const outcomes: unknown[] = [];
    const parsed = parseLintPackage(manifest, undefined, (outcome) => void outcomes.push(outcome));

    expect(Object.keys(parsed.rules)).toEqual(["acme/short"]);
    expect(outcomes).toEqual([
      { actual: "pass", expect: "pass", index: 0, ruleId: "acme/short" },
      { actual: "finding", expect: "finding", index: 1, ruleId: "acme/short" },
      { actual: "finding", expect: "pass", index: 2, name: "too long to pass", problem: "rules.acme/short.examples[2] expects a pass, but bodyCharacters 12 is over the limit of 10", ruleId: "acme/short" },
    ]);
    expect(() => parseLintPackage(manifest)).toThrow((outcomes[2] as { problem: string }).problem);
  });
});

describe("an example with a promise", () => {
  const promised = (extra: object) => withExamples(RULE.examples[1] ?? {}, { expect: "pass", facts: { bodyCharacters: 10 }, ...extra });

  test.each([{ promise: "policy" }, { path: ".skillset/skills/a/SKILL.md", promise: "policy" }, { path: "a/..b/.c", promise: "policy" }])("%j is read as written", (extra) => {
    const manifest = promised(extra);
    expect(parseLintPackage(manifest).rules["acme/short"]?.examples[1]).toMatchObject(extra);
    expect(packageSchemaAccepts(manifest)).toBe(true);
  });

  test.each([
    [{ promise: "preset" }, "promise must be policy"],
    [{ path: "a.md" }, "path is read only with promise: policy"],
    [{ expect: "finding", promise: "policy" }, "promise needs expect: pass"],
    [{ options: { max: 12 }, promise: "policy" }, "options can't be set with a promise"],
    ...["", "/a", "a//b", "a/", "./a", "a/../b", "..", "a\\b"].map((path) => [{ path, promise: "policy" }, "path must be a file from the workspace root"] as const),
  ] as const)("%j is refused by the reader and the editor schema", (extra, message) => {
    const manifest = promised(extra);
    expect(() => parseLintPackage(manifest)).toThrow(message);
    expect(packageSchemaAccepts(manifest)).toBe(false);
  });
});

describe("a rule with a condition", () => {
  test("is kept as written, and only one that reads max takes a limit", () => {
    const manifest = pack({ rules: { "acme/licensed": LICENSED, "acme/short": WHEN, "acme/titled": TITLED } });
    const { rules } = parseLintPackage(manifest, readHeadings);
    expect([packageSchemaAccepts(manifest), packageSchemaAccepts({ ...manifest, rules })]).toEqual([true, true]);
    expect(rules["acme/short"]).toEqual({ ...WHEN, severity: "warning" } as never);
    expect(rules["acme/licensed"]).toEqual({ ...LICENSED, severity: "warning" } as never);
    expect([policyRuleOf(rules["acme/short"]!), policyRuleOf(rules["acme/licensed"]!)]).toEqual([{ fact: "bodyCharacters", subject: "skill" }, { subject: "skill" }] as never);
    expect([describeLintRule(rules["acme/titled"]!), describeLintRule(RULE)]).toEqual([`not heading "Usage" at level 2 (source)`, "bodyCharacters"]);
    // A policy can tune the first, and can only turn the second on or off.
    const registry = { ...policyRules, ...Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, policyRuleOf(rule)])) };
    expect(parseLintPolicy({ rules: { "acme/licensed": "error", "acme/short": { max: 20 } }, version: 1 }, registry).rules as unknown)
      .toEqual({ "acme/licensed": { severity: "error" }, "acme/short": { max: 20 } });
    expect(() => parseLintPolicy({ rules: { "acme/licensed": { max: 20 } }, version: 1 }, registry)).toThrow(`rules.acme/licensed has an unknown key "max"; expected severity`);
  });

  test("an example is judged with the limit a policy might set", () => {
    const raised = { expect: "pass", facts: { bodyCharacters: { rendered: 11, source: 4 } }, options: { max: 11 } };
    const manifest = withWhen({ examples: [...WHEN.examples, raised] });
    expect(() => parseLintPackage(manifest)).not.toThrow();
    expect(packageSchemaAccepts(manifest)).toBe(true);
  });

  test.each([
    ["a limit that nothing reads", withWhen({ max: 5 }, LICENSED), "rules.acme/short.max is set, but nothing in when compares a fact with max; compare one, or remove max"],
    ["no limit for a condition that reads one", withWhen({ max: undefined }), "rules.acme/short.max must be a nonnegative integer, because when compares a fact with max"],
    ["an invalid condition", withWhen({ when: { fact: "words", gt: 1 } }), `rules.acme/short.when.fact names "words", which a skill does not have`],
    ["an example without a fact the rule reads", withWhen({ examples: [{ expect: "pass", facts: {} }] }), "examples[0] must give facts.bodyCharacters for source, which the rule reads"],
    ["an example without one phase the rule reads", withWhen({ examples: [{ expect: "pass", facts: { bodyCharacters: { source: 1 } } }] }), "examples[0] must give facts.bodyCharacters for rendered, which the rule reads"],
    ["an example without the property the rule reads", withWhen({ examples: [{ expect: "pass" }] }, LICENSED), "examples[0] must give properties.license for source, which the rule reads"],
    ["an example without the body the rule reads", withWhen({ examples: [{ expect: "pass" }] }, TITLED), "examples[0] must give body for source, which the rule reads"],
    ["an example with an unknown fact", withWhen({ examples: [{ expect: "pass", facts: { words: 1 } }] }), `examples[0].facts names "words", which a skill does not have`],
    ["an example with an unknown property", withWhen({ examples: [{ expect: "pass", properties: { author: "A" } }] }, LICENSED), `examples[0].properties names "author", which a skill does not have; expected description, license`],
    ["an example with an unknown phase", withWhen({ examples: [{ expect: "pass", facts: { bodyCharacters: { built: 1 } } }] }), `examples[0].facts.bodyCharacters has an unknown key "built"; expected source, rendered`],
    ["an example with text for a number", withWhen({ examples: [{ expect: "pass", facts: { bodyCharacters: "10" } }] }), "examples[0].facts.bodyCharacters must be a nonnegative integer, null for a value that does not exist, or a mapping by source and rendered"],
    ["an example with an empty description", withWhen({ examples: [{ expect: "finding", facts: { descriptionCharacters: 0 } }], max: undefined, when: { eq: 0, fact: "descriptionCharacters", phase: "source" } }), "examples[0].facts.descriptionCharacters can't be 0, because a missing description has no count"],
    ["an example with a number for text", withWhen({ examples: [{ expect: "pass", properties: { license: 1 } }] }, LICENSED), "examples[0].properties.license must be nonblank text with no space around it, null"],
    ["an example with blank text", withWhen({ examples: [{ expect: "pass", properties: { license: "" } }] }, LICENSED), "examples[0].properties.license must be nonblank text with no space around it, null"],
    ["an example with space around its text", withWhen({ examples: [{ expect: "pass", properties: { license: " MIT " } }] }, LICENSED), "examples[0].properties.license must be nonblank text"],
    ["an example with a body that is not text", withWhen({ examples: [{ body: ["# Usage"], expect: "pass" }] }, TITLED), "examples[0].body must be Markdown text, null"],
    ["an example with a limit the rule lacks", withWhen({ examples: [{ expect: "pass", options: { max: 1 }, properties: { license: "MIT" } }] }, LICENSED), "examples[0].options can't be set, because the rule has no max"],
    ["an example that should pass and is reported", withWhen({ examples: [{ expect: "pass", facts: { bodyCharacters: { rendered: 11, source: 4 } } }] }), "examples[0] expects a pass, but bodyCharacters (source) <= 10 and bodyCharacters (rendered) > max is true with a max of 10"],
    ["an example that should be reported and passes", withWhen({ examples: [{ expect: "finding", properties: { license: "MIT" } }] }, LICENSED), "examples[0] expects a finding, but license (source) is not set is false"],
    ["an example the rule leaves out", withWhen({ examples: [{ expect: "pass", facts: { bodyCharacters: { rendered: null, source: 4 } } }] }), "examples[0] expects a pass, but the rule leaves this unit out, which is neither: the example says it does not exist"],
    ["only passing examples", withWhen({ examples: [LICENSED.examples[0]] }, LICENSED), "must have an example that expects a finding"],
  ])("%s is an error", (name, manifest, message) => {
    expect(() => parseLintPackage(manifest, readHeadings)).toThrow(message);
    expect(schemaAccepts(name, manifest)).toBe(PARSER_ONLY.includes(name));
  });

  test("a heading example needs the reader, and reads its body as Markdown", () => {
    expect(() => parseLintPackage(withWhen({}, TITLED))).toThrow("a rule that selects a heading needs a Markdown reader");
    const fenced = { body: "# Review\n\n```md\n## Usage\n```\n", expect: "finding", name: "a heading shown as code is not one" };
    expect(() => parseLintPackage(withWhen({ examples: [...TITLED.examples, fenced] }, TITLED), readHeadings)).not.toThrow();
    expect(() => parseLintPackage(withWhen({ examples: [...TITLED.examples, { ...fenced, expect: "pass" }] }, TITLED), readHeadings))
      .toThrow(`examples[2] expects a pass, but not heading "Usage" at level 2 (source) is true`);
  });
});

describe("packages in a policy", () => {
  test("a directory is a path, and a pinned package has a name and one version", () => {
    const packages = { acme: "./lint/acme", team: { name: "@team/lint-rules", version: "1.2.0-rc.1" } };
    const parsed = parseLintPolicy({ packages, version: 1 }, policyRules);
    expect(parsed.packages).toEqual(packages);
    expect(policySchemaAccepts({ packages, version: 1 })).toBe(true);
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
    expect(policySchemaAccepts({ packages, version: 1 })).toBe(false);
  });
});
