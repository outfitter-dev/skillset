import { describe, expect, test } from "bun:test";

import { countRules, lintFacts, parseLintPackage, parseLintPolicy, policyRuleOf, policyRules } from "@skillset/schema";
import type { LintFact, LintFactSet, LintHeading, LintObservation, LintPolicy, LintReferenceEdge, LintUnitSource } from "@skillset/schema";

import { capabilityRules, type CapabilityRuleId } from "../capability-catalog";
import { runCapabilityRules } from "../capability-rules";
import { orderPolicyLayers } from "../policy";

const PLUGIN: LintUnitSource = { draft: false, id: "plugin:p", kind: "plugin", path: "p/skillset.yaml" };
const WORKSPACE: LintUnitSource = { draft: false, id: "workspace", kind: "workspace", path: "skillset.yaml" };

const skillUnit = (name: string, options: Partial<LintUnitSource> = {}): LintUnitSource => ({
  draft: false,
  id: name,
  kind: "skill",
  path: `${name}/SKILL.md`,
  ...options,
});

const seen = <Value>(value: Value): LintObservation<Value> => ({ state: "observed", value });
const unavailable = { reason: "render failed", state: "unavailable" } as const;

const fact = (
  id: LintFact["id"],
  owner: string,
  observation: LintObservation<number | string | readonly LintHeading[]>,
  extra: Partial<LintFact> = {}
) => ({ id, observation, owners: [owner], phase: "source", sources: [], ...extra }) as LintFact;

const rendered = (path: string, target: "claude" | "codex" = "claude") => ({
  artifact: { consumers: [{ phase: "delta" as const, target }], path },
  phase: "rendered" as const,
});

const facts = (
  units: readonly LintUnitSource[],
  list: readonly LintFact[],
  edges: readonly LintReferenceEdge[] = []
): LintFactSet => ({ facts: list, references: { edges }, units });

const inline = (
  chain: string[],
  path: string,
  size: Pick<LintReferenceEdge, "characters" | "lines">,
  line: number
): LintReferenceEdge =>
  ({ chain, ...size, kind: "inline", owner: "s", position: { column: 1, line }, specifier: path, to: { path } });

/** What one target loads for a skill described as every other one here. */
const offered = (name: string, target: "claude" | "codex") => {
  const file = rendered(`${target}/${name}/SKILL.md`, target);
  return [
    fact("skill/description", name, seen("Same."), file),
    fact("skill/discoveryCharacters", name, seen(5), { ...file, target }),
  ];
};

const resolve = (policy: Omit<LintPolicy, "version">) =>
  orderPolicyLayers(
    { path: "skillset.lint.yaml", policy: parseLintPolicy({ ...policy, version: 1 }, policyRules) },
    (reference) => Promise.reject(new Error(`unexpected ${reference}`))
  );

const judge = (ruleId: CapabilityRuleId, ...input: Parameters<typeof runCapabilityRules>) => {
  const { coverage, findings } = runCapabilityRules(...input);
  return {
    coverage: coverage.find((entry) => entry.ruleId === ruleId),
    findings: findings.filter((entry) => entry.ruleId === ruleId),
  };
};

/** What each rule says at one above its limit. */
const EXCESS: Readonly<Record<keyof typeof countRules, string>> = {
  "plugin/discovery-budget": "skill descriptions add up to 8 characters; the limit is 7",
  "plugin/skill-count": "plugin has 31 skills; the limit is 30",
  "skill/body-characters": "body is 20,001 characters; the limit is 20,000",
  "skill/body-lines": "body is 501 lines; the limit is 500",
  "skill/description-budget": "description is 501 characters; the limit is 500",
  "workspace/plugin-count": "workspace has 8 plugins; the limit is 7",
};

describe("budget rules", () => {
  const ruleIds = Object.keys(countRules) as (keyof typeof countRules)[];
  const unitFor = { eval: WORKSPACE, plugin: PLUGIN, rules: WORKSPACE, skill: skillUnit("s"), workspace: WORKSPACE };

  test.each(ruleIds)("%s passes at its maximum and fails one above", async (ruleId) => {
    const { fact: name, subject } = countRules[ruleId];
    const id = `${subject}/${name}` as LintFact["id"];
    const unit = unitFor[subject];
    const max = capabilityRules[ruleId].defaultMax ?? 7;
    const policy = await resolve({ rules: { [ruleId]: { max } } });
    const at = (value: number) => {
      const [phase] = lintFacts[id].phases;
      return judge(ruleId, facts([unit], [fact(id, unit.id, seen(value), { phase })]), policy);
    };
    expect(at(max)).toEqual({ coverage: { evaluated: 1, ruleId, skipped: [], state: "ran" }, findings: [] });
    expect(at(max + 1).findings).toMatchObject([{
      actual: max + 1,
      code: ruleId,
      message: EXCESS[ruleId],
      owners: [unit.id],
      range: { path: unit.path },
      remediation: capabilityRules[ruleId].remediation,
      scope: subject,
      severity: "warning",
      threshold: { max, unit: lintFacts[id].unit },
    }]);
  });

  test("a rule without a maximum is disabled, not run", () => {
    const { coverage, findings } = judge(
      "workspace/plugin-count",
      facts([WORKSPACE], [fact("workspace/pluginCount", "workspace", seen(10_000))])
    );
    expect(coverage).toEqual({ ruleId: "workspace/plugin-count", skipped: [], state: "disabled" });
    expect(findings).toEqual([]);
  });

  test("a strict policy makes an error of a budget breach, but not of a rule without a limit", async () => {
    const strict = await resolve({ extends: ["strict"] });
    const described = ["a", "b"].flatMap((name) => offered(name, "claude"));
    const set = facts([skillUnit("a"), skillUnit("b")], [fact("skill/bodyLines", "a", seen(501)), ...described]);
    expect(judge("skill/body-lines", set, strict).findings).toMatchObject([{ severity: "error", threshold: { max: 500 } }]);
    expect(judge("skill/duplicate-description", set, strict).findings).toMatchObject([{ severity: "warning" }]);
    expect(judge("eval/skill-coverage", set, strict).coverage?.state).toBe("disabled");
  });

  test("each unit is judged by its own settings, and one that is off is skipped even without evidence", async () => {
    const policy = await resolve({
      overrides: [
        { files: ["b/**"], rules: { "skill/body-lines": { max: 20, severity: "error" } } },
        { files: ["c/**"], rules: { "skill/body-lines": "off" } },
      ],
      rules: { "skill/body-lines": { max: 10 } },
    });
    const units = ["a", "b", "c"].map((name) => skillUnit(name));
    const set = facts(units, [
      fact("skill/bodyLines", "a", seen(15)),
      fact("skill/bodyLines", "b", seen(21)),
      fact("skill/bodyLines", "c", unavailable),
    ]);
    const { coverage, findings } = judge("skill/body-lines", set, policy);
    expect(findings).toMatchObject([
      { owners: ["a"], severity: "warning", threshold: { max: 10 } },
      { owners: ["b"], severity: "error", threshold: { max: 20 } },
    ]);
    expect(coverage).toEqual({
      evaluated: 2,
      ruleId: "skill/body-lines",
      skipped: [{ detail: "the policy turns the rule off", reason: "disabled", unit: "c" }],
      state: "ran",
    });
  });

  test("a limit set only for some units leaves the others unjudged", async () => {
    const policy = await resolve({ overrides: [{ files: ["p/**"], rules: { "plugin/discovery-budget": { max: 7 } } }] });
    const other: LintUnitSource = { draft: false, id: "plugin:q", kind: "plugin", path: "q/skillset.yaml" };
    const totals = [PLUGIN, other].map(({ id }) => fact("plugin/discoveryCharacters", id, seen(8), { phase: "rendered" }));
    const { coverage, findings } = judge("plugin/discovery-budget", facts([PLUGIN, other], totals), policy);
    expect(findings).toMatchObject([{ owners: ["plugin:p"] }]);
    expect(coverage).toMatchObject({ evaluated: 1, skipped: [{ detail: "no limit is set", reason: "disabled", unit: "plugin:q" }] });
  });

  test("a rule that is off for every unit is disabled", async () => {
    const policy = await resolve({ overrides: [{ files: ["**"], rules: {
      "eval/skill-coverage": "off", "skill/body-lines": "off", "skill/duplicate-description": "off",
    } }] });
    const set = facts([skillUnit("a"), skillUnit("b"), skillUnit("wip", { draft: true })], [
      fact("skill/bodyLines", "a", seen(501)), ...offered("a", "claude"), ...offered("b", "claude"),
    ]);
    for (const ruleId of ["eval/skill-coverage", "skill/body-lines", "skill/duplicate-description"] as const) {
      expect(judge(ruleId, set, policy)).toEqual({ coverage: { ruleId, skipped: [], state: "disabled" }, findings: [] });
    }
  });

  test("a shared description is as severe as its strictest skill, and a skill that is off is not compared", async () => {
    const ruleId = "skill/duplicate-description";
    const policy = await resolve({ overrides: [
      { files: ["b/**"], rules: { [ruleId]: "error" } },
      { files: ["c/**"], rules: { [ruleId]: "off" } },
    ] });
    const names = ["a", "b", "c"];
    const set = facts(names.map((name) => skillUnit(name)), names.flatMap((name) => offered(name, "claude")));
    const { coverage, findings } = judge(ruleId, set, policy);
    expect(findings).toMatchObject([{ owners: ["a", "b"], severity: "error" }]);
    expect(coverage).toMatchObject({ evaluated: 2, skipped: [{ reason: "disabled", unit: "c" }], state: "ran" });
  });

  test("report an authored breach once and leave its rendered copies out", () => {
    const { findings } = judge("skill/body-characters", facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(20_001)),
      fact("skill/bodyCharacters", "s", seen(20_002), rendered("a/SKILL.md")),
    ]));
    expect(findings).toMatchObject([{ actual: 20_001, message: "body is 20,001 characters; the limit is 20,000", phase: "source" }]);
    expect(findings[0]).not.toHaveProperty("artifacts");
  });

  test("report the rendered size of an authored breach that includes make worse", () => {
    const { findings } = judge("skill/body-characters", facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(20_013)),
      fact("skill/bodyCharacters", "s", seen(30_000), rendered("a/SKILL.md")),
    ], [inline(["s/SKILL.md"], "note.md", { characters: 20_000 }, 3)]));
    expect(findings).toMatchObject([{
      actual: 30_000,
      artifacts: ["a/SKILL.md"],
      contributors: [{ amount: 20_000, path: "note.md" }],
      message: "body is 30,000 characters (20,013 before includes); the limit is 20,000",
      phase: "rendered",
      range: { line: 3, path: "s/SKILL.md" },
    }]);
  });

  test("report a target's own description when it is longer than the authored one", () => {
    const { findings } = judge("skill/description-budget", facts([skillUnit("s")], [
      fact("skill/descriptionCharacters", "s", seen(520)),
      fact("skill/descriptionCharacters", "s", seen(520), rendered("a/SKILL.md")),
      fact("skill/descriptionCharacters", "s", seen(580), rendered("b/SKILL.md", "codex")),
    ]));
    expect(findings).toMatchObject([{
      actual: 580,
      message: "description is 580 characters (520 as authored); the limit is 500",
      phase: "rendered",
    }]);
    expect(findings[0]?.artifacts).toContain("b/SKILL.md");
  });

  test("rank includes by the unit the rule measures", () => {
    const set = facts([skillUnit("s")], [
      fact("skill/bodyLines", "s", seen(601), rendered("a/SKILL.md")),
    ], [
      inline(["s/SKILL.md"], "wide.md", { characters: 5000, lines: 1 }, 3),
      inline(["s/SKILL.md"], "tall.md", { characters: 1200, lines: 600 }, 5),
    ]);
    expect(judge("skill/body-lines", set).findings).toMatchObject([{
      contributors: [{ amount: 600, path: "tall.md" }, { amount: 1, path: "wide.md" }],
      range: { line: 5 },
      threshold: { unit: "lines" },
    }]);
  });

  test("report a rendered breach at its largest include, with every file over", () => {
    const { findings } = judge("skill/body-characters", facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(900)),
      fact("skill/bodyCharacters", "s", seen(21_000), rendered("a/SKILL.md")),
      fact("skill/bodyCharacters", "s", seen(22_000), rendered("b/SKILL.md", "codex")),
      fact("skill/bodyCharacters", "s", seen(20_000), rendered("c/SKILL.md")),
    ], [
      inline(["s/SKILL.md"], "small.md", { characters: 4000 }, 3),
      inline(["s/SKILL.md"], "nesting.md", { characters: 100 }, 9),
      inline(["s/SKILL.md", "nesting.md"], "nested.md", { characters: 7000 }, 1),
      // Text in a companion file never reaches the body.
      inline(["s/guide.md"], "elsewhere.md", { characters: 90_000 }, 1),
      inline(["s/guide.md"], "small.md", { characters: 1 }, 2),
      inline(["s/guide.md", "small.md"], "elsewhere.md", { characters: 90_000 }, 1),
      { ...inline(["s/SKILL.md"], "linked.md", { characters: 0 }, 12), kind: "link" },
      // Nor does text that an included file only links to.
      { ...inline(["s/SKILL.md", "small.md"], "page.md", { characters: 0 }, 2), kind: "link" },
      inline(["s/SKILL.md", "small.md", "page.md"], "long.md", { characters: 90_000 }, 1),
    ]));
    expect(findings).toMatchObject([{
      actual: 22_000,
      artifacts: ["a/SKILL.md", "b/SKILL.md"],
      contributors: [
        { amount: 7100, path: "nesting.md", reference: { column: 1, line: 9, path: "s/SKILL.md" } },
        { amount: 4000, path: "small.md", reference: { line: 3 } },
      ],
      phase: "rendered",
      range: { column: 1, line: 9, path: "s/SKILL.md" },
      targets: ["claude", "codex"],
    }]);
  });

  test("an unavailable value makes the rule incomplete and names the unit", () => {
    const { coverage, findings } = judge("skill/body-lines", facts([skillUnit("s"), skillUnit("t")], [
      fact("skill/bodyLines", "s", seen(501)),
      fact("skill/bodyLines", "s", unavailable, { phase: "rendered" }),
      fact("skill/bodyLines", "t", seen(1)),
    ]));
    expect(coverage).toEqual({
      evaluated: 1,
      ruleId: "skill/body-lines",
      skipped: [{ detail: "render failed", reason: "unavailable", unit: "s" }],
      state: "incomplete",
    });
    expect(findings).toHaveLength(1);
  });

  test("an absent value and a draft are settled, not incomplete", () => {
    const { coverage } = judge("skill/description-budget", facts(
      [skillUnit("s"), skillUnit("d#draft", { draft: true })],
      [
        fact("skill/descriptionCharacters", "s", { reason: "no description", state: "absent" }),
        fact("skill/descriptionCharacters", "d#draft", seen(9999)),
      ]
    ));
    expect(coverage).toEqual({
      evaluated: 0,
      ruleId: "skill/description-budget",
      skipped: [
        { detail: "no description", reason: "absent", unit: "s" },
        { reason: "draft", unit: "d#draft" },
      ],
      state: "not-applicable",
    });
  });
});

test("one shared description is one finding, whichever skills each target loads", () => {
  const units = ["a", "b", "c"].map((name) => skillUnit(name));
  const { findings } = judge("skill/duplicate-description", facts(units, [
    ...["a", "b", "c"].flatMap((name) => offered(name, "claude")),
    ...["a", "b"].flatMap((name) => offered(name, "codex")),
  ]));
  expect(findings).toMatchObject([{ owners: ["a", "b", "c"], scope: "skill", targets: ["claude", "codex"] }]);
});

describe("eval coverage", () => {
  const set = (cases: LintObservation<number>, probes: LintObservation<number>, draft = false) =>
    facts([skillUnit("s", { draft })], [
      fact("eval/caseCount", "s", cases),
      fact("eval/activationProbeCount", "s", probes),
    ]);
  const none = { reason: "none declared", state: "absent" } as const;
  const asked = resolve({ rules: { "eval/skill-coverage": "warning" } });

  test("is off until a policy asks for it", async () => {
    expect(judge("eval/skill-coverage", set(none, none)).coverage?.state).toBe("disabled");
    expect(judge("eval/skill-coverage", set(none, none), await asked).coverage?.state).toBe("ran");
  });

  test("accept a case or a probe", async () => {
    for (const input of [set(seen(1), none), set(none, seen(1)), set(seen(1), unavailable)]) {
      expect(judge("eval/skill-coverage", input, await asked)).toMatchObject({ coverage: { evaluated: 1, state: "ran" }, findings: [] });
    }
  });

  test("report neither, and an empty declaration", async () => {
    for (const input of [set(none, none), set(seen(0), seen(0))]) {
      expect(judge("eval/skill-coverage", input, await asked).findings).toMatchObject([{ actual: 0, range: { path: "s/SKILL.md" } }]);
    }
  });

  test("stay incomplete when declarations cannot be read, and skip drafts", async () => {
    expect(judge("eval/skill-coverage", set(none, unavailable), await asked)).toMatchObject({
      coverage: { skipped: [{ reason: "unavailable", unit: "s" }], state: "incomplete" },
      findings: [],
    });
    expect(judge("eval/skill-coverage", set(none, none, true), await asked)).toMatchObject({
      coverage: { skipped: [{ reason: "draft" }], state: "not-applicable" },
      findings: [],
    });
  });
});

describe("a package rule with a condition", () => {
  /** Enough of a reader for the examples here: a line that starts with `## `. */
  const readHeadings = (markdown: string): LintHeading[] =>
    markdown.split("\n").flatMap((line, index) => line.startsWith("## ") ? [{ level: 2, line: index + 1, text: line.slice(3) }] : []);
  const text = { message: "Too much loads" };
  const manifest = parseLintPackage({
    namespace: "acme",
    rules: {
      "acme/expanded": {
        ...text,
        examples: [
          { expect: "finding", facts: { bodyCharacters: 101 }, name: "over" },
          { expect: "pass", facts: { bodyCharacters: 100 }, name: "at" },
        ],
        max: 100,
        subject: "skill",
        when: { fact: "bodyCharacters", gt: "max", phase: "rendered" },
      },
      "acme/licensed": {
        ...text,
        examples: [
          { expect: "finding", facts: { descriptionCharacters: 9 }, name: "bare", properties: { license: null } },
          { expect: "pass", facts: { descriptionCharacters: 9 }, name: "licensed", properties: { license: "MIT" } },
        ],
        message: "A described skill needs a license",
        subject: "skill",
        when: { all: [{ fact: "descriptionCharacters", gt: 0, phase: "source" }, { not: { phase: "rendered", present: true, property: "license" } }] },
      },
      "acme/no-license": {
        ...text,
        examples: [
          { expect: "finding", facts: { bodyCharacters: 1 }, properties: { license: "MIT" } },
          { expect: "pass", facts: { bodyCharacters: 1 }, properties: { license: null } },
        ],
        message: "A skill leaves its license to the repository",
        subject: "skill",
        when: { any: [{ fact: "bodyCharacters", gt: 100, phase: "source" }, { phase: "rendered", present: true, property: "license" }] },
      },
      "acme/low": {
        ...text,
        examples: [
          { expect: "finding", facts: { fileCount: 4 } },
          { expect: "pass", facts: { fileCount: 5 } },
        ],
        message: "Too few files",
        subject: "skill",
        when: { fact: "fileCount", lt: 5 },
      },
      "acme/notes": {
        ...text,
        examples: [
          { body: "## Notes\n", expect: "finding", name: "has it" },
          { body: "## Usage\n", expect: "pass", name: "does not" },
        ],
        message: "Move notes out of the skill",
        subject: "skill",
        when: { heading: "Notes", level: 2, phase: "source" },
      },
      "acme/reach-counted": {
        count: "sharedReaderCount",
        examples: [{ expect: "finding", facts: { sharedReaderCount: 3 } }, { expect: "pass", facts: { sharedReaderCount: 2 } }],
        max: 2,
        message: "One file reaches many units",
        subject: "workspace",
      },
      "acme/reach": {
        ...text,
        examples: [
          { expect: "finding", facts: { sharedReaderCount: 3 }, name: "wide" },
          { expect: "pass", facts: { sharedReaderCount: 2 }, name: "narrow" },
        ],
        max: 2,
        message: "One file reaches many units",
        subject: "workspace",
        when: { fact: "sharedReaderCount", gt: "max" },
      },
    },
    version: 1,
  }, readHeadings);
  const registry = { ...policyRules, ...Object.fromEntries(Object.entries(manifest.rules).map(([id, rule]) => [id, policyRuleOf(rule)])) };
  const withPackage = (policy: object = {}) =>
    orderPolicyLayers(
      {
        packages: [{ identity: { namespace: "acme", path: "lint/acme" }, manifest }],
        path: "skillset.lint.yaml",
        policy: parseLintPolicy({ ...policy, version: 1 }, registry),
      },
      (reference) => Promise.reject(new Error(`unexpected ${reference}`))
    );
  const run = async (ruleId: string, set: LintFactSet, policy?: object) => {
    const { coverage, findings } = runCapabilityRules(set, await withPackage(policy));
    return {
      coverage: coverage.find((entry) => entry.ruleId === ruleId),
      findings: findings.filter((entry) => entry.ruleId === ruleId),
    };
  };
  const absent = { reason: "the skill declares no license", state: "absent" } as const;

  test("report the unit at its largest include, with the limit the comparison read", async () => {
    const file = rendered("claude/s/SKILL.md");
    const set = facts([skillUnit("s"), skillUnit("t")], [
      fact("skill/bodyCharacters", "s", seen(40)),
      fact("skill/bodyCharacters", "s", seen(140), file),
      fact("skill/bodyCharacters", "t", seen(100), rendered("claude/t/SKILL.md")),
    ], [inline(["s/SKILL.md"], "shared/big.md", { characters: 100, lines: 4 }, 7)]);
    const { coverage, findings } = await run("acme/expanded", set);
    expect(coverage).toMatchObject({ evaluated: 2, skipped: [], state: "ran" });
    expect(findings).toEqual([{
      actual: 140,
      artifacts: ["claude/s/SKILL.md"],
      code: "acme/expanded",
      contributors: [expect.objectContaining({ path: "shared/big.md" })],
      message: "Too much loads: body characters (rendered) is 140; the limit is 100",
      owners: ["s"],
      phase: "rendered",
      range: { column: 1, line: 7, path: "s/SKILL.md" },
      ruleId: "acme/expanded",
      scope: "skill",
      severity: "warning",
      targets: ["claude"],
      threshold: { max: 100, unit: "characters" },
    }]);
  });

  test("a value that is set names the copies that carry it, and not its text", async () => {
    const set = facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(40)),
      fact("skill/license", "s", seen("MIT"), rendered("claude/s/SKILL.md")),
      fact("skill/license", "s", absent, rendered("codex/s/SKILL.md", "codex")),
    ]);
    const { findings } = await run("acme/no-license", set);
    expect(findings).toMatchObject([{
      artifacts: ["claude/s/SKILL.md"],
      message: "A skill leaves its license to the repository: license (rendered) is set",
      phase: "rendered",
      targets: ["claude"],
    }]);
  });

  test("a floor reports the copy that is furthest below it", async () => {
    const set = facts([skillUnit("s")], [[4, "a"], [1, "b"], [3, "c"], [9, "d"]].map(([size, name]) =>
      fact("skill/fileCount", "s", seen(size as number), rendered(`${name}/s/SKILL.md`))
    ));
    expect((await run("acme/low", set)).findings).toMatchObject([{ message: "Too few files: file count is 1" }]);
  });

  test("a policy sets the limit and severity, for every unit or for some", async () => {
    const set = facts([skillUnit("s"), skillUnit("t")], [
      fact("skill/bodyCharacters", "s", seen(140), rendered("claude/s/SKILL.md")),
      fact("skill/bodyCharacters", "t", seen(140), rendered("claude/t/SKILL.md")),
    ]);
    const tuned = await run("acme/expanded", set, {
      overrides: [{ files: ["t/**"], rules: { "acme/expanded": { max: 120, severity: "error" } } }],
      rules: { "acme/expanded": { max: 200 } },
    });
    expect(tuned.findings).toMatchObject([{ owners: ["t"], severity: "error", threshold: { max: 120, unit: "characters" } }]);
    const off = await run("acme/expanded", set, { rules: { "acme/expanded": { severity: "off" } } });
    expect(off).toMatchObject({ coverage: { state: "disabled" }, findings: [] });
  });

  test("a value that could not be read leaves the rule incomplete, unless another part settles the answer", async () => {
    const set = facts([skillUnit("s"), skillUnit("blank"), skillUnit("d#draft", { draft: true })], [
      fact("skill/descriptionCharacters", "s", seen(9)),
      fact("skill/license", "s", unavailable, { phase: "rendered" }),
      // No description: `all` is already false, so the unread license cannot change it.
      fact("skill/descriptionCharacters", "blank", seen(0)),
      fact("skill/license", "blank", unavailable, { phase: "rendered" }),
      fact("skill/descriptionCharacters", "d#draft", seen(9)),
    ]);
    const { coverage, findings } = await run("acme/licensed", set);
    expect(findings).toEqual([]);
    expect(coverage).toEqual({
      evaluated: 1,
      ruleId: "acme/licensed",
      skipped: [
        { detail: "render failed", reason: "unavailable", unit: "s" },
        { reason: "draft", unit: "d#draft" },
      ],
      state: "incomplete",
    });
  });

  test("a value that does not exist answers a test of presence, and is never read as zero", async () => {
    const set = facts([skillUnit("bare"), skillUnit("open"), skillUnit("blank")], [
      fact("skill/descriptionCharacters", "bare", seen(9)),
      fact("skill/license", "bare", absent, { phase: "rendered" }),
      fact("skill/descriptionCharacters", "open", seen(9)),
      fact("skill/license", "open", seen("MIT"), { phase: "rendered" }),
      // No description at all: the comparison has nothing to compare, so the unit is left out.
      fact("skill/descriptionCharacters", "blank", { reason: "no description", state: "absent" }),
      fact("skill/license", "blank", absent, { phase: "rendered" }),
    ]);
    const { coverage, findings } = await run("acme/licensed", set);
    expect(findings).toMatchObject([{
      message: "A described skill needs a license: description characters (source) is 9",
      owners: ["bare"],
      phase: "source",
      range: { path: "bare/SKILL.md" },
    }]);
    expect(findings[0]).not.toHaveProperty("threshold");
    expect(findings[0]).not.toHaveProperty("actual");
    expect(coverage).toEqual({
      evaluated: 2,
      ruleId: "acme/licensed",
      skipped: [{ detail: "no description", reason: "absent", unit: "blank" }],
      state: "ran",
    });
  });

  test("a heading is reported on its line, and a skill without one passes", async () => {
    const set = facts([skillUnit("s"), skillUnit("t")], [
      fact("skill/headings", "s", seen([{ level: 1, line: 6, text: "S" }, { level: 2, line: 12, text: "Notes" }, { level: 3, line: 20, text: "Notes" }])),
      fact("skill/headings", "t", seen([{ level: 2, line: 8, text: "notes" }, { level: 2, line: 9, text: "Notes and more" }])),
    ]);
    const { coverage, findings } = await run("acme/notes", set);
    expect(coverage).toMatchObject({ evaluated: 2, state: "ran" });
    expect(findings).toMatchObject([{
      message: 'Move notes out of the skill: heading "Notes" on line 12',
      owners: ["s"],
      phase: "source",
      range: { line: 12, path: "s/SKILL.md" },
    }]);
  });

  test("a fact about each shared file reports the workspace once, at the file that reaches furthest", async () => {
    const file = (path: string, readers: number) =>
      fact("workspace/sharedReaderCount", "workspace", seen(readers), { phase: "rendered", sources: [path] });
    const set = facts([WORKSPACE, skillUnit("s")], [file("shared/a.md", 3), file("shared/b.md", 5), file("shared/c.md", 2)]);
    const { coverage, findings } = await run("acme/reach", set);
    expect(coverage).toMatchObject({ evaluated: 1, state: "ran" });
    expect(findings).toMatchObject([{
      actual: 5,
      message: "One file reaches many units: shared reader count is 5; the limit is 2",
      owners: ["workspace"],
      range: { path: "shared/b.md" },
      threshold: { max: 2, unit: "count" },
    }]);
    // The short form judges the same count, and names the same file.
    expect((await run("acme/reach-counted", set)).findings).toMatchObject([{
      actual: 5,
      message: "One file reaches many units: shared reader count is 5; the limit is 2",
      range: { path: "shared/b.md" },
    }]);
    const none = facts([WORKSPACE], [fact("workspace/sharedReaderCount", "workspace", { reason: "no unit references a file", state: "absent" }, { phase: "rendered" })]);
    expect((await run("acme/reach", none)).coverage).toEqual({
      evaluated: 0,
      ruleId: "acme/reach",
      skipped: [{ detail: "no unit references a file", reason: "absent", unit: "workspace" }],
      state: "not-applicable",
    });
  });
});
