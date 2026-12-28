import type { LintScope } from "./lint-facts";
import type { LintFinding, LintPolicyChange, LintRuleId, LintRuleSetting } from "./lint-report";

export const LINT_COMPARISON_SCHEMA = "skillset.lint.comparison@1";

/** The content or the policy of the earlier or the later revision. */
export type LintSide = "after" | "before";

/** One of the two revisions, and whether its content and its policy could be used. */
export interface LintComparedSide {
  /** Missing when the revision names no commit in this clone. */
  readonly commit?: string;
  /** Of every file in the revision, with its path and mode. */
  readonly digest?: string;
  /** Entries left out of the copy: a link that leaves the revision, or a submodule. */
  readonly omitted: readonly string[];
  readonly policy: {
    /** Of every layer and package that the policy resolves to. Two revisions with one digest have the same rules. */
    readonly digest?: string;
    readonly reason?: string;
    /** `default` when the revision has no policy file. `unsupported` when this Skillset can't resolve the policy. */
    readonly state: "declared" | "default" | "unavailable" | "unsupported";
  };
  readonly reason?: string;
  /** The revision as it was given. */
  readonly revision: string;
  /** `missing` when it isn't in this clone, and `unusable` when it doesn't load as a workspace. */
  readonly state: "loaded" | "missing" | "unusable";
}

/** One revision's content judged by one revision's policy. */
export interface LintComparisonRun {
  readonly content: LintSide;
  /** Missing when the pair could not be run. */
  readonly findings?: number;
  /** Rules that could not judge everything. */
  readonly incomplete: readonly LintRuleId[];
  readonly policy: LintSide;
  readonly state: "complete" | "incomplete" | "unsupported";
}

export type LintPolicyEffect = "stronger" | "unclear" | "weaker";

export type LintPolicyChangeKind =
  /** The rule is on for some units and no longer for these. */
  | "narrowed"
  | "limit-changed"
  | "limit-decreased"
  | "limit-increased"
  /** The settings differ only where no unit is now. */
  | "other-paths"
  | "removed"
  /** The same rule id judges something else. */
  | "rewritten"
  | "severity-decreased"
  | "severity-increased"
  | "added"
  | "turned-off"
  | "turned-on"
  | "widened";

/** One difference between the two policies, whatever the content is. */
export interface LintComparedPolicyChange extends LintPolicyChange {
  /** Whether the later policy reports less for these units, or more. */
  readonly effect: LintPolicyEffect;
  readonly kinds: readonly LintPolicyChangeKind[];
}

/**
 * One example that a rule of the earlier policy reports, judged by the later
 * policy. A rule that already reported the example beside the example's own
 * rule doesn't count as its replacement.
 */
export interface LintComparedExample {
  readonly index: number;
  readonly name?: string;
  /** Why it can't be told. */
  readonly reason?: string;
  readonly reportedBy: readonly LintRuleId[];
  /** The earlier policy's rule that the example belongs to. */
  readonly ruleId: LintRuleId;
  readonly state: "dropped" | "kept" | "unknown";
  readonly subject: LintScope;
}

/**
 * What made a finding differ. `either`: the content alone would do it, and so
 * would the policy alone. `both`: each alone makes a part of the difference.
 * `together`: neither alone would. `unknown`: a rule could not judge everything
 * in some run.
 */
export type LintChangeCause = "both" | "content" | "either" | "policy" | "together" | "unknown";

export interface LintComparedFinding {
  /** Missing when only the earlier revision has the finding. */
  readonly after?: LintFinding;
  /** Missing when only the later revision has the finding. */
  readonly before?: LintFinding;
  readonly cause: LintChangeCause;
  /**
   * `hidden`: the later content breaks the earlier policy, the earlier content
   * did not, and the later policy doesn't report it. Then `after` is the
   * finding that the earlier policy would have.
   */
  readonly change: "added" | "changed" | "hidden" | "removed";
  readonly ruleId: LintRuleId;
  /** The rule's setting for the finding's first unit on each side, and where each option was written. Missing where the rule doesn't exist. */
  readonly settings: { readonly after?: LintRuleSetting; readonly before?: LintRuleSetting };
  /** Units the finding is about that the other revision doesn't have, as when a skill was deleted or renamed. */
  readonly unitsOnlyHere: readonly string[];
}

/** Two revisions of a workspace, with what their content and what their policy changed. */
export interface LintComparisonReport {
  readonly after: LintComparedSide;
  readonly before: LintComparedSide;
  /** Examples in the packages of the earlier policy. */
  readonly examples: readonly LintComparedExample[];
  readonly findings: readonly LintComparedFinding[];
  readonly policyChanges: readonly LintComparedPolicyChange[];
  /** Each content under each policy, so that one can change while the other stays. */
  readonly runs: readonly LintComparisonRun[];
  readonly schema: typeof LINT_COMPARISON_SCHEMA;
  /** `incomplete` when some run is. It never says whether the change is acceptable: this is evidence, not a gate. */
  readonly status: "complete" | "incomplete";
  /** Findings that both revisions have, unchanged. Missing when a pair could not be run, and then `findings` is empty because nothing was compared. */
  readonly unchanged?: number;
  /** Whether a part of the policy got weaker or an example was dropped. Missing when the policies could not be compared. */
  readonly weaker?: boolean;
}
