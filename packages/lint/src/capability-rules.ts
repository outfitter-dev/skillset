import { countRules, evaluateLintWhen, isOverLimit, lintFacts, lintWhenInput, lintWhenLeaves } from "@skillset/schema";
import type {
  LintContributor,
  LintFact,
  LintFactSet,
  LintFinding,
  LintHeading,
  LintReferenceEdge,
  LintRuleCoverage,
  LintRuleId,
  LintRuleSetting,
  LintSkip,
  LintUnitSource,
  LintWhen,
  LintWhenMatch,
} from "@skillset/schema";

import { capabilityRules, type CapabilityRuleId } from "./capability-catalog";
import { widenedAccess } from "./access";
import type { LintEvidence, LintLoss, LintLossRuleId } from "./evidence";
import { inactiveReason, judges, packageRules, settingFor, type PackagedLintRule, type ResolvedLintPolicy } from "./policy";

type BudgetRuleId = keyof typeof countRules;

const WORKSPACE_UNIT = "workspace";

const format = (value: number): string => value.toLocaleString("en-US");

const quantity = (value: number, noun: string): string => `${format(value)} ${noun}${value === 1 ? "" : "s"}`;

/** How a finding states a measured value, such as "body is 12,000 characters". */
const measured: Readonly<Record<BudgetRuleId, (value: number) => string>> = {
  "plugin/discovery-budget": (value) => `skill descriptions add up to ${quantity(value, "character")}`,
  "plugin/skill-count": (value) => `plugin has ${quantity(value, "skill")}`,
  "skill/body-characters": (value) => `body is ${quantity(value, "character")}`,
  "skill/body-lines": (value) => `body is ${quantity(value, "line")}`,
  "skill/description-budget": (value) => `description is ${quantity(value, "character")}`,
  "workspace/plugin-count": (value) => `workspace has ${quantity(value, "plugin")}`,
};

/** One limit on a count: where the count is, and how a finding words a breach. */
interface Budget {
  readonly fact: string;
  readonly finding: Pick<LintFinding, "code" | "remediation" | "ruleId" | "scope">;
  readonly measured: (value: number) => string;
  readonly subject: LintFinding["scope"];
}

const builtInBudget = (ruleId: BudgetRuleId): Budget =>
  ({ ...countRules[ruleId], finding: findingFor(ruleId), measured: measured[ruleId] });

/** "bodyCharacters" reads as "body characters". */
const words = (name: string): string => name.replaceAll(/[A-Z]/gu, (letter) => ` ${letter.toLowerCase()}`);

const packagedFinding = ({ id, remediation, subject }: PackagedLintRule): Budget["finding"] =>
  ({ code: id, ...(remediation === undefined ? {} : { remediation }), ruleId: id, scope: subject });

/** A package words what is wrong, and the count follows: "…: body characters is 9,000". */
const packagedBudget = (rule: PackagedLintRule, count: string): Budget => ({
  fact: count,
  finding: packagedFinding(rule),
  measured: (value) => `${rule.message}: ${words(count)} is ${format(value)}`,
  subject: rule.subject,
});

type ConditionRule = PackagedLintRule & { readonly when: LintWhen };

/** What a rule's condition says about one unit, with the value behind each test that holds. */
export const matchCondition = (
  { facts }: LintFactSet,
  { subject, when }: Pick<ConditionRule, "subject" | "when">,
  unit: LintUnitSource,
  max: number | undefined
) =>
  evaluateLintWhen(when, max, (leaf) => {
    const { id, phase } = lintWhenInput(subject, leaf);
    return facts.filter((fact) => fact.id === id && fact.phase === phase && fact.owners.includes(unit.id))
      .map((fact) => ({ observation: fact.observation, source: fact }));
  });

/**
 * The least `max` that a unit passes, for a rule that has one. It has no
 * value, and says why, when the answer there rests on something that is not there.
 */
export type LintCutoff = { readonly ruleId: LintRuleId; readonly unit: string } & ({ readonly unsettled: Pick<LintSkip, "detail" | "reason"> } | { readonly value: number });

interface Judgement {
  readonly coverage: LintRuleCoverage;
  /** Of the units that the limit is too low for, so of every unit under a limit that everything is over. */
  readonly cutoffs?: readonly LintCutoff[];
  readonly findings: readonly LintFinding[];
}

type Severity = LintFinding["severity"];
type Targets = NonNullable<LintFinding["targets"]>;
type Unavailable = Extract<LintFact["observation"], { state: "unavailable" }>;

/** Judge every capability rule, each unit by the settings that apply to its path. */
export const runCapabilityRules = (
  set: LintFactSet,
  policy: ResolvedLintPolicy = [],
  evidence: LintEvidence = {}
): { readonly coverage: readonly LintRuleCoverage[]; readonly cutoffs: readonly LintCutoff[]; readonly findings: readonly LintFinding[] } => {
  const judgements = [
    ...(Object.keys(countRules) as BudgetRuleId[]).map((ruleId) => judgeBudget(set, builtInBudget(ruleId), policy)),
    ...[...packageRules(policy).values()].map((rule) =>
      rule.when === undefined ? judgeBudget(set, packagedBudget(rule, rule.count), policy) : judgeCondition(set, rule, policy)
    ),
    judgeDuplicateDescriptions(set, policy),
    judgeEvalCoverage(set, policy),
    judgeGrants(set, policy, evidence),
    ...LOSS_RULES.map((ruleId) => judgeLosses(set, ruleId, policy, evidence)),
  ];
  return {
    coverage: judgements.map(({ coverage }) => coverage),
    cutoffs: judgements.flatMap(({ cutoffs = [] }) => cutoffs),
    findings: judgements.flatMap(({ findings }) => findings),
  };
};

/**
 * The settings of each unit that a rule judges, and the units it leaves out.
 * `undefined` when no unit is left, or there is none and the rule is off.
 */
const scopeOf = (
  { units }: LintFactSet,
  ruleId: LintRuleId,
  policy: ResolvedLintPolicy
): { readonly settings: ReadonlyMap<string, LintRuleSetting>; readonly skipped: readonly LintSkip[] } | undefined => {
  const settings = new Map<string, LintRuleSetting>();
  const skipped: LintSkip[] = [];
  for (const unit of units) {
    if (!judges(policy, ruleId, unit)) continue;
    const setting = settingFor(policy, ruleId, unit.path);
    const detail = inactiveReason(ruleId, setting);
    if (detail === undefined) settings.set(unit.id, setting);
    else skipped.push({ detail, reason: "disabled", unit: unit.id });
  }
  const off = skipped.length > 0 || inactiveReason(ruleId, settingFor(policy, ruleId)) !== undefined;
  return settings.size === 0 && off ? undefined : { settings, skipped };
};

const disabled = (ruleId: LintRuleId): Judgement =>
  ({ coverage: { ruleId, skipped: [], state: "disabled" }, findings: [] });

/** A finding about several units is as severe as the strictest of them asks. */
const severityOf = (settings: readonly (LintRuleSetting | undefined)[]): Severity =>
  settings.some((setting) => setting?.severity === "error") ? "error" : "warning";

const judgeBudget = (
  set: LintFactSet,
  { fact: name, finding, measured: describe, subject }: Budget,
  policy: ResolvedLintPolicy
): Judgement => {
  const { ruleId } = finding;
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  const factId = `${subject}/${name}` as LintFact["id"];
  const values = set.facts.filter(({ id }) => id === factId);
  const cutoffs: LintCutoff[] = [];
  const findings: LintFinding[] = [];
  const skipped: LintSkip[] = factId === "plugin/discoveryCharacters"
    ? explicitOnlySkips(set).filter(({ unit }) => findUnit(set, unit)?.plugin !== undefined)
    : [];
  skipped.push(...scope.skipped);
  let evaluated = 0;
  for (const unit of set.units) {
    const own = values.filter(({ owners }) => owners.includes(unit.id));
    if (own.length === 0) continue;
    if (unit.draft) {
      skipped.push({ reason: "draft", unit: unit.id });
      continue;
    }
    const setting = scope.settings.get(unit.id);
    if (setting?.max === undefined) continue;
    const { max } = setting;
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
    const over = read.filter(({ value }) => isOverLimit(value, max)).toSorted((left, right) => right.value - left.value);
    const [largest] = over;
    if (largest === undefined) continue;
    cutoffs.push({ ruleId, unit: unit.id, value: largest.value });
    const authored = over.find(({ fact }) => fact.phase === "source");
    const included = largest.fact.phase === "source" ? [] : contributorsTo(set, unit, largest.fact);
    // One finding covers both phases. A rendered body says more only when
    // included text adds to an authored breach, and rendered text of any other
    // kind only when it is longer, as a target's own description can be.
    const settled = largest.fact.id === "skill/bodyCharacters" || largest.fact.id === "skill/bodyLines"
      ? included.length === 0
      : authored?.value === largest.value;
    const worst = authored !== undefined && settled ? authored : largest;
    const { phase } = worst.fact;
    const contributors = worst === largest ? included : [];
    const reported = over.filter(({ fact }) => fact.phase === phase).map(({ fact }) => fact);
    const targets = targetsOf(reported);
    const artifacts = reported.flatMap(({ artifact }) => artifact?.path ?? []).toSorted();
    const asAuthored = authored === undefined || authored === worst ? "" : ` (${format(authored.value)} ${included.length === 0 ? "as authored" : "before includes"})`;
    findings.push({
      ...finding,
      severity: severityOf([setting]),
      actual: worst.value,
      ...(artifacts.length === 0 ? {} : { artifacts }),
      ...(contributors.length === 0 ? {} : { contributors }),
      message: `${describe(worst.value)}${asAuthored}; the limit is ${format(max)}`,
      owners: [unit.id],
      phase,
      // A fact about one file among many, such as a shared file's readers, names that file.
      range: contributors[0]?.reference ?? { path: worst.fact.sources[0] ?? unit.path },
      ...(targets.length === 0 ? {} : { targets }),
      threshold: { max, unit: lintFacts[factId].unit },
    });
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), cutoffs, findings };
};

/**
 * Judge a package rule that has a condition. Each unit gets one answer: a
 * finding, a pass, or a skip when the answer rests on a value that does not
 * exist or could not be read. Only the last makes the rule incomplete.
 */
const judgeCondition = (set: LintFactSet, rule: ConditionRule, policy: ResolvedLintPolicy): Judgement => {
  const { id: ruleId, subject, when } = rule;
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  const leaves = lintWhenLeaves(when);
  const cutoffs: LintCutoff[] = [];
  const findings: LintFinding[] = [];
  const skipped: LintSkip[] = leaves.some((leaf) => lintWhenInput(subject, leaf).id === "plugin/discoveryCharacters")
    ? explicitOnlySkips(set).filter(({ unit }) => findUnit(set, unit)?.plugin !== undefined)
    : [];
  skipped.push(...scope.skipped);
  let evaluated = 0;
  for (const unit of set.units) {
    if (unit.kind !== subject) continue;
    if (unit.draft) {
      skipped.push({ reason: "draft", unit: unit.id });
      continue;
    }
    const setting = scope.settings.get(unit.id);
    if (setting === undefined) continue;
    const result = matchCondition(set, rule, unit, setting.max);
    if ("reason" in result) {
      skipped.push({ detail: result.reason, reason: result.state, unit: unit.id });
      continue;
    }
    evaluated += 1;
    if (result.state === "false") continue;
    // One value speaks for each test: the number furthest past its limit, or the first text or heading.
    const matches = leaves.flatMap((leaf) => result.matches.filter((match) => match.leaf === leaf)
      .toSorted((left, right) => typeof left.value !== "number" || typeof right.value !== "number"
        ? 0
        : leaf.lt === undefined && leaf.lte === undefined ? right.value - left.value : left.value - right.value)
      .slice(0, 1));
    const rendered = matches.length === 0
      ? leaves.every((leaf) => lintWhenInput(subject, leaf).phase === "rendered")
      : matches.some(({ source }) => source.phase === "rendered");
    const { limit, unsettled } = result;
    if (unsettled !== undefined) cutoffs.push({ ruleId, unit: unit.id, unsettled: { detail: unsettled.reason, reason: unsettled.state } });
    else if (typeof limit?.value === "number") cutoffs.push({ ruleId, unit: unit.id, value: limit.value });
    const heading = matches.flatMap(({ source, value }) => typeof value === "object" && source.phase === "source" ? [value] : [])[0];
    const contributors = limit === undefined || limit.source.phase === "source" ? [] : contributorsTo(set, unit, limit.source);
    const facts = [...new Set(result.matches.map(({ source }) => source))];
    const artifacts = [...new Set(facts.flatMap(({ artifact }) => artifact?.path ?? []))].toSorted();
    const targets = targetsOf(facts);
    const said = matches.map(describeMatch);
    findings.push({
      ...packagedFinding(rule),
      severity: severityOf([setting]),
      ...(limit === undefined || typeof limit.value !== "number" ? {} : { actual: limit.value }),
      ...(artifacts.length === 0 ? {} : { artifacts }),
      ...(contributors.length === 0 ? {} : { contributors }),
      message: `${rule.message}${said.length === 0 ? "" : `: ${said.join(", ")}`}${limit === undefined || setting.max === undefined ? "" : `; the limit is ${format(setting.max)}`}`,
      owners: [unit.id],
      phase: rendered ? "rendered" : "source",
      range: heading === undefined
        ? contributors[0]?.reference ?? { path: (limit ?? matches[0])?.source.sources[0] ?? unit.path }
        : { line: heading.line, path: unit.path },
      ...(targets.length === 0 ? {} : { targets }),
      ...(limit === undefined || setting.max === undefined ? {} : { threshold: { max: setting.max, unit: lintFacts[limit.source.id].unit } }),
    });
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), cutoffs, findings };
};

/** What made a test true, such as `body characters (rendered) is 12,400` or `heading "Notes" on line 12`. */
const describeMatch = ({ leaf, source, value }: LintWhenMatch<LintFact>): string => {
  const phase = lintFacts[source.id].phases.length === 1 ? "" : ` (${source.phase})`;
  if (leaf.fact !== undefined) return `${words(leaf.fact)}${phase} is ${format(Number(value))}`;
  if (leaf.present !== undefined) return `${leaf.property}${phase} is set`;
  if (leaf.property !== undefined) return `${leaf.property}${phase} is ${JSON.stringify(value)}`;
  const { line, text } = value as LintHeading;
  return `heading ${JSON.stringify(text)}${source.phase === "source" ? ` on line ${line}` : " in the rendered body"}`;
};

/** Compare what each target loads: trimmed, and with runs of whitespace as one space. */
const judgeDuplicateDescriptions = (set: LintFactSet, policy: ResolvedLintPolicy): Judgement => {
  const ruleId = "skill/duplicate-description";
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  // A skill with the rule off is not compared with any other.
  const isOn = (unit: string) => !scope.skipped.some((skip) => skip.unit === unit);
  const offered = set.facts.filter(({ id, owners }) => id === "skill/discoveryCharacters" && owners.every(isOn));
  const texts = new Map(
    set.facts.flatMap(({ artifact, id, observation }) =>
      id === "skill/description" && artifact !== undefined && observation.state === "observed"
        ? [[artifact.path, String(observation.value).trim().replaceAll(/\s+/gu, " ")] as const]
        : []
    )
  );
  const evaluated = new Set<string>();
  const groups = new Map<string, { readonly facts: LintFact[]; readonly owners: Set<string>; readonly text: string }>();
  for (const fact of offered) {
    const { artifact, observation, owners: [owner], target } = fact;
    if (owner === undefined || artifact === undefined || observation.state !== "observed") continue;
    evaluated.add(owner);
    const text = texts.get(artifact.path);
    if (text === undefined || text === "") continue;
    const shared = JSON.stringify([findUnit(set, owner)?.plugin ?? "", text]);
    const key = JSON.stringify([target, shared]);
    const group = groups.get(key) ?? { facts: [], owners: new Set(), text: shared };
    group.facts.push(fact);
    group.owners.add(owner);
    groups.set(key, group);
  }
  // One text is one problem, even when the skills that share it differ by target.
  const collisions = new Map<string, LintFact[]>();
  for (const { facts, owners, text } of groups.values()) {
    if (owners.size < 2) continue;
    collisions.set(text, [...(collisions.get(text) ?? []), ...facts]);
  }
  const findings = [...collisions.values()].map((facts): LintFinding => {
    const owners = [...new Set(facts.flatMap((fact) => fact.owners))].toSorted();
    const path = findUnit(set, owners[0] ?? "")?.path;
    return {
      ...findingFor(ruleId),
      severity: severityOf(owners.map((owner) => scope.settings.get(owner))),
      artifacts: [...new Set(facts.flatMap(({ artifact }) => artifact?.path ?? []))].toSorted(),
      message: `${owners.join(", ")} have the same description`,
      owners,
      phase: "rendered",
      ...(path === undefined ? {} : { range: { path } }),
      targets: targetsOf(facts),
    };
  });
  const skipped = [
    ...scope.skipped,
    ...explicitOnlySkips(set).filter(({ unit }) => isOn(unit)),
    ...offered.flatMap(({ observation, owners }): LintSkip[] =>
      observation.state === "unavailable"
        ? owners.map((unit) => ({ detail: observation.reason, reason: "unavailable", unit }))
        : []
    ),
  ];
  return { coverage: coverageOf(ruleId, evaluated.size, skipped), findings };
};

const judgeEvalCoverage = (set: LintFactSet, policy: ResolvedLintPolicy): Judgement => {
  const ruleId = "eval/skill-coverage";
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  const findings: LintFinding[] = [];
  const skipped: LintSkip[] = [...scope.skipped];
  let evaluated = 0;
  for (const unit of set.units.filter(({ kind }) => kind === "skill")) {
    if (unit.draft) {
      skipped.push({ reason: "draft", unit: unit.id });
      continue;
    }
    const setting = scope.settings.get(unit.id);
    if (setting === undefined) continue;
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
      ...findingFor(ruleId),
      severity: severityOf([setting]),
      actual: 0,
      message: `${unit.id} has no eval case or activation probe`,
      owners: [unit.id],
      phase: "source",
      range: { path: unit.path },
    });
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), findings };
};

const LOSS_RULES = [
  "workspace/output-degraded",
  "workspace/output-unproven",
  "workspace/output-unsupported",
] as const satisfies readonly LintLossRuleId[];

/** One loss is one finding for its unit, with every target that has it. */
const judgeLosses = (
  set: LintFactSet,
  ruleId: LintLossRuleId,
  policy: ResolvedLintPolicy,
  { losses }: LintEvidence
): Judgement => {
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  if (losses?.state !== "observed") {
    const detail = losses?.reason ?? "no render results were collected";
    return { coverage: coverageOf(ruleId, 0, [...scope.skipped, { detail, reason: "unavailable", unit: WORKSPACE_UNIT }]), findings: [] };
  }
  const groups = new Map<string, [LintLoss, ...LintLoss[]]>();
  for (const loss of losses.value) {
    if (loss.ruleId !== ruleId || !scope.settings.has(loss.unit)) continue;
    const key = JSON.stringify([loss.unit, loss.featureId, loss.path, loss.reason]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [loss]);
    else group.push(loss);
  }
  const findings = [...groups.values()].map((group): LintFinding => {
    const [{ featureId, path, reason, unit }] = group;
    const targets = [...new Set(group.flatMap(({ target }) => target ?? []))].toSorted();
    return {
      ...findingFor(ruleId),
      severity: severityOf([scope.settings.get(unit)]),
      featureId,
      message: `${targets.length === 0 ? "" : `${targets.join(", ")}: `}${reason}`,
      owners: [unit],
      phase: "rendered",
      range: { path },
      ...(targets.length === 0 ? {} : { targets }),
    };
  });
  return { coverage: coverageOf(ruleId, scope.settings.size, scope.skipped), findings };
};

const judgeGrants = (set: LintFactSet, policy: ResolvedLintPolicy, { access }: LintEvidence): Judgement => {
  const ruleId = "workspace/grant-widened";
  const scope = scopeOf(set, ruleId, policy);
  if (scope === undefined) return disabled(ruleId);
  const skipped: LintSkip[] = [...scope.skipped];
  // Without a baseline there is nothing to compare with, which is not a gap.
  if (access === undefined) return { coverage: coverageOf(ruleId, 0, skipped), findings: [] };
  const { after, before } = access;
  for (const side of [before, after]) {
    if (side.state === "observed") continue;
    skipped.push({ detail: side.reason, reason: "unavailable", unit: WORKSPACE_UNIT });
    return { coverage: coverageOf(ruleId, 0, skipped), findings: [] };
  }
  if (before.state !== "observed" || after.state !== "observed") return disabled(ruleId);
  const findings: LintFinding[] = [];
  let evaluated = 0;
  for (const [unit, targets] of after.value) {
    const setting = scope.settings.get(unit);
    const path = findUnit(set, unit)?.path;
    if (setting === undefined || path === undefined) continue;
    const earlier = before.value.get(unit);
    if (earlier === undefined) {
      skipped.push({ detail: "it isn't live at the baseline", reason: "absent", unit });
      continue;
    }
    const added = [...targets.keys()].filter((target) => !earlier.has(target)).toSorted();
    if (added.length > 0) skipped.push({ detail: "it doesn't render there at the baseline", reason: "absent", targets: added, unit });
    if (added.length < targets.size) evaluated += 1;
    const byChange = new Map<string, Targets[number][]>();
    for (const [target, now] of targets) {
      const then = earlier.get(target);
      if (then === undefined) continue;
      const changes = widenedAccess(then, now);
      if (changes.length === 0) continue;
      const message = changes.join("; ");
      byChange.set(message, [...(byChange.get(message) ?? []), target]);
    }
    for (const [message, affected] of byChange) {
      const names = affected.toSorted();
      findings.push({
        ...findingFor(ruleId),
      severity: severityOf([setting]),
        message: `${names.join(", ")}: ${message}`,
        owners: [unit],
        phase: "rendered",
        range: { path },
        targets: names,
      });
    }
  }
  return { coverage: coverageOf(ruleId, evaluated, skipped), findings };
};

const findingFor = (ruleId: CapabilityRuleId) => ({
  code: ruleId,
  remediation: capabilityRules[ruleId].remediation,
  ruleId,
  scope: ruleId.split("/")[0] as LintFinding["scope"],
});

const coverageOf = (
  ruleId: LintRuleId,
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

/** What pushes a rendered value past its source, in the unit of the fact, largest first. */
const contributorsTo = (
  set: LintFactSet,
  unit: LintUnitSource,
  { id, target }: LintFact
): readonly LintContributor[] => {
  const bySize = (left: LintContributor, right: LintContributor) => right.amount - left.amount;
  if (id === "plugin/discoveryCharacters") {
    return set.facts.flatMap((fact): LintContributor[] => {
      const owner = findUnit(set, fact.owners[0] ?? "");
      const amount = numberIn(fact);
      return fact.id === "skill/discoveryCharacters" && fact.target === target &&
          owner?.plugin === unit.id && amount !== undefined
        ? [{ amount, path: owner.path }]
        : [];
    }).toSorted(bySize);
  }
  if (id !== "skill/bodyCharacters" && id !== "skill/bodyLines") return [];
  const sizeOf = ({ characters = 0, lines = 0 }: LintReferenceEdge) =>
    id === "skill/bodyLines" ? lines : characters;
  const inBody = bodyIncludes(set, unit);
  return inBody.flatMap((edge): LintContributor[] => {
    if (edge.chain.length !== 1 || !("path" in edge.to)) return [];
    const { path } = edge.to;
    return [{
      amount: [edge, ...inBody.filter((nested) => nested.chain[1] === path)]
        .reduce((total, nested) => total + sizeOf(nested), 0),
      path,
      reference: { ...edge.position, path: unit.path },
    }];
  }).toSorted(bySize);
};

/**
 * The includes whose text enters the unit's body, nested ones too. Text below a
 * link, or in a companion file, never does.
 */
export const bodyIncludes = ({ references }: LintFactSet, unit: LintUnitSource): readonly LintReferenceEdge[] => {
  const inlined = references.edges.filter(({ kind, owner }) => kind === "inline" && owner === unit.id);
  const expanded = new Set(inlined.flatMap(({ chain, to }) => "path" in to ? [stepKey([...chain, to.path])] : []));
  return inlined.filter(({ chain }) =>
    chain[0] === unit.path && chain.slice(1).every((_file, index) => expanded.has(stepKey(chain.slice(0, index + 2))))
  );
};

const stepKey = (files: readonly string[]): string => JSON.stringify(files);
