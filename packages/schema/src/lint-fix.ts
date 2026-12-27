import type { LintFinding, LintReport, LintRuleId, LintUnrecognized } from "./lint-report";

export const LINT_FIX_SCHEMA = "skillset.lint.fix@1";

/** A finding, or a problem lint reports that has no rule id. */
export type LintFixProblem = LintFinding | LintUnrecognized;

export interface LintFixChangedProblem {
  readonly after: LintFixProblem;
  readonly before: LintFixProblem;
  /**
   * Whether the change is a new problem: the severity went up, a measured value
   * went up, a target was added, or a finding without a measure says something else.
   */
  readonly worse: boolean;
}

/** One suggested fix, tried in a disposable copy of the workspace. */
export interface LintFixCandidate {
  /** What the workspace's lint reports differently with the fix. Missing when the changed source could not be linted. */
  readonly comparison?: {
    readonly added: readonly LintFixProblem[];
    readonly changed: readonly LintFixChangedProblem[];
    /** Rules that could not judge everything with the fix. A finding of theirs that is gone is not listed as removed. */
    readonly incomplete: readonly LintRuleId[];
    readonly removed: readonly LintFixProblem[];
    /** Problems from a rule that could not judge everything before the fix, so they are not known to be new. */
    readonly revealed: readonly LintFixProblem[];
  };
  /** Each file the patch changes, as a path from the workspace root. */
  readonly files: readonly { readonly change: "added" | "changed" | "removed"; readonly path: string }[];
  /** The patch, as a path from the workspace root. */
  readonly path: string;
  /** Why the fix is in this state, for a state that the comparison doesn't explain. */
  readonly reason?: string;
  /**
   * - `works`: it removes at least one problem, adds none, and the changed source renders.
   * - `regression`: it adds a problem or makes one worse, whatever else it removes.
   * - `no-effect`: it removes no problem and adds none.
   * - `does-not-render`: the changed source does not load or render, for a reason that is not a finding of a rule.
   * - `incomplete`: nothing got worse, but a rule could not judge everything, so that isn't known to be all.
   * - `unusable`: the patch can't be read, doesn't apply, or changes something other than authored source.
   */
  readonly state: "does-not-render" | "incomplete" | "no-effect" | "regression" | "unusable" | "works";
}

/** Suggested fixes, each compared with the workspace as it is. Nothing in the workspace is written. */
export interface LintFixReport {
  readonly baseline: Pick<LintReport, "status"> & { readonly findings: number };
  readonly candidates: readonly LintFixCandidate[];
  readonly schema: typeof LINT_FIX_SCHEMA;
  /** `ready` when at least one candidate works. `incomplete` when none does and one could not be judged. */
  readonly status: "blocked" | "incomplete" | "ready";
  /** The candidates that work, by path, in the order they were given. */
  readonly works: readonly string[];
}
