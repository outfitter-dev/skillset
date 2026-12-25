import { LintPolicyError, policyRules } from "@skillset/schema";
import type {
  LintPolicyChange,
  LintPolicyOrigin,
  LintPolicySummary,
  LintRuleOptions,
  LintRuleSetting,
  LintUnitSource,
  ParsedLintPolicy,
} from "@skillset/schema";

import { capabilityRules, type CapabilityRuleId } from "./capability-catalog";

interface PolicyLayer {
  readonly origin: Exclude<LintPolicyOrigin, { readonly kind: "default" }>;
  readonly policy: Pick<ParsedLintPolicy, "overrides" | "rules">;
}

/** Presets and policies from first to last. A later layer replaces what it sets again. */
export type ResolvedLintPolicy = readonly PolicyLayer[];

/** One policy file, by the path that identifies it however it is reached. */
export interface LintPolicySource {
  readonly path: string;
  readonly policy: ParsedLintPolicy;
}

const RULE_IDS = Object.keys(capabilityRules).toSorted() as CapabilityRuleId[];

const presets: Readonly<Record<string, PolicyLayer["policy"]>> = {
  /** Smaller budgets for what a target loads. It changes no severity. */
  lean: {
    overrides: [],
    rules: {
      "plugin/discovery-budget": { max: 8000 },
      "plugin/skill-count": { max: 20 },
      "skill/body-characters": { max: 10_000 },
      "skill/description-budget": { max: 400 },
    },
  },
  /** Report what a target drops, approximates, or only records. */
  portable: {
    overrides: [],
    rules: {
      "workspace/output-degraded": { severity: "warning" },
      "workspace/output-unproven": { severity: "warning" },
      "workspace/output-unsupported": { severity: "error" },
    },
  },
  /** Every limit is an error to break. It adds no limit. */
  strict: {
    overrides: [],
    rules: {
      "plugin/discovery-budget": { severity: "error" },
      "plugin/skill-count": { severity: "error" },
      "skill/body-characters": { severity: "error" },
      "skill/body-lines": { severity: "error" },
      "skill/description-budget": { severity: "error" },
      "workspace/plugin-count": { severity: "error" },
    },
  },
};

/**
 * Put a policy and everything it extends in order: parents left to right, each
 * after its own parents, then the policy itself. A shared ancestor keeps its
 * first place, so it never undoes a setting made after it.
 */
export const orderPolicyLayers = async (
  root: LintPolicySource,
  read: (reference: string, from: string) => Promise<LintPolicySource>
): Promise<ResolvedLintPolicy> => {
  const layers: PolicyLayer[] = [];
  const placed = new Set<string>();
  const place = (key: string, layer: PolicyLayer) => {
    if (!placed.has(key)) layers.push(layer);
    placed.add(key);
  };
  const visit = async ({ path, policy }: LintPolicySource, trail: readonly string[]): Promise<void> => {
    if (trail.includes(path)) {
      throw new LintPolicyError(`${[...trail.slice(trail.indexOf(path)), path].join(" extends ")}, which is a cycle`);
    }
    if (placed.has(path)) return;
    for (const reference of policy.extends) {
      if (/^\.\.?\//u.test(reference)) {
        await visit(await read(reference, path), [...trail, path]);
        continue;
      }
      const preset = Object.hasOwn(presets, reference) ? presets[reference] : undefined;
      if (preset === undefined) {
        throw new LintPolicyError(
          `${path} extends ${JSON.stringify(reference)}, which is not a preset; expected ${Object.keys(presets).join(", ")}, or a path that starts with ./ or ../`
        );
      }
      place(`preset ${reference}`, { origin: { kind: "preset", name: reference }, policy: preset });
    }
    place(path, { origin: { kind: "policy", path }, policy });
  };
  await visit(root, []);
  return layers;
};

const matches = (patterns: readonly string[], path: string): boolean =>
  patterns.some((pattern) => new Bun.Glob(pattern).match(path));

const applies = (
  { exclude, files }: { readonly exclude: readonly string[]; readonly files: readonly string[] },
  path: string
): boolean => matches(files, path) && !matches(exclude, path);

const judgesKind = (ruleId: CapabilityRuleId, kind: LintUnitSource["kind"]): boolean => {
  const { subject } = policyRules[ruleId];
  return subject === "any" || subject === kind;
};

/** Rules never judge a draft, so no setting matters to one. */
export const judges = (ruleId: CapabilityRuleId, { draft, kind }: LintUnitSource): boolean =>
  !draft && judgesKind(ruleId, kind);

/** What a rule does for the unit authored at `path`, or without one, before any override. */
export const settingFor = (policy: ResolvedLintPolicy, ruleId: CapabilityRuleId, path?: string): LintRuleSetting => {
  const { defaultMax, defaultSeverity = "warning" } = capabilityRules[ruleId];
  const unset: LintPolicyOrigin = { kind: "default" };
  let setting: LintRuleSetting = {
    ...(defaultMax === undefined ? {} : { max: defaultMax }),
    origins: { ...(defaultMax === undefined ? {} : { max: unset }), severity: unset },
    severity: defaultSeverity,
  };
  const apply = (options: LintRuleOptions | undefined, origin: LintPolicyOrigin) => {
    if (options === undefined) return;
    const { max, severity } = options;
    setting = {
      ...setting,
      ...options,
      origins: {
        ...setting.origins,
        ...(max === undefined ? {} : { max: origin }),
        ...(severity === undefined ? {} : { severity: origin }),
      },
    };
  };
  for (const { origin, policy: { overrides, rules } } of policy) {
    apply(rules[ruleId], origin);
    for (const [index, override] of overrides.entries()) {
      if (path !== undefined && applies(override, path)) apply(override.rules[ruleId], { ...origin, override: index });
    }
  }
  return setting;
};

/** Why a rule does nothing under a setting, if it does nothing. */
export const inactiveReason = (ruleId: CapabilityRuleId, { max, severity }: LintRuleSetting): string | undefined => {
  if (severity === "off") return "the policy turns the rule off";
  return max === undefined && "fact" in policyRules[ruleId] ? "no limit is set" : undefined;
};

/** Whether any path can have the rule on, for a caller that must gather evidence for it. */
export const canRun = (policy: ResolvedLintPolicy, ruleId: CapabilityRuleId): boolean =>
  inactiveReason(ruleId, settingFor(policy, ruleId)) === undefined ||
  policy.some(({ policy: { overrides, rules } }) =>
    [rules, ...overrides.map((override) => override.rules)].some((set) => {
      const severity = set[ruleId]?.severity;
      return severity !== undefined && severity !== "off";
    })
  );

/** Every rule that judges a unit of this kind, with its settings there. */
export const rulesFor = (
  policy: ResolvedLintPolicy,
  { kind, path }: LintUnitSource
): readonly (LintRuleSetting & { readonly ruleId: CapabilityRuleId })[] =>
  RULE_IDS.filter((ruleId) => judgesKind(ruleId, kind))
    .map((ruleId) => ({ ruleId, ...settingFor(policy, ruleId, path) }));

export const summarizePolicy = (policy: ResolvedLintPolicy, units: readonly LintUnitSource[]): LintPolicySummary => ({
  layers: policy.map(({ origin }) => origin),
  // Only the workspace's own overrides: one it extends can be written for other workspaces.
  unusedOverrides: (policy.at(-1)?.policy.overrides ?? []).flatMap((override, index) =>
    units.some((unit) =>
      applies(override, unit.path) &&
      RULE_IDS.some((ruleId) => override.rules[ruleId] !== undefined && judges(ruleId, unit))
    ) ? [] : [index]
  ),
});

/** What changes for these units between two policies: where a rule runs, its severity, and its limit. */
export const comparePolicies = (
  before: ResolvedLintPolicy,
  after: ResolvedLintPolicy,
  units: readonly LintUnitSource[]
): readonly LintPolicyChange[] =>
  RULE_IDS.flatMap((ruleId) => {
    const effect = (setting: LintRuleSetting) =>
      inactiveReason(ruleId, setting) === undefined ? `${setting.severity} ${setting.max}` : "off";
    const judged = units.filter((unit) => judges(ruleId, unit));
    const groups = new Map<string, LintPolicyChange & { readonly units: string[] }>();
    for (const unit of judged.length === 0 ? [undefined] : judged) {
      const change = {
        after: settingFor(after, ruleId, unit?.path),
        before: settingFor(before, ruleId, unit?.path),
      };
      if (effect(change.before) === effect(change.after)) continue;
      const key = JSON.stringify(change);
      const group = groups.get(key) ?? { ...change, ruleId, units: [] };
      if (unit !== undefined) group.units.push(unit.id);
      groups.set(key, group);
    }
    return [...groups.values()];
  });
