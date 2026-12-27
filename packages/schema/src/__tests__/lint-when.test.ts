import { describe, expect, test } from "bun:test";

import type { LintHeading, LintObservation } from "../lint-facts";
import { describeLintWhen, evaluateLintWhen, LINT_WHEN_LIMITS, parseLintWhen, usesMax } from "../lint-when";
import type { LintWhen, LintWhenLeaf } from "../lint-when";
import { whenSchemaAccepts } from "./lint-schema-fixture";

type Seen = LintObservation<number | string | readonly LintHeading[]>;

const seen = (value: number | string | readonly LintHeading[]): Seen => ({ state: "observed", value });
const ABSENT: Seen = { reason: "it does not exist", state: "absent" };
const UNKNOWN: Seen = { reason: "the render failed", state: "unavailable" };

const OVER: LintWhen = { fact: "bodyLines", gt: 10, phase: "source" };
const LONG: LintWhen = { fact: "fileCount", gt: 3 };
const TITLED: LintWhen = { heading: "Usage", phase: "source" };

/** Judge with one or more values for each test, named by what it reads. */
const judge = (when: LintWhen, values: Readonly<Record<string, Seen | readonly Seen[]>>, max?: number) =>
  evaluateLintWhen(when, max, (leaf: LintWhenLeaf) => {
    const name = "fact" in leaf ? leaf.fact : "property" in leaf ? leaf.property : "headings";
    return [values[name] ?? []].flat().map((observation) => ({ observation: observation as Seen, source: name }));
  });
const state = (...input: Parameters<typeof judge>) => judge(...input).state;

const nest = (depth: number): unknown => depth === 1 ? LONG : { not: nest(depth - 1) };
const parse = (when: unknown, subject: "plugin" | "skill" | "workspace" = "skill") => parseLintWhen(when, "when", subject);

// The editor schema refuses the same input, except what depends on another part of the file.
const PARSER_ONLY = ["max below a not", "max deep below a not", "more than four levels", "more than sixteen conditions"];

describe("a when condition", () => {
  test("keeps what is written, and says it in words", () => {
    const when: unknown = {
      all: [
        { fact: "bodyCharacters", gt: "max", phase: "rendered" },
        { any: [{ not: { heading: "Usage", level: 2, phase: "source" } }, { phase: "rendered", present: false, property: "license" }] },
        { equals: "MIT", phase: "source", property: "license" },
      ],
    };
    expect<unknown>(parse(when)).toEqual(when);
    expect(whenSchemaAccepts.skill(when)).toBe(true);
    expect(describeLintWhen(parse(when))).toBe(
      `bodyCharacters (rendered) > max and (not heading "Usage" at level 2 (source) or license (rendered) is not set) and license (source) = "MIT"`
    );
    expect(usesMax(parse(when))).toBe(true);
    expect(usesMax(parse(LONG))).toBe(false);
    // A fact with one phase needs none, and a workspace has its own facts.
    expect(parse({ fact: "sharedReaderCount", gte: 5 }, "workspace")).toEqual({ fact: "sharedReaderCount", gte: 5, phase: "rendered" });
    expect(whenSchemaAccepts.workspace({ fact: "sharedReaderCount", gte: 5 })).toBe(true);
  });

  test("two ways to write one condition are the same condition", () => {
    const long = parse({ ...LONG, phase: "rendered" });
    expect(parse(LONG)).toEqual(long);
    for (const when of [{ all: [LONG] }, { any: [LONG] }, { all: [{ any: [LONG] }] }]) {
      expect(parse(when)).toEqual(long);
      expect(whenSchemaAccepts.skill(when)).toBe(true);
    }
    expect(parse({ not: { all: [LONG] } })).toEqual({ not: long });
  });

  test.each<readonly [string, unknown, string, ("plugin" | "skill" | "workspace")?]>([
    ["a list", [LONG], "when must be a mapping with exactly one of all, any, not, fact, property, heading"],
    ["no known key", {}, "when must have exactly one of all, any, not, fact, property, heading; it has no key"],
    ["two kinds at once", { ...LONG, heading: "Usage" }, `it has "fact", "gt", "heading"`],
    ["a script", { script: "process.exit(1)" }, `it has "script"`],
    ["an expression", { eval: "bodyLines > 10" }, `it has "eval"`],
    ["a file to read", { path: "../secrets.md" }, `it has "path"`],
    ["an unknown fact", { fact: "words", gt: 1 }, `when.fact names "words", which a skill does not have; expected bodyCharacters`],
    ["a fact that is not text", { fact: { toString: 1 }, gt: 1 }, "when.fact must be the name of a skill fact; expected bodyCharacters"],
    ["a property that is a list", { present: true, property: [{ toString: 1 }] }, "when.property must be the name of a skill fact; expected description, license"],
    ["a fact that is a path", { fact: "../../etc/passwd", gt: 1 }, "which a skill does not have"],
    ["a fact of another subject", { fact: "pluginCount", gt: 1 }, `when.fact names "pluginCount", which a skill does not have`],
    ["a text fact compared as a number", { fact: "description", gt: 1, phase: "source" }, "when.fact is description, which is not a number; test it with property or heading"],
    ["no operator", { fact: "fileCount" }, "when must compare with exactly one of gt, gte, lt, lte, eq, ne"],
    ["two operators", { fact: "fileCount", gt: 1, lt: 9 }, "when must compare with exactly one of"],
    ["an unknown operator", { fact: "fileCount", matches: ".*" }, `when has an unknown key "matches"`],
    ["a limit that is text", { fact: "fileCount", gt: "3" }, "when.gt must be a nonnegative integer, or max for the rule's limit"],
    ["a limit that is another fact", { fact: "fileCount", gt: "bodyLines" }, "when.gt must be a nonnegative integer"],
    ["a negative limit", { fact: "fileCount", gt: -1 }, "when.gt must be a nonnegative integer"],
    ["no phase for a fact with two", { fact: "bodyLines", gt: 1 }, "when must give a phase, source or rendered, because bodyLines is measured in both"],
    ["a phase the fact lacks", { fact: "fileCount", gt: 1, phase: "source" }, "when.phase must be rendered"],
    ["an unknown property", { present: true, property: "author" }, `when.property names "author", which a skill does not have; expected description, license`],
    ["a number tested as a property", { present: true, property: "fileCount" }, "when.property is fileCount, which is not text; compare it as a fact"],
    ["a property with both tests", { equals: "MIT", phase: "source", present: true, property: "license" }, "when must have exactly one of equals, present"],
    ["a property with a pattern", { property: "license", regex: "^MIT" }, `when has an unknown key "regex"`],
    ["equals that is not text", { equals: 1, phase: "source", property: "license" }, "when.equals must be nonblank text"],
    ["present that is not a boolean", { phase: "source", present: "yes", property: "license" }, "when.present must be true or false"],
    ["a property of a plugin", { present: true, property: "license" }, `which a plugin does not have; a plugin has none`, "plugin"],
    ["a heading of a plugin", { heading: "Usage" }, "when selects a heading, and a plugin has no Markdown body", "plugin"],
    ["an empty heading", { heading: "", phase: "source" }, "when.heading must be the heading's exact text"],
    ["a heading of two lines", { heading: "Usage\nNotes", phase: "source" }, "when.heading must be the heading's exact text"],
    ["a heading past the limit", { heading: "x".repeat(LINT_WHEN_LIMITS.headingCharacters + 1), phase: "source" }, "one line of at most 200 characters"],
    ["a level out of range", { heading: "Usage", level: 7, phase: "source" }, "when.level must be 1 to 6"],
    ["max read by a comparison other than gt", { fact: "fileCount", lt: "max" }, "when.lt cannot be max, which is the most a value can be; compare with gt, or give a number"],
    ["max below a not", { not: { fact: "fileCount", gt: "max" } }, "when.not.gt cannot be max below a not, which would report the values within the limit; for the least a value can be, compare with lt and a number"],
    ["max deep below a not", { not: { any: [LONG, { not: { fact: "fileCount", gt: "max" } }] } }, "when.not.any[1].not.gt cannot be max below a not"],
    ["blank equals", { equals: "", phase: "source", property: "license" }, "when.equals must be nonblank text with no space around it"],
    ["equals with space around it", { equals: " MIT ", phase: "source", property: "license" }, "when.equals must be nonblank text with no space around it"],
    ["a property with two phases and none given", { equals: "MIT", property: "license" }, "when must give a phase, source or rendered, because license is measured in both"],
    ["a heading without a phase", { heading: "Usage" }, "when must give a phase, source or rendered"],
    ["a selector with a path", { heading: "Usage", phase: "source", within: "## Setup" }, `when has an unknown key "within"`],
    ["an empty all", { all: [] }, "when.all must be a list of at least one condition"],
    ["an any that is not a list", { any: LONG }, "when.any must be a list of at least one condition"],
    ["a key beside not", { not: LONG, unless: LONG }, `when has an unknown key "unless"`],
    ["a part that is not a mapping", { all: [LONG, "bodyLines > 10"] }, "when.all[1] must be a mapping"],
    ["an error inside a part", { any: [LONG, { not: { fact: "words", gt: 1 } }] }, `when.any[1].not.fact names "words"`],
    ["more than four levels", nest(LINT_WHEN_LIMITS.depth + 1), "when.not.not.not.not is nested more than 4 deep; split the rule"],
    ["more than sixteen conditions", { all: Array.from({ length: LINT_WHEN_LIMITS.nodes }, () => LONG) }, "when has more than 16 parts, counting each all, any and not; split the rule"],
  ])("%s is an error", (name, when, message, subject = "skill") => {
    expect(() => parse(when, subject)).toThrow(message);
    expect(whenSchemaAccepts[subject](when)).toBe(PARSER_ONLY.includes(name));
  });

  test("the largest condition allowed is accepted", () => {
    expect(() => parse(nest(LINT_WHEN_LIMITS.depth))).not.toThrow();
    expect(() => parse({ all: Array.from({ length: LINT_WHEN_LIMITS.nodes - 1 }, () => LONG) })).not.toThrow();
  });
});

describe("judging a condition", () => {
  test.each([
    ["gt", 10, [false, false, true]],
    ["gte", 10, [false, true, true]],
    ["lt", 10, [true, false, false]],
    ["lte", 10, [true, true, false]],
    ["eq", 10, [false, true, false]],
    ["ne", 10, [true, false, true]],
  ] as const)("%s compares at, below and above the limit", (operator, limit, expected) => {
    const when = { fact: "fileCount", [operator]: limit } as LintWhen;
    expect([9, 10, 11].map((value) => state(when, { fileCount: seen(value) }) === "true")).toEqual([...expected]);
  });

  test("max is the rule's limit, which a policy can set", () => {
    const when: LintWhen = { fact: "fileCount", gt: "max" };
    expect(state(when, { fileCount: seen(4) }, 3)).toBe("true");
    expect(state(when, { fileCount: seen(4) }, 4)).toBe("false");
    expect(() => state(when, { fileCount: seen(4) })).toThrow("compared with max, and the rule has none");
  });

  test("a test holds when any value it reads holds it, and says which", () => {
    const result = judge(LONG, { fileCount: [seen(2), seen(9), seen(5)] });
    expect(result).toMatchObject({ matches: [{ source: "fileCount", value: 9 }, { value: 5 }], state: "true" });
    expect(state(LONG, { fileCount: [seen(2), seen(3)] })).toBe("false");
  });

  test("a value that could not be read is never a pass or a zero", () => {
    expect(state(LONG, { fileCount: UNKNOWN })).toBe("unavailable");
    // Another value settles it only when it makes the test true.
    expect(state(LONG, { fileCount: [UNKNOWN, seen(9)] })).toBe("true");
    expect(state(LONG, { fileCount: [UNKNOWN, seen(1)] })).toBe("unavailable");
    expect(state({ fact: "fileCount", lt: 1 }, { fileCount: UNKNOWN })).toBe("unavailable");
    expect(judge(LONG, { fileCount: UNKNOWN })).toEqual({ reason: "the render failed", state: "unavailable" });
  });

  test("a value that does not exist is neither true nor false, and not keeps it so", () => {
    expect(judge(LONG, { fileCount: ABSENT })).toEqual({ reason: "it does not exist", state: "absent" });
    expect(state({ not: LONG }, { fileCount: ABSENT })).toBe("absent");
    expect(state({ fact: "fileCount", lt: 1 }, { fileCount: ABSENT })).toBe("absent");
    expect(state({ equals: "MIT", property: "license" }, { license: ABSENT })).toBe("absent");
    expect(state(TITLED, { headings: ABSENT })).toBe("absent");
    // A unit with no such fact at all reads the same way.
    expect(judge(LONG, {})).toEqual({ reason: "nothing measures it", state: "absent" });
  });

  test("present asks whether a value exists, so absence answers it", () => {
    const set: LintWhen = { present: true, property: "license" };
    const unset: LintWhen = { present: false, property: "license" };
    expect([state(set, { license: seen("MIT") }), state(set, { license: ABSENT }), state(set, { license: UNKNOWN })]).toEqual(["true", "false", "unavailable"]);
    expect([state(unset, { license: seen("MIT") }), state(unset, { license: ABSENT }), state(unset, { license: UNKNOWN })]).toEqual(["false", "true", "unavailable"]);
    expect(state({ not: set }, { license: ABSENT })).toBe("true");
  });

  test.each([
    ["not", { not: LONG }, "unavailable", "unavailable"],
    ["all with a false part", { all: [OVER, LONG] }, "false", "unavailable"],
    ["any with a true part", { any: [OVER, LONG] }, "unavailable", "true"],
    ["not any", { not: { any: [OVER, LONG] } }, "unavailable", "false"],
    ["not all", { not: { all: [OVER, LONG] } }, "true", "unavailable"],
  ] as const)("%s settles what it can around a value that could not be read", (_name, when, whenFalse, whenTrue) => {
    expect(state(when, { bodyLines: seen(1), fileCount: UNKNOWN })).toBe(whenFalse);
    expect(state(when, { bodyLines: seen(99), fileCount: UNKNOWN })).toBe(whenTrue);
  });

  test("an unreadable value wins over a missing one, and a settled part over both", () => {
    const values = { bodyLines: ABSENT, fileCount: UNKNOWN };
    expect(state({ all: [OVER, LONG] }, values)).toBe("unavailable");
    expect(state({ any: [LONG, OVER] }, values)).toBe("unavailable");
    expect(state({ all: [OVER, TITLED] }, { ...values, headings: seen([]) })).toBe("false");
    expect(state({ any: [OVER, { not: TITLED }] }, { ...values, headings: seen([]) })).toBe("true");
    expect(state({ all: [OVER, { not: TITLED }] }, { ...values, headings: seen([]) })).toBe("absent");
  });

  test("a heading matches by exact text and level, and text is never a pattern", () => {
    const headings = seen([{ level: 1, line: 1, text: "Review" }, { level: 2, line: 5, text: "Usage" }, { level: 3, line: 9, text: "Usage" }]);
    expect(judge(TITLED, { headings })).toMatchObject({ matches: [{ value: { level: 2, line: 5 } }, { value: { line: 9 } }] });
    expect(judge({ ...TITLED, level: 3 }, { headings })).toMatchObject({ matches: [{ value: { line: 9 } }] });
    expect(state({ ...TITLED, level: 4 }, { headings })).toBe("false");
    for (const heading of ["usage", "Usag", ".*", "Usage|Review", "^Usage$", "$(cat /etc/passwd)", "{{> shared:usage.md}}"]) {
      expect(state({ heading, phase: "source" }, { headings })).toBe("false");
    }
    // The same goes for a property: it is equal, or it is not.
    for (const equals of [".*", "MIT|Apache-2.0", "mit", "${license}"]) {
      expect(state({ equals, property: "license" }, { license: seen("MIT") })).toBe("false");
    }
    expect(state({ equals: ".*", property: "license" }, { license: seen(".*") })).toBe("true");
  });

  test("a true condition lists what made it true, and a negation lists nothing", () => {
    const values = { bodyLines: seen(99), fileCount: seen(9), headings: seen([]) };
    expect(judge({ all: [OVER, { any: [TITLED, LONG] }, { not: TITLED }] }, values)).toEqual({
      matches: [{ leaf: OVER, source: "bodyLines", value: 99 }, { leaf: LONG, source: "fileCount", value: 9 }],
      state: "true",
    });
  });
});

test("the limit is the value that a higher max has to reach", () => {
  const files: LintWhen = { fact: "fileCount", gt: "max" };
  const lines: LintWhen = { fact: "bodyLines", gt: "max", phase: "source" };
  const limitOf = (when: LintWhen, values: Parameters<typeof judge>[1]) => {
    const result = judge(when, values, 5);
    return result.state === "true" ? result.limit?.value : result.state;
  };
  const values = { bodyLines: seen(40), fileCount: [seen(7), seen(9)] };
  expect(limitOf(files, values)).toBe(9);
  expect(limitOf({ all: [lines, files] }, values)).toBe(9);
  expect(limitOf({ any: [files, lines] }, values)).toBe(40);
  // The first ends with a limit of 9, and nothing ends the second.
  expect(limitOf({ all: [lines, files, LONG] }, values)).toBe(9);
  expect(limitOf({ any: [files, LONG] }, values)).toBeUndefined();
  // The answer at that value can rest on one that is not there, unless something else holds the condition anyway.
  const rendered = { bodyLines: UNKNOWN, fileCount: seen(9) };
  expect(judge({ any: [files, lines] }, rendered, 5)).toMatchObject({ limit: { value: 9 }, unsettled: { reason: "the render failed", state: "unavailable" } });
  expect(judge(files, { fileCount: [seen(9), UNKNOWN] }, 5)).toMatchObject({ limit: { value: 9 }, unsettled: { reason: "the render failed", state: "unavailable" } });
  expect(judge({ any: [files, lines, LONG] }, rendered, 5)).not.toHaveProperty("unsettled");
  const license: LintWhen = { equals: "MIT", property: "license" };
  const either: LintWhen = { any: [files, license] };
  const unlicensed = { bodyLines: seen(7), fileCount: seen(9), license: ABSENT };
  expect(judge(either, unlicensed, 5)).toMatchObject({ limit: { value: 9 }, unsettled: ABSENT });
  // A part of `all` that passes first settles the rest.
  expect(judge({ all: [either, lines] }, unlicensed, 5)).toMatchObject({ limit: { value: 7 } });
  expect(judge({ all: [either, lines] }, unlicensed, 5)).not.toHaveProperty("unsettled");
  expect(judge({ all: [either, lines] }, { ...unlicensed, bodyLines: seen(40) }, 5)).toMatchObject({ limit: { value: 9 }, unsettled: ABSENT });
});
