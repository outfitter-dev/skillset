import type { LintPackageExampleOutcome } from "./lint-package";
import type { LintPackageRef, LintRuleOptions } from "./lint-policy";
import type { LintPromiseOutcome } from "./lint-promise";
import type {
  LintFinding,
  LintPackageIdentity,
  LintReport,
  LintRuleCoverage,
  LintRuleId,
  LintRuleSetting,
  LintSkip,
  LintUnrecognized,
} from "./lint-report";

export const LINT_DRAFT_SCHEMA = "skillset.lint.draft@1";

/** One rule that a draft sets. */
export interface LintDraftRule {
  /** The rule's setting for the whole workspace with the selected rules adopted. Missing when no declared package defines it then. */
  readonly after?: LintRuleSetting;
  /** The rule's setting for the whole workspace under the policy as it is. Missing when the policy doesn't know the rule. */
  readonly before?: LintRuleSetting;
  /**
   * Why the rule judged nothing with the draft, for a selected rule. It then
   * has no findings, and that says nothing about what it would report.
   */
  readonly notJudged?: string;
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

/** One rule that nobody selected and that adoption turns on, because it declares the rule's package. */
export interface LintDraftActivation {
  readonly ruleId: LintRuleId;
  /** What the rule does then, and where each option comes from. */
  readonly setting: LintRuleSetting;
}

/** One finding, with the authored files of the units it is about and the includes behind it. */
export interface LintDraftMatch {
  /**
   * Each chain of includes behind the finding: one that supplies the heading
   * that matched, one that adds to a body that is too large, or one that
   * reaches the shared file the finding points at. A chain starts at the unit's
   * own file and ends at the included file. Empty when no include is known to be
   * behind the finding.
   */
  readonly expansionPaths: readonly (readonly string[])[];
  readonly finding: LintFinding;
  /**
   * Other chains of the unit's includes, when what they add to the finding
   * can't be known. Missing when `expansionPaths` is the whole answer.
   */
  readonly possiblePaths?: readonly (readonly string[])[];
  /** The authored path of each owner, in the order of `finding.owners`. */
  readonly sources: readonly string[];
}

/** One finding that both sides have, with a different severity or limit. `finding` is the one with the draft. */
export interface LintDraftChangedMatch extends LintDraftMatch {
  /** The finding under the policy as it is. */
  readonly before: LintFinding;
}

/** The error that stopped the render. `ruleId` is set when a rule reports it. */
export type LintDraftFailure = LintUnrecognized & { readonly ruleId?: LintRuleId };

/** What one policy reports over the facts both sides share. */
export interface LintDraftSide {
  /** What each selected rule judged. A rule that this side's policy doesn't know has no entry. */
  readonly coverage: readonly LintRuleCoverage[];
  /** Rules that could not judge something, so this side can miss findings. */
  readonly incomplete: readonly { readonly ruleId: LintRuleId; readonly skipped: readonly LintSkip[] }[];
  /** Findings of the selected rules. */
  readonly matches: readonly LintDraftMatch[];
  /** Why the workspace could not be rendered, which leaves rendered values unknown. */
  readonly renderFailure?: LintDraftFailure;
  readonly status: LintReport["status"];
  readonly summary: LintReport["summary"];
}

/** One authored unit that gains or loses a finding, or has one that changes. */
export interface LintDraftAffectedSource {
  /** Rules that report the unit only with the draft. */
  readonly added: readonly LintRuleId[];
  /** Rules that report the unit on both sides, with a different severity or limit. */
  readonly changed: readonly LintRuleId[];
  readonly path: string;
  /** Rules that stop reporting the unit with the draft. */
  readonly removed: readonly LintRuleId[];
  readonly unit: string;
}

/** One entry that adoption wrote, where it came from, and what puts the file back. */
export interface LintDraftUndoStep {
  /** `remove` deletes the entry. `restore` writes `restore` in its place. */
  readonly action: "remove" | "restore";
  /** The entry in the policy file, such as `rules.skill/body-lines` or `packages.acme`. */
  readonly entry: string;
  /** The draft that set it, and the package that defines the rule or is declared. */
  readonly origin: { readonly draft: string; readonly package?: LintPackageIdentity };
  /** What the entry held before, for `restore`. */
  readonly restore?: LintRuleOptions;
  /** What adoption wrote there. */
  readonly wrote: LintPackageRef | LintRuleOptions;
}

/** How to reverse one adoption by hand. Skillset has no command that does it. */
export interface LintDraftUndo {
  /** True when adoption made the file, so deleting it reverses everything. */
  readonly created: boolean;
  readonly file: string;
  /** What to mind while editing by hand. */
  readonly note: string;
  readonly steps: readonly LintDraftUndoStep[];
}

/** Why a draft can't be adopted as it is, or why an adoption wrote nothing. */
export interface LintDraftRefusal {
  /**
   * `wrong-example`: a rule doesn't do what one of its examples says.
   * `broken-promise`: with the draft, a rule reports an example that promises to satisfy the whole policy.
   * `incomplete`: a side could not judge everything, so the difference is partial.
   * `stale`: something reviewed has changed since the digest was printed.
   * `not-reviewed`: no digest was given.
   */
  readonly code: "broken-promise" | "incomplete" | "not-reviewed" | "stale" | "wrong-example";
  readonly message: string;
}

/**
 * A draft policy tried against one workspace. `baseline` is the policy as it
 * is, and `current` is the same facts with the selected rules adopted.
 */
export interface LintDraftReport {
  /** Set when adoption was asked for. `written` lists the files it wrote, and `undo` says how to reverse them. */
  readonly adoption?: {
    readonly refusals: readonly LintDraftRefusal[];
    readonly state: "adopted" | "refused" | "unchanged";
    /** Present when something was written. */
    readonly undo?: LintDraftUndo;
    readonly written: readonly string[];
  };
  /**
   * The command that adopts what this preview shows. Missing when nothing is
   * left to adopt, or when the rules can't be adopted as they are.
   */
  readonly adoptCommand?: {
    /** The program and its arguments, with the workspace root. Run them as they are, without a shell. */
    readonly argv: readonly string[];
    /** The same command for a POSIX shell. Missing when an argument has a character that is not safe to print or paste. */
    readonly shell?: string;
  };
  readonly baseline: LintDraftSide;
  /** Why the selected rules can't be adopted. Empty when they can. */
  readonly blocked: readonly LintDraftRefusal[];
  readonly comparison: {
    /** Findings only `current` has, of any rule. */
    readonly added: readonly LintDraftMatch[];
    readonly affectedSources: readonly LintDraftAffectedSource[];
    /** Findings both sides have whose severity or limit is different, of any rule. */
    readonly changed: readonly LintDraftChangedMatch[];
    /** False when either side is incomplete. The lists are then only what could be judged. */
    readonly complete: boolean;
    /** Findings only `baseline` has, of any rule. */
    readonly removed: readonly LintDraftMatch[];
    /** Findings of the selected rules that are the same on both sides. */
    readonly unchanged: readonly LintDraftMatch[];
  };
  readonly current: LintDraftSide;
  /**
   * Names everything reviewed: the draft, the selection, the policy files and
   * package manifests, the measured facts, both reports, and the rest of this
   * report. Adoption needs it.
   */
  readonly digest: string;
  readonly draft: { readonly path: string; readonly rules: readonly LintDraftRule[] };
  /** Every example of every rule in the packages the draft declares. */
  readonly examples: readonly LintPackageExampleOutcome[];
  /** The workspace's own policy file, and what adoption changes in it. */
  readonly policy: {
    /** Every rule that adoption turns on without being asked to, whether or not it has findings. */
    readonly activates: readonly LintDraftActivation[];
    readonly changes: readonly LintDraftChange[];
    /** False when adoption creates the file. */
    readonly exists: boolean;
    readonly path: string;
  };
  /**
   * Every example that promises to satisfy a whole policy, judged by the policy
   * with the draft. Only a conflict that the policy doesn't have already blocks adoption.
   */
  readonly promises: readonly LintPromiseOutcome[];
  readonly schema: typeof LINT_DRAFT_SCHEMA;
  /** `incomplete` wins over `blocked`. `ready` says only that adoption is possible, not that the draft is right. */
  readonly status: "blocked" | "incomplete" | "ready";
}
