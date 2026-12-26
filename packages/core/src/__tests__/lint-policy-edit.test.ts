import { describe, expect, test } from "bun:test";

import { editLintPolicy } from "../lint-policy-edit";

const set = (file: string, text: string | undefined, rules = {}, packages = {}) => editLintPolicy(file, text, { packages, rules });

describe("editing a YAML policy", () => {
  test("adds a rule after the last one and keeps comments, order and blank lines", () => {
    const text = "# top\nversion: 1 # one\n\nrules:\n    skill/body-lines: off # later\n\nextends: [./base.yaml]\n";
    expect(set("skillset.lint.yaml", text, { "skill/description-budget": { max: 300 } })).toEqual({
      changes: [{ after: { max: 300 }, kind: "rule", ruleId: "skill/description-budget" }],
      text: "# top\nversion: 1 # one\n\nrules:\n    skill/body-lines: off # later\n    skill/description-budget: { max: 300 }\n\nextends: [./base.yaml]\n",
    });
  });

  test("replaces a setting written as a block, and writes a severity alone as one word", () => {
    const text = "version: 1\nrules:\n  skill/body-lines:\n    max: 400\n    severity: error\n  eval/skill-coverage: warning\n";
    expect(set("skillset.lint.yaml", text, { "eval/skill-coverage": { severity: "off" }, "skill/body-lines": { max: 300 } }).text)
      .toBe("version: 1\nrules:\n  skill/body-lines: { severity: error, max: 300 }\n  eval/skill-coverage: off\n");
  });

  test("keeps Windows line endings and a missing last line break", () => {
    expect(set("skillset.lint.yaml", "version: 1\r\nrules:\r\n  skill/body-lines: off", { "eval/skill-coverage": { severity: "off" } }).text)
      .toBe("version: 1\r\nrules:\r\n  skill/body-lines: off\r\n  eval/skill-coverage: off\r\n");
  });

  test("declares a package by path or by pinned version", () => {
    const { changes, text } = set("skillset.lint.yaml", "version: 1\n", {}, { acme: "./lint/acme", pinned: { name: "@acme/lint", version: "1.2.0" } });
    expect(text).toBe('version: 1\npackages:\n  acme: ./lint/acme\n  pinned: { name: "@acme/lint", version: "1.2.0" }\n');
    expect(changes.map((change) => change.kind)).toEqual(["package", "package"]);
  });

  test("changes nothing when the file already says it, however it is written", () => {
    const text = "version: 1\npackages: { acme: ./lint/acme/ }\nrules: { skill/body-lines: { max: 400 } }\n";
    expect(set("skillset.lint.yaml", text, { "skill/body-lines": { max: 400 } }, { acme: "./lint/acme" })).toEqual({ changes: [], text });
  });

  test.each([
    ["rules between braces", "version: 1\nrules: { skill/body-lines: off }\n"],
    ["a comment inside the setting", "version: 1\nrules:\n  skill/description-budget:\n    max: 500 # agreed\n  skill/body-lines: off\n"],
    ["a document between braces", "{ version: 1 }\n"],
  ])("refuses %s", (_name, text) => {
    expect(() => set("skillset.lint.yaml", text, { "skill/description-budget": { max: 300 } })).toThrow("can't be edited without rewriting it");
  });

  test("fills an empty section and keeps everything else on its line", () => {
    const rules = { "skill/description-budget": { max: 300 } };
    const line = "  skill/description-budget: { max: 300 }";
    for (const [before, after] of [
      ["version: 1\nrules: {}\n", `version: 1\nrules:\n${line}\n`],
      ["rules: { }  # none yet\nversion: 1\n", `rules:  # none yet\n${line}\nversion: 1\n`],
      ["version: 1\r\nrules: {}\r\nextends: []\r\n", `version: 1\r\nrules:\r\n${line}\r\nextends: []\r\n`],
      ["version: 1\nrules: {}", `version: 1\nrules:\n${line}\n`],
    ] as const) expect(set("skillset.lint.yaml", before, rules).text).toBe(after);
    expect(set("skillset.lint.yaml", "version: 1\npackages: {}\n", {}, { acme: "./lint/acme" }).text)
      .toBe("version: 1\npackages:\n  acme: ./lint/acme\n");
  });

  test("declares a namespace that every object has as a member", () => {
    for (const file of ["skillset.lint.yaml", "skillset.lint.json"]) {
      const text = file.endsWith(".json") ? '{\n  "version": 1,\n  "packages": {\n    "acme": "./lint/acme"\n  }\n}\n' : "version: 1\npackages:\n  acme: ./lint/acme\n";
      const { changes } = set(file, text, {}, { constructor: "./lint/constructor" });
      expect(changes).toEqual([{ kind: "package", namespace: "constructor", package: "./lint/constructor" }]);
    }
  });

  test("adds a rule after the comments that belong to the last one", () => {
    const rules = { "skill/description-budget": { max: 300 } };
    const line = "  skill/description-budget: { max: 300 }\n";
    const head = "version: 1\nrules:\n  skill/body-lines: { max: 400 }\n";
    for (const [before, after] of [
      [`${head}    # why 400\n    # and since when\nextends: []\n`, `${head}    # why 400\n    # and since when\n${line}extends: []\n`],
      [`${head}\n    # why 400\n\nextends: []\n`, `${head}\n    # why 400\n${line}\nextends: []\n`],
      [`${head}    # why 400`, `${head}    # why 400\n${line}`],
      // A comment that is no deeper than the keys is not about the last rule.
      [`${head}  # next\n    # more\n`, `${head}${line}  # next\n    # more\n`],
      ["version: 1\nrules:\n  skill/body-lines:\n    max: 400\n    # why 400\n", `version: 1\nrules:\n  skill/body-lines:\n    max: 400\n    # why 400\n${line}`],
      [`${head}    # why 400\n`.replaceAll("\n", "\r\n"), `${head}    # why 400\n${line}`.replaceAll("\n", "\r\n")],
    ] as const) expect(set("skillset.lint.yaml", before, rules).text).toBe(after);
  });

  test("replaces only the value, and keeps the key and the space after it as written", () => {
    for (const [before, after] of [
      ['  "skill/body-lines":   off # later\n', '  "skill/body-lines":   { severity: off, max: 300 } # later\n'],
      ["  'skill/body-lines' : { max: 400 }\n", "  'skill/body-lines' : { max: 300 }\n"],
      ['  "skill/body-lines":\n    max: 400\n', '  "skill/body-lines": { max: 300 }\n'],
      ["  skill/body-lines: !!map { max: 400 }\n", "  skill/body-lines: { max: 300 }\n"],
    ]) expect(set("skillset.lint.yaml", `version: 1\nrules:\n${before}`, { "skill/body-lines": { max: 300 } }).text).toBe(`version: 1\nrules:\n${after}`);
    expect(() => set("skillset.lint.yaml", "version: 1\nrules:\n  ? skill/body-lines\n  : off\n", { "skill/body-lines": { max: 300 } }))
      .toThrow("can't be edited without rewriting it");
  });

  test("keeps a byte order mark, and does not take it for indentation", () => {
    expect(set("skillset.lint.yaml", "\uFEFFversion: 1\n", { "skill/body-lines": { severity: "off" } }).text)
      .toBe("\uFEFFversion: 1\nrules:\n  skill/body-lines: off\n");
  });

  test("keeps each line ending in a file that mixes them", () => {
    const text = "version: 1\r\nrules:\n  skill/body-lines:\n    max: 400\n  eval/skill-coverage: off\r\nextends: []\n";
    expect(set("skillset.lint.yaml", text, { "skill/body-lines": { max: 300 }, "skill/description-budget": { max: 300 } }).text)
      .toBe("version: 1\r\nrules:\n  skill/body-lines: { max: 300 }\n  eval/skill-coverage: off\r\n  skill/description-budget: { max: 300 }\r\nextends: []\n");
  });

  test.each([
    ["a setting whose anchor another one uses", "version: 1\nrules:\n  skill/description-budget: &long { max: 500 }\n  skill/body-lines: *long\n", "has an anchor that another setting can use"],
    ["rules that are an alias", "version: 1\noverrides:\n  - files: [a/]\n    rules: &same { skill/body-lines: off }\nrules: *same\n", "rules is an alias"],
    ["a file with an end marker", "version: 1\n...\n", "the result could not be read back"],
    ["a blank section", "version: 1\nrules:\n", "rules must be a mapping"],
  ])("refuses %s and says why", (_name, text, reason) => {
    expect(() => set("skillset.lint.yaml", text, { "skill/description-budget": { max: 300 } })).toThrow(reason);
  });

  test("refuses to give a namespace to a second package", () => {
    expect(() => set("skillset.lint.yaml", "version: 1\npackages:\n  acme: ./lint/acme\n", {}, { acme: "./lint/other" })).toThrow("one namespace is one package");
  });
});

describe("editing a JSON policy", () => {
  const FILE = "skillset.lint.json";

  test("adds a rule after the last one and leaves the others as written", () => {
    const text = '{\n\t"version": 1,\n\t"rules": {\n\t\t"skill/body-lines": {"max":400}\n\t},\n\t"extends": ["./base.json"]\n}\n';
    expect(set(FILE, text, { "skill/description-budget": { max: 300 } }).text)
      .toBe('{\n\t"version": 1,\n\t"rules": {\n\t\t"skill/body-lines": {"max":400},\n\t\t"skill/description-budget": { "max": 300 }\n\t},\n\t"extends": ["./base.json"]\n}\n');
  });

  test("replaces a setting in place", () => {
    const text = '{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": "warning",\n    "eval/skill-coverage": "off"\n  }\n}\n';
    expect(set(FILE, text, { "skill/body-lines": { max: 300 } }).text)
      .toBe('{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": { "severity": "warning", "max": 300 },\n    "eval/skill-coverage": "off"\n  }\n}\n');
  });

  test("adds a section the file lacks, fills an empty one, and starts a file that doesn't exist", () => {
    expect(set(FILE, '{\n  "version": 1\n}\n', {}, { acme: "./lint/acme" }).text)
      .toBe('{\n  "version": 1,\n  "packages": {\n    "acme": "./lint/acme"\n  }\n}\n');
    expect(set(FILE, '{\n  "version": 1,\n  "rules": {}\n}\n', { "skill/body-lines": { severity: "off" } }).text)
      .toBe('{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": "off"\n  }\n}\n');
    expect(set(FILE, undefined, { "skill/body-lines": { severity: "off" } }).text)
      .toBe('{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": "off"\n  }\n}\n');
  });

  test("refuses a file with its entries on one line", () => {
    expect(() => set(FILE, '{ "version": 1, "rules": { "skill/body-lines": "off" } }\n', { "eval/skill-coverage": { severity: "off" } }))
      .toThrow("can't be edited without rewriting it");
  });
});
