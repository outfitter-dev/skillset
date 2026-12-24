import { describe, expect, test } from "bun:test";

import { countRules, lintFacts } from "@skillset/schema";
import type { LintFact, LintFactSet, LintObservation, LintReferenceEdge, LintUnitSource } from "@skillset/schema";

import { capabilityRules, runCapabilityRules, type CapabilityRuleId } from "../capability-rules";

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

const judge = (ruleId: CapabilityRuleId, ...input: Parameters<typeof runCapabilityRules>) => {
  const { coverage, findings } = runCapabilityRules(...input);
  return {
    coverage: coverage.find((entry) => entry.ruleId === ruleId),
    findings: findings.filter((entry) => entry.ruleId === ruleId),
  };
};

describe("budget rules", () => {
  const ruleIds = Object.keys(countRules) as (keyof typeof countRules)[];
  const unitFor = { eval: WORKSPACE, plugin: PLUGIN, rules: WORKSPACE, skill: skillUnit("s"), workspace: WORKSPACE };

  test.each(ruleIds)("%s passes at its maximum and fails one above", (ruleId) => {
    const { fact: name, subject } = countRules[ruleId];
    const id = `${subject}/${name}` as LintFact["id"];
    const unit = unitFor[subject];
    const max = capabilityRules[ruleId].defaultMax ?? 7;
    const policy = { preset: "standard", rules: { [ruleId]: { max } }, version: 1 } as const;
    const at = (value: number) => {
      const [phase] = lintFacts[id].phases;
      return judge(ruleId, facts([unit], [fact(id, unit.id, seen(value), { phase })]), policy);
    };
    expect(at(max)).toEqual({ coverage: { evaluated: 1, ruleId, skipped: [], state: "ran" }, findings: [] });
    expect(at(max + 1).findings).toMatchObject([{
      actual: max + 1,
      code: ruleId,
      message: `${name} is ${max + 1}, maximum is ${max}`,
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

  test("a strict policy makes every breach an error", () => {
    const set = facts([skillUnit("s")], [fact("skill/bodyLines", "s", seen(501))]);
    expect(judge("skill/body-lines", set, { preset: "strict", rules: {}, version: 1 }).findings)
      .toMatchObject([{ severity: "error", threshold: { max: 500 } }]);
  });

  test("report an authored breach once and leave its rendered copies out", () => {
    const { findings } = judge("skill/body-size", facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(10_001)),
      fact("skill/bodyCharacters", "s", seen(20_000), rendered("a/SKILL.md")),
    ]));
    expect(findings).toMatchObject([{ actual: 10_001, phase: "source" }]);
    expect(findings[0]).not.toHaveProperty("artifacts");
  });

  test("report a rendered breach at its largest include, with every file over", () => {
    const inline = (chain: string[], path: string, characters: number, line: number): LintReferenceEdge =>
      ({ chain, characters, kind: "inline", owner: "s", position: { column: 1, line }, specifier: path, to: { path } });
    const { findings } = judge("skill/body-size", facts([skillUnit("s")], [
      fact("skill/bodyCharacters", "s", seen(900)),
      fact("skill/bodyCharacters", "s", seen(11_000), rendered("a/SKILL.md")),
      fact("skill/bodyCharacters", "s", seen(12_000), rendered("b/SKILL.md", "codex")),
      fact("skill/bodyCharacters", "s", seen(10_000), rendered("c/SKILL.md")),
    ], [
      inline(["s/SKILL.md"], "small.md", 4000, 3),
      inline(["s/SKILL.md"], "nesting.md", 100, 9),
      inline(["s/SKILL.md", "nesting.md"], "nested.md", 7000, 1),
      // Text in a companion file never reaches the body.
      inline(["s/guide.md"], "elsewhere.md", 90_000, 1),
      { ...inline(["s/SKILL.md"], "linked.md", 0, 12), kind: "link" },
    ]));
    expect(findings).toMatchObject([{
      actual: 12_000,
      artifacts: ["a/SKILL.md", "b/SKILL.md"],
      contributors: [
        { characters: 7100, path: "nesting.md", reference: { column: 1, line: 9, path: "s/SKILL.md" } },
        { characters: 4000, path: "small.md", reference: { line: 3 } },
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

describe("eval coverage", () => {
  const set = (cases: LintObservation<number>, probes: LintObservation<number>, draft = false) =>
    facts([skillUnit("s", { draft })], [
      fact("eval/caseCount", "s", cases),
      fact("eval/activationProbeCount", "s", probes),
    ]);
  const none = { reason: "none declared", state: "absent" } as const;

  test("accept a case or a probe", () => {
    for (const input of [set(seen(1), none), set(none, seen(1)), set(seen(1), unavailable)]) {
      expect(judge("eval/skill-coverage", input)).toMatchObject({ coverage: { evaluated: 1, state: "ran" }, findings: [] });
    }
  });

  test("report neither, and an empty declaration", () => {
    for (const input of [set(none, none), set(seen(0), seen(0))]) {
      expect(judge("eval/skill-coverage", input).findings).toMatchObject([{ actual: 0, range: { path: "s/SKILL.md" } }]);
    }
  });

  test("stay incomplete when declarations cannot be read, and skip drafts", () => {
    expect(judge("eval/skill-coverage", set(none, unavailable))).toMatchObject({
      coverage: { skipped: [{ reason: "unavailable", unit: "s" }], state: "incomplete" },
      findings: [],
    });
    expect(judge("eval/skill-coverage", set(none, none, true))).toMatchObject({
      coverage: { skipped: [{ reason: "draft" }], state: "not-applicable" },
      findings: [],
    });
  });
});
