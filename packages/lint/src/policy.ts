import { describeLintRule, LINT_PRESETS, LintPolicyError, policyRules } from "@skillset/schema";
import type {
  LintPackageIdentity,
  LintPolicyChange,
  LintPolicyOrigin,
  LintPolicySummary,
  LintRuleId,
  LintRuleOptions,
  LintRuleSetting,
  LintUnitSource,
  ParsedLintPackage,
  PolicyRule,
} from "@skillset/schema";

import { capabilityRules, type CapabilityRuleId } from "./capability-catalog";

type Rules = Readonly<Record<string, LintRuleOptions | undefined>>;

/** A package that a policy declares, as checked data, with where it was read. */
export interface LintPackageSource {
  readonly identity: LintPackageIdentity;
  readonly manifest: ParsedLintPackage;
}

interface PolicyLayer {
  readonly origin: Exclude<LintPolicyOrigin, { readonly kind: "default" }>;
  /** The packages whose rules this layer can set. */
  readonly packages?: readonly LintPackageSource[];
  readonly policy: {
    readonly overrides: readonly { readonly exclude: readonly string[]; readonly files: readonly string[]; readonly rules: Rules }[];
    readonly rules: Rules;
  };
}

/** Presets and policies from first to last. A later layer replaces what it sets again. */
export type ResolvedLintPolicy = readonly PolicyLayer[];

/**
 * One policy file or package preset. `path` identifies it however it is
 * reached: a file by its path, and a preset by its full name.
 */
export interface LintPolicySource extends Pick<PolicyLayer, "packages"> {
  /** Left out for a policy file. */
  readonly origin?: PolicyLayer["origin"];
  readonly path: string;
  readonly policy: PolicyLayer["policy"] & { readonly extends: readonly string[] };
}

/** A rule that a package defines, with its id and where the package was read. */
export type PackagedLintRule = ParsedLintPackage["rules"][string] & {
  readonly id: LintRuleId;
  readonly package: LintPackageIdentity;
};

const packaged = new WeakMap<ResolvedLintPolicy, ReadonlyMap<string, PackagedLintRule>>();

/** Every rule of every package the policy declares, by id. */
export const packageRules = (policy: ResolvedLintPolicy): ReadonlyMap<string, PackagedLintRule> => {
  const known = packaged.get(policy);
  if (known !== undefined) return known;
  const rules = new Map(policy.flatMap(({ packages = [] }) => packages).flatMap(({ identity, manifest }) =>
    Object.entries(manifest.rules).map(([id, rule]) => [id, { ...rule, id: id as LintRuleId, package: identity }] as const)
  ).toSorted(([left], [right]) => left < right ? -1 : 1));
  packaged.set(policy, rules);
  return rules;
};

const isBuiltIn = (ruleId: string): ruleId is CapabilityRuleId => Object.hasOwn(capabilityRules, ruleId);

const RULE_IDS = Object.keys(capabilityRules).toSorted() as CapabilityRuleId[];

const presets: Readonly<Record<(typeof LINT_PRESETS)[number], PolicyLayer["policy"]>> = {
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
  /** Every built-in limit is an error to break. It adds no limit, and sets no rule of a package. */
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
  read: (reference: string, from: LintPolicySource) => Promise<LintPolicySource>
): Promise<ResolvedLintPolicy> => {
  const layers: PolicyLayer[] = [];
  const placed = new Set<string>();
  const place = (key: string, layer: PolicyLayer) => {
    if (!placed.has(key)) layers.push(layer);
    placed.add(key);
  };
  const visit = async (source: LintPolicySource, trail: readonly string[]): Promise<void> => {
    const { origin = { kind: "policy", path: source.path }, packages, path, policy } = source;
    if (trail.includes(path)) {
      throw new LintPolicyError(`${[...trail.slice(trail.indexOf(path)), path].join(" extends ")}, which is a cycle`);
    }
    if (placed.has(path)) return;
    for (const reference of policy.extends) {
      // A file is `./` or `../`, and a preset of a package is `<namespace>/<name>`.
      if (reference.includes("/")) {
        await visit(await read(reference, source), [...trail, path]);
        continue;
      }
      const name = LINT_PRESETS.find((preset) => preset === reference);
      if (name === undefined) {
        throw new LintPolicyError(
          `${path} extends ${JSON.stringify(reference)}, which is not a preset; expected ${LINT_PRESETS.join(", ")}, or a path that starts with ./ or ../, or a preset of a declared package`
        );
      }
      place(`preset ${name}`, { origin: { kind: "preset", name }, policy: presets[name] });
    }
    place(path, { origin, ...(packages === undefined ? {} : { packages }), policy });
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

/** Every rule the policy can set, built in or from a package it declares. */
const ruleIdsOf = (policy: ResolvedLintPolicy): readonly LintRuleId[] =>
  [...RULE_IDS, ...[...packageRules(policy).values()].map(({ id }) => id)].toSorted();

const subjectOf = (policy: ResolvedLintPolicy, ruleId: string): PolicyRule["subject"] | undefined =>
  isBuiltIn(ruleId) ? policyRules[ruleId].subject : packageRules(policy).get(ruleId)?.subject;

const judgesKind = (policy: ResolvedLintPolicy, ruleId: string, kind: LintUnitSource["kind"]): boolean => {
  const subject = subjectOf(policy, ruleId);
  return subject === "any" || subject === kind;
};

/** Rules never judge a draft, so no setting matters to one. */
export const judges = (policy: ResolvedLintPolicy, ruleId: string, { draft, kind }: LintUnitSource): boolean =>
  !draft && judgesKind(policy, ruleId, kind);

/** A rule's own severity and limit, and who gave them: Skillset, or the package that defines the rule. */
const defaultsOf = (
  policy: ResolvedLintPolicy,
  ruleId: string
): { readonly defaultMax: number | undefined; readonly defaultSeverity: LintRuleSetting["severity"]; readonly unset: LintPolicyOrigin } => {
  const rule = packageRules(policy).get(ruleId);
  if (rule !== undefined) {
    return { defaultMax: rule.max, defaultSeverity: rule.severity, unset: { ...rule.package, kind: "package" } };
  }
  if (!isBuiltIn(ruleId)) throw new TypeError(`no rule is named ${ruleId}`);
  const { defaultMax, defaultSeverity = "warning" } = capabilityRules[ruleId];
  return { defaultMax, defaultSeverity, unset: { kind: "default" } };
};

/** What a rule does for the unit authored at `path`, or without one, before any override. */
export const settingFor = (policy: ResolvedLintPolicy, ruleId: LintRuleId, path?: string): LintRuleSetting => {
  const { defaultMax, defaultSeverity, unset } = defaultsOf(policy, ruleId);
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
export const inactiveReason = (ruleId: LintRuleId, { max, severity }: LintRuleSetting): string | undefined => {
  if (severity === "off") return "the policy turns the rule off";
  // A rule from a package has the limit its package gives it, or needs none.
  return max === undefined && isBuiltIn(ruleId) && "fact" in policyRules[ruleId] ? "no limit is set" : undefined;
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
): readonly (LintRuleSetting & { readonly ruleId: LintRuleId })[] =>
  ruleIdsOf(policy).filter((ruleId) => judgesKind(policy, ruleId, kind))
    .map((ruleId) => ({ ruleId, ...settingFor(policy, ruleId, path) }));

export const summarizePolicy = (policy: ResolvedLintPolicy, units: readonly LintUnitSource[]): LintPolicySummary => ({
  layers: policy.map(({ origin }) => origin),
  ...packagesOf(policy),
  // Only the workspace's own overrides: one it extends can be written for other workspaces.
  unusedOverrides: (policy.at(-1)?.policy.overrides ?? []).flatMap((override, index) =>
    units.some((unit) =>
      applies(override, unit.path) &&
      ruleIdsOf(policy).some((ruleId) => override.rules[ruleId] !== undefined && judges(policy, ruleId, unit))
    ) ? [] : [index]
  ),
});

/** Each declared package once, by namespace, however many files declare it. */
const packagesOf = (policy: ResolvedLintPolicy): Pick<LintPolicySummary, "packages"> => {
  const packages = new Map(policy.flatMap(({ packages: declared = [] }) => declared).map(({ identity, manifest }) =>
    [identity.namespace, { ...identity, rules: Object.keys(manifest.rules) as LintRuleId[] }] as const
  ));
  return packages.size === 0 ? {} : { packages: [...packages.values()].toSorted((left, right) => left.namespace < right.namespace ? -1 : 1) };
};

/**
 * What changes for these units between two policies: where a rule runs, its
 * severity, and its limit. A rule from a package can also be new, be gone, or
 * judge something else under the same name.
 */
export const comparePolicies = (
  before: ResolvedLintPolicy,
  after: ResolvedLintPolicy,
  units: readonly LintUnitSource[]
): readonly LintPolicyChange[] =>
  [...new Set([...ruleIdsOf(before), ...ruleIdsOf(after)])].toSorted().flatMap((ruleId) => {
    const settingIn = (policy: ResolvedLintPolicy, unit?: LintUnitSource) =>
      subjectOf(policy, ruleId) === undefined || (unit !== undefined && !judges(policy, ruleId, unit))
        ? undefined
        : settingFor(policy, ruleId, unit?.path);
    const effect = (policy: ResolvedLintPolicy, setting: LintRuleSetting | undefined) => {
      if (setting === undefined || inactiveReason(ruleId, setting) !== undefined) return "off";
      const { count, subject = "", when } = packageRules(policy).get(ruleId) ?? {};
      return `${setting.severity} ${setting.max} ${subject} ${JSON.stringify(when ?? count ?? "")}`;
    };
    // A package can drop a rule, or point it at another kind of unit, so either side can judge a unit alone.
    const judged = units.filter((unit) => judges(before, ruleId, unit) || judges(after, ruleId, unit));
    const [read, reads] = [before, after].map((policy) => {
      const rule = packageRules(policy).get(ruleId);
      return rule === undefined ? undefined : describeLintRule(rule);
    });
    const groups = new Map<string, LintPolicyChange & { readonly units: string[] }>();
    for (const unit of judged.length === 0 ? [undefined] : judged) {
      const now = settingIn(after, unit);
      const then = settingIn(before, unit);
      if (effect(before, then) === effect(after, now)) continue;
      const change = {
        ...(now === undefined ? {} : { after: now }),
        ...(then === undefined ? {} : { before: then }),
        ...(now === undefined || then === undefined || read === undefined || reads === undefined || read === reads
          ? {}
          : { judges: { after: reads, before: read } }),
      };
      const key = JSON.stringify(change);
      const group = groups.get(key) ?? { ...change, ruleId, units: [] };
      if (unit !== undefined) group.units.push(unit.id);
      groups.set(key, group);
    }
    return [...groups.values()];
  });
