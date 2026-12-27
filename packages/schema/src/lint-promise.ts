import type { LintFactId, LintPhase } from "./lint-facts";
import type { LINT_PACKAGE_SUBJECTS } from "./lint-package";
import type { LintPolicySeverity } from "./lint-policy";
import type { LintPolicyOrigin, LintRuleId } from "./lint-report";

/** One value of an example that decided what a rule did with it. */
export interface LintPromiseWitness {
  readonly fact: LintFactId;
  readonly phase: LintPhase;
  /** A count, a text, or the text of one heading. `null` for a value the example says does not exist. */
  readonly value: number | string | null;
}

/** A rule of the policy that reports an example which was promised to pass. */
export interface LintPromiseConflict {
  /** From the policy to the preset or file that set the limit, or the severity of a rule without one. Empty for a default. */
  readonly chain: readonly string[];
  readonly max?: number;
  readonly message: string;
  /** Who set the limit, or the severity of a rule without one. */
  readonly origin: LintPolicyOrigin;
  readonly ruleId: LintRuleId;
  readonly severity: Exclude<LintPolicySeverity, "off">;
  /** An example gives values and names no target, so a rule reports it wherever they hold. */
  readonly target: "any";
  readonly witness: readonly LintPromiseWitness[];
}

/** A rule that could report the example, when nothing here can say whether it does. */
export interface LintPromiseUnknown {
  readonly reason: string;
  readonly ruleId: LintRuleId;
  /** `scope` when an override decides and the example has no path. `value` when the example leaves out what the rule reads. */
  readonly why: "scope" | "value";
}

/**
 * One example that promises to satisfy a whole policy, judged by every rule
 * that the policy has on for that kind of unit. `conflict` wins over
 * `inconclusive`, and `holds` is only about the rules that one example can
 * show: the active rules in `outside` compare units or read rendered output.
 */
export interface LintPromiseOutcome {
  readonly conflicts: readonly LintPromiseConflict[];
  /** Zero-based place in the rule's `examples`. */
  readonly index: number;
  readonly name?: string;
  readonly outside: readonly LintRuleId[];
  readonly path?: string;
  /** What was judged: a preset of the package by name, a policy file by path, or the package's defaults. */
  readonly policy: string;
  /** The rule whose example it is. */
  readonly ruleId: LintRuleId;
  readonly state: "conflict" | "holds" | "inconclusive";
  readonly subject: (typeof LINT_PACKAGE_SUBJECTS)[number];
  readonly unknown: readonly LintPromiseUnknown[];
}
