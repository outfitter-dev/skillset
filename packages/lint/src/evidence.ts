import type { LintObservation, TARGET_NAMES } from "@skillset/schema";

type TargetName = (typeof TARGET_NAMES)[number];

/**
 * Three ways a target can fall short of the source: it has no place for
 * something, it receives an approximation, or it receives only a record that
 * nothing there is known to act on.
 */
export type LintLossRuleId =
  | "workspace/output-degraded"
  | "workspace/output-unproven"
  | "workspace/output-unsupported";

/** One render result that says a target does not get what the source asks for. */
export interface LintLoss {
  readonly featureId: string;
  readonly path: string;
  readonly reason: string;
  readonly ruleId: LintLossRuleId;
  readonly target?: TargetName;
  readonly unit: string;
}

/** What one unit may do on one target, as its rendered files declare it. */
export interface LintAccess {
  /** Tools and modes it is given, such as `Bash(git *)`. `*` is every tool. */
  readonly grants: readonly string[];
  /** Tools it is denied, such as `mcp__*`. */
  readonly denials: readonly string[];
  /** Set when it has only the tools in `grants`, and not when they are the ones it can use without asking. */
  readonly onlyGranted?: boolean;
  /** Other limits it runs under, in words that complete "no longer". */
  readonly limits: readonly string[];
}

export type LintAccessByUnit = ReadonlyMap<string, ReadonlyMap<TargetName, LintAccess>>;

/** What some rules read besides facts. A caller gathers it only when such a rule can run. */
export interface LintEvidence {
  /** Set when there is a baseline to compare with. */
  readonly access?: {
    readonly after: LintObservation<LintAccessByUnit>;
    readonly before: LintObservation<LintAccessByUnit>;
  };
  readonly losses?: LintObservation<readonly LintLoss[]>;
}
