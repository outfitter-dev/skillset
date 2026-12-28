import { capabilityRules, comparePolicies, inactiveReason, packageRules, possibleSettings, settingFor, type ResolvedLintPolicy } from "@skillset/lint";
import { describeLintRule } from "@skillset/schema";
import type {
  LintComparedExample,
  LintComparedPolicyChange,
  LintPolicyChange,
  LintPolicyChangeKind,
  LintPolicyEffect,
  LintRuleId,
  LintRuleSetting,
  LintUnitSource,
  LintWhen,
} from "@skillset/schema";

import { rulesReporting } from "./lint-promises";

const EFFECTS: Readonly<Record<LintPolicyChangeKind, LintPolicyEffect>> = {
  added: "stronger",
  "limit-changed": "unclear",
  "limit-decreased": "stronger",
  "limit-increased": "weaker",
  narrowed: "weaker",
  "other-paths": "unclear",
  removed: "weaker",
  rewritten: "unclear",
  "severity-decreased": "weaker",
  "severity-increased": "stronger",
  "turned-off": "weaker",
  "turned-on": "stronger",
  widened: "stronger",
};

/** What the later policy does differently for these units, and whether that is less or more. */
export function describePolicyChanges(
  before: ResolvedLintPolicy,
  after: ResolvedLintPolicy,
  units: readonly LintUnitSource[]
): readonly LintComparedPolicyChange[] {
  const paths = new Map(units.map(({ id, path }) => [id, path] as const));
  const changes = comparePolicies(before, after, units);
  const isOnSomewhere = (policy: ResolvedLintPolicy, ruleId: LintRuleId, except: LintPolicyChange): boolean => units.some(({ id }) =>
    // A unit with no change is one the rule treats the same, so it is on for that unit in both or in neither.
    !except.units.includes(id) && definedIn(policy, ruleId) && isOn(ruleId, settingFor(policy, ruleId, paths.get(id)))
  );
  const kindsOf = (change: LintPolicyChange): readonly LintPolicyChangeKind[] => {
    const { after: now, before: then, judges, ruleId } = change;
    const [wasOn, isNowOn] = [isOn(ruleId, then), isOn(ruleId, now)];
    if (wasOn && !isNowOn) return [!definedIn(after, ruleId) ? "removed" : isOnSomewhere(after, ruleId, change) ? "narrowed" : "turned-off"];
    if (!wasOn && isNowOn) return [!definedIn(before, ruleId) ? "added" : isOnSomewhere(before, ruleId, change) ? "widened" : "turned-on"];
    const [low, high] = [then?.max ?? Infinity, now?.max ?? Infinity];
    const isCeiling = [before, after].every((policy) => !hasMaxUnderNot(packageRules(policy).get(ruleId)?.when));
    return [
      ...(judges === undefined ? [] : ["rewritten" as const]),
      ...(then?.severity === now?.severity ? [] : [now?.severity === "error" ? "severity-increased" as const : "severity-decreased" as const]),
      ...(low === high ? [] : [!isCeiling ? "limit-changed" as const : high > low ? "limit-increased" as const : "limit-decreased" as const]),
    ];
  };
  const described = changes.map((change) => {
    const kinds = kindsOf(change);
    const effects = new Set(kinds.map((kind) => EFFECTS[kind]));
    const [effect = "unclear"] = effects;
    return { ...change, effect: effects.size === 1 ? effect : "unclear" as const, kinds, units: [...new Set(change.units)] };
  });
  return [...described, ...elsewhere(before, after, new Set(changes.map(({ ruleId }) => ruleId)))]
    .toSorted((left, right) => left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0);
}

const isOn = (ruleId: LintRuleId, setting: LintRuleSetting | undefined): boolean =>
  setting !== undefined && inactiveReason(ruleId, setting) === undefined;

/** A built-in rule is always defined. One of a package is when a declared package has it. */
const definedIn = (policy: ResolvedLintPolicy, ruleId: LintRuleId): boolean =>
  Object.hasOwn(capabilityRules, ruleId) || packageRules(policy).has(ruleId);

/**
 * Whether any part of a change reports less, even beside a part that reports
 * more. A larger limit says nothing about a rule that judges something else now.
 */
export const isPartlyWeaker = ({ kinds }: LintComparedPolicyChange): boolean =>
  kinds.some((kind) => EFFECTS[kind] === "weaker" && !(kind === "limit-increased" && kinds.includes("rewritten")));

/** Whether a larger limit could make the condition hold more often. */
const hasMaxUnderNot = (when: LintWhen | undefined, negated = false): boolean => {
  if (when === undefined) return false;
  if (when.not !== undefined) return hasMaxUnderNot(when.not, !negated);
  const parts = when.all ?? when.any;
  return parts === undefined ? negated && "gt" in when && when.gt === "max" : parts.some((part) => hasMaxUnderNot(part, negated));
};

/** A rule's settings for every path there could be, to tell whether two policies give it the same. */
const settingsEverywhere = (policy: ResolvedLintPolicy, ruleId: LintRuleId): string => JSON.stringify([
  possibleSettings(policy, ruleId).map(({ max, severity }) => severity === "off" ? "off" : `${severity} ${max}`).toSorted(),
  // The same settings at other paths are a change too.
  policy.flatMap(({ policy: { overrides } }) => overrides.flatMap(({ exclude, files, rules }) => rules[ruleId] === undefined ? [] : [[files, exclude, rules[ruleId]]])),
]);

/** Whether a rule judges the same units, the same way, at every path under both policies. */
const isSameRule = (before: ResolvedLintPolicy, after: ResolvedLintPolicy, ruleId: LintRuleId): boolean => {
  const [then, now] = [before, after].map((policy) => {
    const rule = packageRules(policy).get(ruleId);
    return rule === undefined ? undefined : `${rule.subject} ${describeLintRule(rule)}`;
  });
  return definedIn(before, ruleId) && definedIn(after, ruleId) && then === now &&
    settingsEverywhere(before, ruleId) === settingsEverywhere(after, ruleId);
};

/** Rules that work the same for every unit there is, and could work differently for one at another path. */
function elsewhere(before: ResolvedLintPolicy, after: ResolvedLintPolicy, known: ReadonlySet<LintRuleId>): readonly LintComparedPolicyChange[] {
  const named = [before, after].flatMap((policy) => policy.flatMap(({ policy: { overrides } }) => overrides.flatMap(({ rules }) => Object.keys(rules))));
  return [...new Set(named as LintRuleId[])].flatMap((ruleId): LintComparedPolicyChange[] => {
    if (known.has(ruleId) || !definedIn(before, ruleId) || !definedIn(after, ruleId)) return [];
    return settingsEverywhere(before, ruleId) === settingsEverywhere(after, ruleId) ? [] : [{ after: settingFor(after, ruleId), before: settingFor(before, ruleId), effect: "unclear", kinds: ["other-paths"], ruleId, units: [] }];
  });
}

/**
 * Judge by the later policy each example that its own rule reports under the
 * earlier one. This shows a case that was lost when one rule replaced another,
 * though the policy has as many rules and the workspace as many findings.
 * Where only an override decides, a drop can't be shown, so it is unknown.
 */
export function replayExamples(before: ResolvedLintPolicy, after: ResolvedLintPolicy): readonly LintComparedExample[] {
  return [...packageRules(before).values()].flatMap(({ examples, id, subject }) => examples.flatMap((example, index): LintComparedExample[] => {
    if (example.expect !== "finding") return [];
    const then = rulesReporting(before, subject, example);
    const isScoped = then.scoped.includes(id);
    if (!then.found.includes(id) && !isScoped) return [];
    // One that couldn't tell before, and is the same now, says nothing about what changed.
    const others = new Set([
      ...then.found,
      ...then.unknown.flatMap(({ ruleId }) => isSameRule(before, after, ruleId) ? [ruleId] : []),
    ].filter((ruleId) => ruleId !== id));
    const now = rulesReporting(after, subject, example);
    const reportedBy = isSameRule(before, after, id) ? [id] : now.found.filter((ruleId) => !others.has(ruleId));
    const gap = now.unknown.find(({ ruleId }) => !others.has(ruleId)) ?? (isScoped ? then.unknown.find(({ ruleId }) => ruleId === id) : undefined);
    const state = reportedBy.length > 0 ? "kept" : gap === undefined ? "dropped" : "unknown";
    return [{
      index,
      ...(example.name === undefined ? {} : { name: example.name }),
      ...(state === "unknown" && gap !== undefined ? { reason: `${gap.ruleId}: ${gap.reason}` } : {}),
      reportedBy,
      ruleId: id,
      state,
      subject,
    }];
  }));
}
