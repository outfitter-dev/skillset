import type { TARGET_NAMES } from "./contracts";
import type { LintFact, LintObservation, LintPhase, LintScope, LintUnit } from "./lint-facts";
import type { LintPolicySeverity } from "./lint-policy";

type TargetName = (typeof TARGET_NAMES)[number];

export const LINT_REPORT_SCHEMA = "skillset.lint.report@1";

/**
 * Stable across releases, unlike the `code` or message of the check behind it.
 * A built-in rule starts with its `LintScope`, and a rule from a package with
 * the package's namespace, which is never a scope.
 */
export type LintRuleId = `${string}/${string}`;

/** A place in an authored file, with one-based line and column when known. */
export interface LintRange {
  readonly column?: number;
  readonly line?: number;
  readonly path: string;
}

/** One file that adds to a measured value, and the reference that pulls it in. */
export interface LintContributor {
  /** In the unit of the finding's threshold. */
  readonly amount: number;
  readonly path: string;
  readonly reference?: LintRange;
}

export type LintFindingSeverity = "error" | "warning";

export interface LintFinding {
  /** The measured value, for a rule with a threshold. */
  readonly actual?: number;
  /** Rendered files the finding is about. */
  readonly artifacts?: readonly string[];
  /** The code the check emits, which for a rule with no older check is its id. */
  readonly code: string;
  /** What adds the most to `actual`, largest first. */
  readonly contributors?: readonly LintContributor[];
  readonly featureId?: string;
  readonly message: string;
  /** Unit ids. Empty when the path belongs to no known unit. */
  readonly owners: readonly string[];
  /** Whether the problem is in authored text or only in what it renders to. */
  readonly phase: LintPhase;
  /** Missing when only a rendered file is known. */
  readonly range?: LintRange;
  readonly remediation?: string;
  readonly ruleId: LintRuleId;
  readonly scope: LintScope;
  readonly severity: LintFindingSeverity;
  /** Targets affected, when the check tells them apart. */
  readonly targets?: readonly TargetName[];
  readonly threshold?: { readonly max: number; readonly unit: LintUnit };
}

/** A unit, or a unit on some targets, that a rule did not judge. */
export interface LintSkip {
  readonly detail?: string;
  /**
   * `unavailable` makes the rule incomplete. The others are settled: a draft, a
   * skill only a person can invoke, a unit with nothing to measure, or one for
   * which the policy turns the rule off or sets no limit. For a rule with a
   * condition, `absent` means the answer rests on a value that does not exist.
   */
  readonly reason: "absent" | "disabled" | "draft" | "explicit-only" | "unavailable";
  readonly targets?: readonly TargetName[];
  readonly unit: string;
}

export interface LintRuleCoverage {
  /** Units judged. Missing for a check older than the report, which counts none. */
  readonly evaluated?: number;
  readonly ruleId: LintRuleId;
  readonly skipped: readonly LintSkip[];
  /** `disabled` means the rule is off or has no limit everywhere, so nothing was compared. */
  readonly state: "disabled" | "incomplete" | "not-applicable" | "ran";
}

/** Output that no rule id covers, or an error that stopped the render. It still counts by severity. */
export interface LintUnrecognized {
  readonly code: string;
  readonly featureId?: string;
  readonly message: string;
  readonly path?: string;
  readonly severity: LintFindingSeverity;
}

/** One package of rules and presets that a policy declares. */
export interface LintPackageIdentity {
  /** The package name, when it is pinned and read from `node_modules`. */
  readonly name?: string;
  /** The prefix of every rule and preset it defines. */
  readonly namespace: string;
  /** Its directory from the workspace root. A link in `node_modules` is already followed. */
  readonly path: string;
  /** The exact version pinned. Missing for a local directory, which is whatever the workspace holds. */
  readonly version?: string;
}

/**
 * Where a setting was written. `override` is its zero-based index in the
 * policy's or preset's `overrides`. A `package` origin without a `preset` is
 * the default that the package gives its own rule.
 */
export type LintPolicyOrigin =
  | { readonly kind: "default" }
  | (LintPackageIdentity & { readonly kind: "package"; readonly override?: number; readonly preset?: string })
  | { readonly kind: "policy"; readonly override?: number; readonly path: string }
  | { readonly kind: "preset"; readonly name: string; readonly override?: number };

/** What a rule does for one unit, and where each option was last set. */
export interface LintRuleSetting {
  readonly max?: number;
  readonly origins: { readonly max?: LintPolicyOrigin; readonly severity: LintPolicyOrigin };
  readonly severity: LintPolicySeverity;
}

/** One rule that works differently under two policies, for the units where it does. */
export interface LintPolicyChange {
  /** Missing when the rule doesn't judge these units now: no declared package defines it, or it judges another kind. */
  readonly after?: LintRuleSetting;
  /** Missing when the rule didn't judge these units then. */
  readonly before?: LintRuleSetting;
  /** What a package's rule judged before and judges now, when that is what changed: a count by name, or a condition in words. */
  readonly judges?: { readonly after: string; readonly before: string };
  readonly ruleId: LintRuleId;
  /** Empty when the workspace has no unit that the rule judges. */
  readonly units: readonly string[];
}

/** The policy a report was made with. */
export interface LintPolicySummary {
  /** Presets and policy files, first to last. Each one can replace what an earlier one set. */
  readonly layers: readonly Exclude<LintPolicyOrigin, { readonly kind: "default" }>[];
  /** Every declared package with the rules it defines. Missing when the policy declares none. */
  readonly packages?: readonly (LintPackageIdentity & { readonly rules: readonly LintRuleId[] })[];
  /** Indexes of the workspace policy's own overrides that apply to no unit. */
  readonly unusedOverrides: readonly number[];
}

/** Something a changed-only run needed and could not have. Each makes the report incomplete. */
export interface LintMissingEvidence {
  /**
   * `baseline-unavailable`: Git could not say what changed.
   * `references-unavailable`: the render failed, so readers of shared files are unknown.
   */
  readonly code: "baseline-unavailable" | "references-unavailable";
  readonly message: string;
}

/** What a changed-only run judged, and what it left out. */
export interface LintSelection {
  /** Changed source and configuration files, including source that Git ignores. */
  readonly changedPaths: readonly string[];
  /** Why every rule unit is selected, when files outside the source root are the cause. */
  readonly everyRule?: string;
  /** Why every unit is selected, when it is not because each one changed. */
  readonly everything?: string;
  /** How many of `changedPaths` Git ignores. Their history is unknown, so they count as changed. */
  readonly ignoredPaths: number;
  readonly missingEvidence: readonly LintMissingEvidence[];
  /** What the report leaves out. These problems do not affect its status. */
  readonly notSelected: {
    readonly errors: number;
    readonly units: number;
    readonly warnings: number;
  };
  /** How many other files changed, such as generated output and files outside the source root. */
  readonly otherChangedPaths: number;
  /** What the policy does differently since then. Missing when there was no policy then or now. */
  readonly policyChanges?: LintObservation<readonly LintPolicyChange[]>;
  /** The Git ref the changes are measured from. */
  readonly since: string;
  /** Selected unit ids: changed units, readers of changed files, and the plugins and workspace around them. */
  readonly units: readonly string[];
  /** Changed source files that belong to no unit and that no unit reads. They select nothing. */
  readonly unownedPaths: readonly string[];
}

export interface LintReport {
  /** Every known rule once, including those that did not run. */
  readonly coverage: readonly LintRuleCoverage[];
  readonly findings: readonly LintFinding[];
  /** Missing when the workspace has no policy, so every rule keeps its default. */
  readonly policy?: LintPolicySummary;
  readonly schema: typeof LINT_REPORT_SCHEMA;
  /** Set for a changed-only run. `coverage` still describes the whole workspace. */
  readonly selection?: LintSelection;
  /** `incomplete` wins over `blocked`, and errors found are still listed. */
  readonly status: "blocked" | "incomplete" | "passed";
  readonly summary: {
    readonly errors: number;
    readonly rulesIncomplete: number;
    readonly rulesRun: number;
    readonly warnings: number;
  };
  readonly unrecognized: readonly LintUnrecognized[];
}

/** What lint knows about one authored path. */
export interface LintExplanation {
  /** Measurements of `units`. */
  readonly facts: readonly LintFact[];
  /** Findings about `units`, and those that the path's text adds to. */
  readonly findings: readonly LintFinding[];
  /** What each rule a policy can set does for `units`. */
  readonly policy: readonly (LintRuleSetting & { readonly ruleId: LintRuleId; readonly unit: string })[];
  /** Where the workspace's policy comes from, as in the report. Empty without one. */
  readonly policyLayers: readonly LintPolicyOrigin[];
  /** Units that read the path as shared text, or why they are unknown. */
  readonly readers: LintObservation<{
    /** Size of the text each reader includes. Missing when no unit includes it. */
    readonly characters?: number;
    readonly direct: readonly string[];
    readonly lines?: number;
    /** Every reader, including those that reach the path through another shared file. */
    readonly transitive: readonly string[];
  }>;
  /** Status of the whole workspace's report, not of this path. */
  readonly status: LintReport["status"];
  /** The unit authored at the path, or the nearest skill or plugin around it. */
  readonly units: readonly string[];
}
