import { countRules, lintFacts } from "@skillset/schema";
import type {
  LintContributor,
  LintFact,
  LintFactSet,
  LintFinding,
  LintPolicy,
  LintReferenceEdge,
  LintRuleCoverage,
  LintSkip,
  LintUnitSource,
} from "@skillset/schema";

import { describeExcess } from "./count-policy";

type BudgetRuleId = keyof typeof countRules;
export type CapabilityRuleId =
  | BudgetRuleId
  | "eval/skill-coverage"
  | "plugin/duplicate-description";

export interface CapabilityRule {
  /** Used when the policy sets no maximum. Without either, the rule is disabled. */
  readonly defaultMax?: number;
  readonly description: string;
  readonly remediation: string;
}

/**
 * Rules over lint facts. The default maximums are hypotheses chosen from
 * published authoring advice and our own workspaces, not measured limits.
 */
export const capabilityRules: Readonly<Record<CapabilityRuleId, CapabilityRule>> = {
  "eval/skill-coverage": {
    description: "Each live skill has an eval case or an activation probe.",
    remediation: "Add a case to the skill's evals, or an activation probe that expects the skill.",
  },
  "plugin/discovery-budget": {
    description: "Descriptions that one target loads up front for a plugin stay within a budget.",
    remediation: "Shorten the longest descriptions, or turn off implicit invocation for skills people call by name.",
  },
  "plugin/duplicate-description": {
    description: "No two skills in one plugin, or two standalone skills, offer a target the same description.",
    remediation: "Say in each description what tells the skills apart, or merge them.",
  },
  "plugin/skill-count": {
    defaultMax: 30,
    description: "A plugin stays small enough to choose from.",
    remediation: "Split the plugin, or merge skills that overlap.",
  },
  "skill/body-lines": {
    defaultMax: 500,
    description: "A skill body stays short enough to load whole.",
    remediation: "Move detail into files under references/ and link them.",
  },
  "skill/body-size": {
    defaultMax: 10_000,
    description: "A skill body, with its shared text expanded, stays small enough to load whole.",
    remediation: "Move detail into files under references/ and link them, or link shared text instead of including it.",
  },
  "skill/description-budget": {
    defaultMax: 500,
    description: "A skill description stays short enough to load for every task.",
    remediation: "Keep what the skill does and when to use it, and move the rest into the body.",
  },
  "workspace/plugin-count": {
    description: "A workspace stays within a chosen number of plugins.",
    remediation: "Merge plugins that ship together, or move some to another workspace.",
  },
};

interface Judgement {
  readonly coverage: LintRuleCoverage;
  readonly findings: readonly LintFinding[];
}

type Severity = LintFinding["severity"];
type Targets = NonNullable<LintFinding["targets"]>;
type Unavailable = Extract<LintFact["observation"], { state: "unavailable" }>;

/** Judge every capability rule. A strict policy makes each breach an error. */
export const runCapabilityRules = (
  set: LintFactSet,
  policy?: LintPolicy
): { readonly coverage: readonly LintRuleCoverage[]; readonly findings: readonly LintFinding[] } => {
  const severity = policy?.preset === "strict" ? "error" : "warning";
  const judgements = [
    ...(Object.keys(countRules) as BudgetRuleId[]).map((ruleId) =>
      judgeBudget(set, ruleId, policy?.rules[ruleId]?.max ?? capabilityRules[ruleId].defaultMax, severity)
    ),
    judgeDuplicateDescriptions(set, severity),
    judgeEvalCoverage(set, severity),
  ];
  return {
    coverage: judgements.map(({ coverage }) => coverage),
    findings: judgements.flatMap(({ findings }) => findings),
  };
};

const judgeBudget = (
  set: LintFactSet,
  ruleId: BudgetRuleId,
  max: number | undefined,
  severity: Severity
): Judgement => {
  if (max === undefined) {
    return { coverage: { ruleId, skipped: [], state: "disabled" }, findings: [] };
  }
  const { fact: name, subject } = countRules[ruleId];
  const factId = `${subject}/${name}` as LintFact["id"];
  const measured = set.facts.filter(({ id }) => id === factId);
  const findings: LintFinding[] = [];
  const skipped: LintSkip[] = ruleId === "plugin/discovery-budget"
    ? explicitOnlySkips(set).filter(({ unit }) => findUnit(set, unit)?.plugin !== undefined)
    : [];
  let evaluated = 0;
  for (const unit of set.units) {
    const own = measured.filter(({ owners }) => owners.includes(unit.id));
    if (own.length === 0) continue;
    if (unit.draft) {
      skipped.push({ reason: "draft", unit: unit.id });
      continue;
    }
    const gap = unavailableIn(own);
    if (gap !== undefined) skipped.push({ detail: gap.reason, reason: "unavailable", unit: unit.id });
    const read = own.flatMap((fact) => {
      const value = numberIn(fact);
      return value === undefined ? [] : [{ fact, value }];
    });
    if (read.length === 0) {
      if (gap === undefined) skipped.push(absentSkip(unit, own));
      continue;
    }
    if (gap === undefined) evaluated += 1;
    const over = read.filter(({ value }) => value > max);
    // An authored breach explains the rendered ones, so report only that.
    const authored = over.filter(({ fact }) => fact.phase === "source");
    const reported = (authored.length > 0 ? authored : over)
      .toSorted((left, right) => right.value - left.value);
    const [worst] = reported;
    if (worst === undefined) continue;
    const { phase } = worst.fact;
    const targets = targetsOf(reported.map(({ fact }) => fact));
    const artifacts = reported.flatMap(({ fact }) => fact.artifact?.path ?? []).toSorted();
    const contributors = phase === "source" ? [] : contributorsTo(set, unit, worst.fact);
    findings.push({
      ...findingFor(ruleId, severity),
      actual: worst.value,
      ...(artifacts.length === 0 ? {} : { artifacts }),
      ...(contributors.length === 0 ? {} : { contributors }),
      message: describeExcess(name, worst.value, max) ?? "",
      owners: [unit.id],
      phase,
      range: contributors[0]?.reference ?? { path: unit.path },
      ...(targets.length === 0 ? {} : { targets }),
      threshold: { max, unit: lintFacts[factId].unit },
    });
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), findings };
};

/** Compare what each target loads: trimmed, and with runs of whitespace as one space. */
const judgeDuplicateDescriptions = (set: LintFactSet, severity: Severity): Judgement => {
  const ruleId = "plugin/duplicate-description";
  const offered = set.facts.filter(({ id }) => id === "skill/discoveryCharacters");
  const texts = new Map(
    set.facts.flatMap(({ artifact, id, observation }) =>
      id === "skill/description" && artifact !== undefined && observation.state === "observed"
        ? [[artifact.path, String(observation.value).trim().replaceAll(/\s+/gu, " ")] as const]
        : []
    )
  );
  const evaluated = new Set<string>();
  const groups = new Map<string, { readonly facts: LintFact[]; readonly owners: Set<string> }>();
  for (const fact of offered) {
    const { artifact, observation, owners: [owner], target } = fact;
    if (owner === undefined || artifact === undefined || observation.state !== "observed") continue;
    evaluated.add(owner);
    const text = texts.get(artifact.path);
    if (text === undefined || text === "") continue;
    const key = JSON.stringify([target, findUnit(set, owner)?.plugin ?? "", text]);
    const group = groups.get(key) ?? { facts: [], owners: new Set() };
    group.facts.push(fact);
    group.owners.add(owner);
    groups.set(key, group);
  }
  // The same skills usually collide on every target, which is still one problem.
  const collisions = new Map<string, LintFact[]>();
  for (const { facts, owners } of groups.values()) {
    if (owners.size < 2) continue;
    const key = JSON.stringify([...owners].toSorted());
    collisions.set(key, [...(collisions.get(key) ?? []), ...facts]);
  }
  const findings = [...collisions.values()].map((facts): LintFinding => {
    const owners = [...new Set(facts.flatMap((fact) => fact.owners))].toSorted();
    const path = findUnit(set, owners[0] ?? "")?.path;
    return {
      ...findingFor(ruleId, severity),
      artifacts: [...new Set(facts.flatMap(({ artifact }) => artifact?.path ?? []))].toSorted(),
      message: `${owners.join(", ")} have the same description`,
      owners,
      phase: "rendered",
      ...(path === undefined ? {} : { range: { path } }),
      targets: targetsOf(facts),
    };
  });
  const skipped = [
    ...explicitOnlySkips(set),
    ...offered.flatMap(({ observation, owners }): LintSkip[] =>
      observation.state === "unavailable"
        ? owners.map((unit) => ({ detail: observation.reason, reason: "unavailable", unit }))
        : []
    ),
  ];
  return { coverage: coverageOf(ruleId, evaluated.size, skipped), findings };
};

const judgeEvalCoverage = (set: LintFactSet, severity: Severity): Judgement => {
  const ruleId = "eval/skill-coverage";
  const findings: LintFinding[] = [];
  const skipped: LintSkip[] = [];
  let evaluated = 0;
  for (const unit of set.units.filter(({ kind }) => kind === "skill")) {
    if (unit.draft) {
      skipped.push({ reason: "draft", unit: unit.id });
      continue;
    }
    const own = set.facts.filter(({ id, owners }) => id.startsWith("eval/") && owners.includes(unit.id));
    const covered = own.some((fact) => (numberIn(fact) ?? 0) > 0);
    const gap = unavailableIn(own);
    if (!covered && gap !== undefined) {
      skipped.push({ detail: gap.reason, reason: "unavailable", unit: unit.id });
      continue;
    }
    evaluated += 1;
    if (covered) continue;
    findings.push({
      ...findingFor(ruleId, severity),
      actual: 0,
      message: `${unit.id} has no eval case or activation probe`,
      owners: [unit.id],
      phase: "source",
      range: { path: unit.path },
    });
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), findings };
};

const findingFor = (ruleId: CapabilityRuleId, severity: Severity) => ({
  code: ruleId,
  remediation: capabilityRules[ruleId].remediation,
  ruleId,
  scope: ruleId.split("/")[0] as LintFinding["scope"],
  severity,
});

const coverageOf = (
  ruleId: CapabilityRuleId,
  evaluated: number,
  skipped: readonly LintSkip[]
): LintRuleCoverage => {
  const incomplete = skipped.some(({ reason }) => reason === "unavailable");
  const idle = evaluated === 0 ? "not-applicable" : "ran";
  return { evaluated, ruleId, skipped, state: incomplete ? "incomplete" : idle };
};

const findUnit = ({ units }: LintFactSet, id: string): LintUnitSource | undefined =>
  units.find((unit) => unit.id === id);

const numberIn = ({ observation }: LintFact): number | undefined =>
  observation.state === "observed" && typeof observation.value === "number"
    ? observation.value
    : undefined;

const unavailableIn = (facts: readonly LintFact[]): Unavailable | undefined =>
  facts.flatMap(({ observation }) => observation.state === "unavailable" ? [observation] : [])[0];

const absentSkip = (unit: LintUnitSource, facts: readonly LintFact[]): LintSkip => {
  const [detail] = facts.flatMap(({ observation }) =>
    observation.state === "absent" ? [observation.reason] : []
  );
  return { ...(detail === undefined ? {} : { detail }), reason: "absent", unit: unit.id };
};

const targetsOf = (facts: readonly LintFact[]): Targets =>
  [...new Set(facts.flatMap(({ artifact, target }) => target ?? (artifact?.consumers ?? []).flatMap(
    (consumer) => consumer.phase === "delta" ? [consumer.target] : []
  )))].toSorted();

/** Skills that a target loads only on request, with the targets where that holds. */
const explicitOnlySkips = ({ facts }: LintFactSet): LintSkip[] => {
  const byUnit = new Map<string, LintFact[]>();
  for (const fact of facts) {
    if (fact.id !== "skill/discoveryCharacters" || fact.artifact === undefined) continue;
    if (fact.observation.state !== "absent") continue;
    for (const owner of fact.owners) byUnit.set(owner, [...(byUnit.get(owner) ?? []), fact]);
  }
  return [...byUnit].map(([unit, own]) => ({ reason: "explicit-only", targets: targetsOf(own), unit }));
};

/** What pushes a rendered value past its source, largest first. */
const contributorsTo = (
  set: LintFactSet,
  unit: LintUnitSource,
  { id, target }: LintFact
): readonly LintContributor[] => {
  const bySize = (left: LintContributor, right: LintContributor) => right.characters - left.characters;
  if (id === "plugin/discoveryCharacters") {
    return set.facts.flatMap((fact): LintContributor[] => {
      const owner = findUnit(set, fact.owners[0] ?? "");
      const characters = numberIn(fact);
      return fact.id === "skill/discoveryCharacters" && fact.target === target &&
          owner?.plugin === unit.id && characters !== undefined
        ? [{ characters, path: owner.path }]
        : [];
    }).toSorted(bySize);
  }
  if (id !== "skill/bodyCharacters" && id !== "skill/bodyLines") return [];
  const inlined = set.references.edges.filter(({ kind, owner }) => kind === "inline" && owner === unit.id);
  return inlined.flatMap((edge): LintContributor[] => {
    if (edge.chain.length !== 1 || edge.chain[0] !== unit.path || !("path" in edge.to)) return [];
    const { path } = edge.to;
    return [{
      characters: [edge, ...inlined.filter((nested) => reaches(nested, path))]
        .reduce((total, { characters = 0 }) => total + characters, 0),
      path,
      reference: { ...edge.position, path: unit.path },
    }];
  }).toSorted(bySize);
};

/** Whether `edge` sits in text that `path` brought into the owner's own file. */
const reaches = ({ chain }: LintReferenceEdge, path: string): boolean => chain[1] === path;
