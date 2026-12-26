import type { LintPackageExampleOutcome } from "./lint-package";
import type { LintPackageRef, LintRuleOptions } from "./lint-policy";
import type { LintFinding, LintPackageIdentity, LintReport, LintRuleId, LintRuleSetting, LintSkip } from "./lint-report";

export const LINT_DRAFT_SCHEMA = "skillset.lint.draft@1";

/** One rule that a draft sets. */
export interface LintDraftRule {
  /** The rule's setting for the whole workspace with the selected rules adopted. Missing when no declared package defines it then. */
  readonly after?: LintRuleSetting;
  /** The rule's setting for the whole workspace under the policy as it is. Missing when the policy doesn't know the rule. */
  readonly before?: LintRuleSetting;
  /** The package that defines the rule, when it isn't built in. */
  readonly package?: LintPackageIdentity;
  readonly ruleId: LintRuleId;
  /** Whether this run previews or adopts the rule. */
  readonly selected: boolean;
  /** What the draft sets. An option it leaves out keeps the value the policy has. */
  readonly set: LintRuleOptions;
}

/** One edit that adoption makes to the workspace's policy file. */
export type LintDraftChange =
  | { readonly kind: "package"; readonly namespace: string; readonly package: LintPackageRef }
  | { readonly after: LintRuleOptions; readonly before?: LintRuleOptions; readonly kind: "rule"; readonly ruleId: LintRuleId };

/** One finding, with the authored files of the units it is about and the includes behind it. */
export interface LintDraftMatch {
  /**
   * Each chain of includes that puts text in the unit's rendered body, or that
   * reaches the shared file the finding points at. A chain starts at the unit's
   * own file and ends at the included file. Empty for a finding about authored text.
   */
  readonly expansionPaths: readonly (readonly string[])[];
  readonly finding: LintFinding;
  /** The authored path of each owner, in the order of `finding.owners`. */
  readonly sources: readonly string[];
}

/** What one policy reports over the facts both sides share. */
export interface LintDraftSide {
  /** Rules that could not judge something, so this side can miss findings. */
  readonly incomplete: readonly { readonly ruleId: LintRuleId; readonly skipped: readonly LintSkip[] }[];
  /** Findings of the selected rules. */
  readonly matches: readonly LintDraftMatch[];
  readonly status: LintReport["status"];
  readonly summary: LintReport["summary"];
}

/** One authored unit that gains or loses a finding. */
export interface LintDraftAffectedSource {
  /** Rules that report the unit only with the draft. */
  readonly added: readonly LintRuleId[];
  readonly path: string;
  /** Rules that stop reporting the unit with the draft. */
  readonly removed: readonly LintRuleId[];
  readonly unit: string;
}

/** Why a draft can't be adopted as it is, or why an adoption wrote nothing. */
export interface LintDraftRefusal {
  /**
   * `wrong-example`: a rule doesn't do what one of its examples says.
   * `incomplete`: a side could not judge everything, so the difference is partial.
   * `stale`: something reviewed has changed since the digest was printed.
   * `not-reviewed`: no digest was given.
   */
  readonly code: "incomplete" | "not-reviewed" | "stale" | "wrong-example";
  readonly message: string;
}

/**
 * A draft policy tried against one workspace. `baseline` is the policy as it
 * is, and `current` is the same facts with the selected rules adopted.
 */
export interface LintDraftReport {
  /** Set when adoption was asked for. `written` lists the files it wrote. */
  readonly adoption?: {
    readonly refusals: readonly LintDraftRefusal[];
    readonly state: "adopted" | "refused" | "unchanged";
    readonly written: readonly string[];
  };
  readonly baseline: LintDraftSide;
  /** Why the selected rules can't be adopted. Empty when they can. */
  readonly blocked: readonly LintDraftRefusal[];
  readonly comparison: {
    /** Findings only `current` has, of any rule. */
    readonly added: readonly LintDraftMatch[];
    readonly affectedSources: readonly LintDraftAffectedSource[];
    /** False when either side is incomplete. `added` and `removed` are then only what could be judged. */
    readonly complete: boolean;
    /** Findings only `baseline` has, of any rule. */
    readonly removed: readonly LintDraftMatch[];
  };
  readonly current: LintDraftSide;
  /**
   * Names everything reviewed: the draft, the selection, the policy files and
   * package manifests, the measured facts, and both reports. Adoption needs it.
   */
  readonly digest: string;
  readonly draft: { readonly path: string; readonly rules: readonly LintDraftRule[] };
  /** Every example of every rule in the packages the draft declares. */
  readonly examples: readonly LintPackageExampleOutcome[];
  /** The workspace's own policy file, and what adoption changes in it. `exists` is false when adoption creates it. */
  readonly policy: { readonly changes: readonly LintDraftChange[]; readonly exists: boolean; readonly path: string };
  readonly schema: typeof LINT_DRAFT_SCHEMA;
  /** `incomplete` wins over `blocked`. `ready` says only that adoption is possible, not that the draft is right. */
  readonly status: "blocked" | "incomplete" | "ready";
}
