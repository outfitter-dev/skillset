import type { TARGET_NAMES } from "./contracts";
import type { LintPhase, LintScope, LintUnit } from "./lint-facts";

type TargetName = (typeof TARGET_NAMES)[number];

export const LINT_REPORT_SCHEMA = "skillset.lint.report@1";

/** Stable across releases, unlike the `code` or message of the check behind it. */
export type LintRuleId = `${LintScope}/${string}`;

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
   * skill only a person can invoke, or a unit with nothing to measure.
   */
  readonly reason: "absent" | "draft" | "explicit-only" | "unavailable";
  readonly targets?: readonly TargetName[];
  readonly unit: string;
}

export interface LintRuleCoverage {
  /** Units judged. Missing for a check older than the report, which counts none. */
  readonly evaluated?: number;
  readonly ruleId: LintRuleId;
  readonly skipped: readonly LintSkip[];
  /** `disabled` means no threshold is set, so nothing was compared. */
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

export interface LintReport {
  /** Every known rule once, including those that did not run. */
  readonly coverage: readonly LintRuleCoverage[];
  readonly findings: readonly LintFinding[];
  readonly schema: typeof LINT_REPORT_SCHEMA;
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
