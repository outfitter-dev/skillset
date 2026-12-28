import type { LintDraftFailure } from "./lint-draft";
import type { LintRuleOptions } from "./lint-policy";
import type { LintFinding, LintPackageIdentity, LintRuleCoverage, LintRuleId, LintSkip } from "./lint-report";

export const LINT_REPLAY_SCHEMA = "skillset.lint.replay@1";

/** Where one snapshot comes from. */
export type LintReplayInput =
  | { readonly kind: "fixture"; readonly path: string }
  | {
      /** The commit the revision named. Missing when it names none in this clone. */
      readonly commit?: string;
      readonly kind: "revision";
      /** The revision as it was given. */
      readonly revision: string;
    };

/** What one rule of the draft reports about one snapshot. */
export interface LintReplayRule extends LintRuleCoverage {
  readonly findings: readonly LintFinding[];
  /**
   * For a rule that compares a count with a limit, the value of each unit it
   * could read, largest first, whatever the limit is. This is what to choose a
   * limit from.
   */
  readonly measured?: readonly { readonly unit: string; readonly value: number }[];
  /**
   * The units that the draft's limit judges and another one could not, because
   * a value it would then rest on is not there. They have no `measured` value.
   */
  readonly unmeasured?: readonly LintSkip[];
}

export interface LintReplaySnapshot {
  /** Of every file in the snapshot, with its path and mode. Missing when it could not be read. */
  readonly digest?: string;
  readonly input: LintReplayInput;
  /** Entries left out of the copy: a link that leaves the snapshot, or a submodule. */
  readonly omitted: readonly string[];
  /** Why the snapshot is not `judged`. */
  readonly reason?: string;
  /** Set when the snapshot loads and doesn't render. */
  readonly renderFailure?: LintDraftFailure;
  /** One for each rule the draft sets. Empty when nothing could be judged. */
  readonly rules: readonly LintReplayRule[];
  /**
   * `judged`: every rule judged everything. `incomplete`: a rule could not, or
   * part of the snapshot was left out. `missing`: the revision or fixture isn't
   * here. `unusable`: it is here, and it doesn't load as a workspace.
   */
  readonly state: "incomplete" | "judged" | "missing" | "unusable";
  /** The id of every unit in the snapshot, judged or not. */
  readonly units: readonly string[];
}

/** One finding that only one of two revisions has. */
export interface LintReplayChange {
  readonly actual?: number;
  readonly owners: readonly string[];
  /** Whether the other revision has every unit the finding is about. A renamed unit is absent under its other name. */
  readonly subject: "absent" | "present";
}

/** How one rule's findings differ between two revisions. */
export type LintReplayRuleComparison =
  | { readonly reason: string; readonly ruleId: LintRuleId; readonly state: "incomplete" }
  | {
      readonly added: readonly LintReplayChange[];
      /** Findings both have, with another measured value. */
      readonly changed: readonly { readonly after?: number; readonly before?: number; readonly owners: readonly string[] }[];
      readonly removed: readonly LintReplayChange[];
      readonly ruleId: LintRuleId;
      readonly state: "compared";
      readonly unchanged: number;
    };

/** What the rules of one draft report about pinned snapshots of a workspace. */
export interface LintReplayReport {
  /** Each revision against the one given before it. Fixtures are not in an order, so they are not compared. */
  readonly comparisons: readonly { readonly from: string; readonly rules: readonly LintReplayRuleComparison[]; readonly to: string }[];
  readonly draft: {
    /** Of the draft and of every package it declares, so that two replays with one digest used the same rules. */
    readonly digest: string;
    readonly packages: readonly LintPackageIdentity[];
    readonly path: string;
    readonly rules: Readonly<Record<string, LintRuleOptions>>;
  };
  readonly schema: typeof LINT_REPLAY_SCHEMA;
  /** Revisions in the order given, then fixtures. */
  readonly snapshots: readonly LintReplaySnapshot[];
  /** `complete` when every snapshot was judged. */
  readonly status: "complete" | "incomplete";
}
