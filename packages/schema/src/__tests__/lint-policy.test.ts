import { describe, expect, test } from "bun:test";

import { parseLintPolicy, policyRules } from "../lint-policy";
import { policySchemaAccepts } from "./lint-schema-fixture";

const parse = (policy: object) => parseLintPolicy({ version: 1, ...policy }, policyRules);
const LINES = "skill/body-lines";
const matching = (pattern: string) => parse({ overrides: [{ files: [pattern], rules: { [LINES]: "off" } }] }).overrides[0]?.files;

// The editor schema refuses the same input, except what depends on another part of the file.
const PARSER_ONLY_PATTERNS = ["./!a", "{a/,b/}", "{a/b,c}/d", "{../x,y}/a", "{..,x}/a", "{a,b", "a}{b", "a**", "."];
const withPattern = (pattern: string) => ({ overrides: [{ files: [pattern], rules: { [LINES]: "off" } }], version: 1 });

describe("lint policy contract", () => {
  test("a parsed policy parses to itself", () => {
    const parsed = parse({
      extends: ["strict"],
      overrides: [{ files: ["a/"], rules: { "eval/skill-coverage": "off" } }],
      rules: { [LINES]: { max: 0 } },
    });
    expect(parse(parsed)).toEqual(parsed);
    expect(policySchemaAccepts(parsed)).toBe(true);
  });

  test.each([
    ["an unknown key", { preset: "strict" }, `the policy has an unknown key "preset"; expected version, packages, extends, rules, overrides`],
    ["another version", { version: 2 }, "version: 1"],
    ["one name for extends", { extends: "strict" }, "extends must be a list of strings"],
    ["an unknown rule", { rules: { "skill/typo": "off" } }, `rules names "skill/typo", which a policy cannot set`],
    ["a compiler check", { rules: { "skill/description-length": "off" } }, "which a policy cannot set; expected eval/skill-coverage"],
    ["an inherited name", { rules: { constructor: "off" } }, `rules names "constructor"`],
    ["an unknown severity", { rules: { [LINES]: "warn" } }, "rules.skill/body-lines is not a rule setting; expected off, warning, error"],
    ["an unknown option", { rules: { [LINES]: { min: 1 } } }, `rules.skill/body-lines has an unknown key "min"; expected severity, max`],
    ["a limit where there is none", { rules: { "eval/skill-coverage": { max: 1 } } }, `unknown key "max"; expected severity`],
    ["an empty setting", { rules: { [LINES]: {} } }, "sets nothing"],
    ["a fraction", { rules: { [LINES]: { max: 0.5 } } }, "nonnegative integer"],
    ["a negative limit", { rules: { [LINES]: { max: -1 } } }, "nonnegative integer"],
    ["a limit in quotes", { rules: { [LINES]: { max: "30" } } }, "nonnegative integer"],
    ["a blank extends", { extends: null }, "extends must be a list of strings"],
    ["blank rules", { rules: null }, "rules must be a mapping"],
    ["blank overrides", { overrides: null }, "overrides must be a list"],
    ["a blank exclude", { overrides: [{ exclude: null, files: ["a"], rules: {} }] }, "overrides[0].exclude must be a list of strings"],
    ["one override", { overrides: {} }, "overrides must be a list"],
    ["an override without files", { overrides: [{ rules: {} }] }, "overrides[0].files must list at least one pattern"],
    ["an override without rules", { overrides: [{ files: ["a"] }] }, "overrides[0].rules must be a mapping"],
    ["a nested extends", { overrides: [{ extends: [], files: ["a"], rules: {} }] }, `overrides[0] has an unknown key "extends"`],
  ])("%s is an error", (_name, policy, message) => {
    expect(() => parse(policy)).toThrow(message);
    expect(policySchemaAccepts({ version: 1, ...policy })).toBe(false);
  });

  test("the editor schema takes the names of packages, and still finds a mistyped built-in one", () => {
    const named = (id: string) => policySchemaAccepts({ extends: ["lean", "acme/base", "./team.yaml"], rules: { [id]: { max: 1 } }, version: 1 });
    expect(Object.keys(policyRules).every((id) => policySchemaAccepts({ rules: { [id]: "off" }, version: 1 }))).toBe(true);
    expect(["acme/short", "skills/short", LINES, "skill/body-line", "short", "acme/a/b"].map(named)).toEqual([true, true, true, false, false, false]);
    expect(policySchemaAccepts({ extends: ["strictest"], version: 1 })).toBe(false);
    // Lint reads only these two kinds of policy file.
    for (const file of ["./team.json", "../shared/team.yaml", "./a/../team.yaml"]) expect(policySchemaAccepts({ extends: [file], version: 1 })).toBe(true);
    for (const file of ["./team.yml", "./team", "./team.yaml/"]) expect(policySchemaAccepts({ extends: [file], version: 1 })).toBe(false);
  });

  test.each([
    ["./a/./b.md", "a/b.md"],
    ["a/", "a/**"],
    ["a/{b,c-{d,e}}/*.md", "a/{b,c-{d,e}}/*.md"],
    ["./", "**"],
    ["**/*.md", "**/*.md"],
    ["a/{b,c}/?.md", "a/{b,c}/?.md"],
  ])("the pattern %s becomes %s", (pattern, normalized) => {
    expect(matching(pattern)).toEqual([normalized]);
    expect(policySchemaAccepts(withPattern(pattern))).toBe(true);
  });

  test.each(["", " a", "a\\b", "!a", "./!a", "{a/,b/}", "{a/b,c}/d", "{../x,y}/a", "{..,x}/a", "/a", "C:/a", "../a", "a/../b", "a//b", "a[bc]", "{a,b", "a}{b", "a**", "."])(
    "the pattern %p is an error",
    (pattern) => {
      expect(() => matching(pattern)).toThrow("overrides[0].files has an invalid pattern");
      expect(policySchemaAccepts(withPattern(pattern))).toBe(PARSER_ONLY_PATTERNS.includes(pattern));
    }
  );
});
