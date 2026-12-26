import { describe, expect, test } from "bun:test";

import { countRules, lintFacts, parseLintPolicy, policyRules } from "@skillset/schema";
import type { LintFact, LintFactSet, LintObservation, LintPolicy, LintReferenceEdge, LintUnitSource } from "@skillset/schema";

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
  observation: LintObservation<number | string>,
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
