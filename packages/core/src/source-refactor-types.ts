import type { LintFinding, LintRuleId, LintUnrecognized } from "@skillset/schema";

import type {
  SourceMutationOperation,
  SourceRenameGeneratedOperation,
} from "./source-rename-types";
import type { TargetName } from "./types";
import type { WorkspaceTransactionOptions } from "./workspace-transaction";

/** `fold` turns a skill into a reference playbook of another skill; `extract` is its inverse. */
export type SourceRefactorKind = "extract" | "fold";

export interface SourceRefactorRequest {
  /** Menu text for the skill that `extract` creates. A person writes it; the planner never derives it from the playbook. */
  readonly description?: string;
  readonly from: string;
  readonly operation: SourceRefactorKind;
  readonly rootPath: string;
  readonly to: string;
}

/** One authored file and where the plan puts it. */
export interface SourceRefactorMapping {
  readonly from: string;
  readonly role: "companion" | "entry";
  readonly to: string;
}

/** Why the plan cannot be written. A refused plan still shows everything it found. */
export interface SourceRefactorRefusal {
  readonly code:
    | "agent-reference"
    | "config-reference"
    | "denied-tools"
    | "evaluations"
    | "explicit-only"
    | "generated-output"
    | "hooks"
    | "isolated-compile"
    | "link"
    | "live-reference"
    | "location-variable"
    | "pending-change"
    | "plugin-reference"
    | "preprocessing"
    | "rendered-text"
    | "resources"
    | "skill-syntax";
  readonly message: string;
}

/** Generated files the isolated compile added, changed and removed. */
export interface SourceRefactorCollateral {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
}

export interface SourceRefactorEvaluation {
  readonly count: number;
  readonly effect: string;
  readonly kind: "activation-probe" | "eval-case";
  readonly path?: string;
  readonly skill: string;
}

/** A way into a skill that stops existing once the plan is written. */
export interface SourceRefactorDirectEntryLoss {
  readonly loss: "auto-selection" | "direct-invocation";
  readonly skill: string;
  readonly target: TargetName;
}

/** Characters, counted as lint facts count them, before and after the plan. */
export interface SourceRefactorContext {
  /** Descriptions the target loads up front for the skills this plan touches. */
  readonly menuCharacters: { readonly after: number; readonly before: number };
  /**
   * Text a reader loads to reach the moved content: the entry body, and the
   * playbook when there is one. `null` where the target renders no skill that
   * holds the content, so nothing there can reach it.
   */
  readonly routeCharacters: { readonly after: number | null; readonly before: number | null };
  readonly target: TargetName;
}

export interface SourceRefactorPermission {
  /** Whether only a person can invoke the skill the content lives in. `null` on a side where the target does not render that skill. */
  readonly explicitOnly: { readonly after: boolean | null; readonly before: boolean | null };
  /** Tool grants the new home has that the content did not. Its steps run with them once the plan is written. */
  readonly gainedGrants: readonly string[];
  /** Tool denials the content had that its new home lacks. A plan that loses one is refused. */
  readonly lostDenials: readonly string[];
  /** Tool grants the content had that its new home lacks. The plan never adds them. */
  readonly missingGrants: readonly string[];
  /** `gained` where the target renders the new home and did not render the old one, `lost` for the reverse. */
  readonly reach: "gained" | "kept" | "lost";
  readonly target: TargetName;
}

/** A Markdown link destination the plan rewrites, because it names a file the plan moves. */
export interface SourceRefactorLinkRewrite {
  readonly from: string;
  /** The document that holds the link, at the path it has after the plan. */
  readonly path: string;
  readonly to: string;
}

/**
 * One moved file whose render before the change was compared with its render
 * after it, for one output. It says what was compared and no more: a pair that
 * differs by more than the plan shows is a `rendered-text` refusal, and a pair
 * that could not be formed is a task.
 */
export interface SourceRefactorComparison {
  /** The rendered file after the change. */
  readonly after: string;
  /** The rendered file before the change. */
  readonly before: string;
  /** The source file, at the path it has before the plan. */
  readonly from: string;
  /** Who reads the output: target names, and a standard profile where one is rendered. */
  readonly targets: string;
}

/** A source file the plan read whole. The digest covers its mode and a hash of its raw bytes. */
export interface SourceRefactorInput {
  readonly mode: string;
  readonly path: string;
  readonly sha256: string;
}

/** Another place the content could live, with what it would cost. Only `selected` is planned. */
export interface SourceRefactorAlternative {
  readonly costs: readonly string[];
  readonly placement: string;
  readonly selected: boolean;
}

/**
 * What the change does to `skillset check --only lint` under the workspace's
 * own policy. A finding about a file the plan moves is removed at its old path
 * and added at its new one. Lint never refuses a plan.
 */
export type SourceRefactorLint =
  | {
      readonly added: readonly SourceRefactorLintProblem[];
      /** The same rule on the same units and file, saying something else than before. */
      readonly changed: readonly { readonly after: SourceRefactorLintProblem; readonly before: SourceRefactorLintProblem }[];
      /** Rules that could not judge everything before the change or after it, so a finding of theirs can be missing here. */
      readonly incomplete: readonly LintRuleId[];
      readonly removed: readonly SourceRefactorLintProblem[];
      readonly state: "compared";
    }
  | { readonly reason: string; readonly state: "unavailable" };

/** A finding, or a problem lint reports that has no rule id. */
export type SourceRefactorLintProblem = LintFinding | LintUnrecognized;

/** One state of the disposable workspace. `digest` covers the path, mode and bytes of every rendered file the build owns whole, locks aside. */
export interface SourceRefactorIsolationState {
  readonly digest: string;
  readonly files: number;
  readonly skills: readonly string[];
  readonly state: "before" | "final" | "intermediate";
}

export interface SourceRefactorIsolation {
  /** A byte-identical rebuild shows the output can be reproduced. It shows nothing about behavior. */
  readonly proves: "reproduction only";
  /** Whether the written output equals the output derived before writing, and a second derivation agrees. */
  readonly rebuildIdentical: boolean;
  readonly states: readonly SourceRefactorIsolationState[];
}

/** What the contributor replay tools read. `mapping` has the shape of `catalog-route-mapping@1`. */
export interface SourceRefactorReplay {
  readonly mapping: {
    readonly from: "before";
    readonly requests: Readonly<Record<string, never>>;
    readonly schema: "catalog-route-mapping@1";
    readonly skills: Readonly<Record<string, SourceRefactorReplaySkill>>;
    readonly to: readonly ["after"];
  };
  readonly permissions: readonly SourceRefactorPermission[];
  /** Skill-relative file paths before and after, for requests that expect a file. */
  readonly references: readonly { readonly from: string; readonly to: string }[];
}

export type SourceRefactorReplaySkill =
  | { readonly kind: "kept" }
  | { readonly kind: "merged"; readonly reference: string; readonly to: string }
  | { readonly kind: "split"; readonly to: readonly { readonly skill: string }[] };

export interface SourceRefactorPlan {
  readonly alternatives: readonly SourceRefactorAlternative[];
  readonly collateral: SourceRefactorCollateral;
  readonly context: readonly SourceRefactorContext[];
  /** What `--reviewed` takes. It covers every field of the plan. */
  readonly digest: string;
  readonly directEntryLosses: readonly SourceRefactorDirectEntryLoss[];
  readonly evaluations: readonly SourceRefactorEvaluation[];
  readonly from: string;
  readonly generatedOperations: readonly SourceRenameGeneratedOperation[];
  /** Every file the plan moves, and the `SKILL.md` of the skill that holds the playbook. */
  readonly inputs: readonly SourceRefactorInput[];
  readonly isolation?: SourceRefactorIsolation;
  readonly linkRewrites: readonly SourceRefactorLinkRewrite[];
  readonly lint: SourceRefactorLint;
  readonly mapping: readonly SourceRefactorMapping[];
  /**
   * Whether the changed source rendered. When it did not, `context` and
   * `permissions` are empty: no number or grant is reported that was not
   * observed.
   */
  readonly observed: boolean;
  readonly operation: SourceRefactorKind;
  readonly operations: readonly SourceMutationOperation[];
  readonly permissions: readonly SourceRefactorPermission[];
  readonly planHash: string;
  readonly rationale: readonly string[];
  readonly refusals: readonly SourceRefactorRefusal[];
  readonly removeEmptyParents: true;
  /** Each moved file and output whose rendered text was compared before and after. Empty when the changed source did not render. */
  readonly renderedComparisons: readonly SourceRefactorComparison[];
  readonly replay: SourceRefactorReplay;
  /** The identity of each file the plan moves. The write checks it again on the file it has secured, before the file lands. */
  /** The destination's `SKILL.md` as it was read. It is not written, and the write is undone if it changed. */
  readonly readOnlyInputs: readonly { readonly content: string; readonly path: string }[];
  readonly sourceTreeIdentities: readonly { readonly hash: string; readonly path: string }[];
  /**
   * `applied` means the source is absent or holds no file and the destination
   * exists, so there is nothing to do. It does not say which command wrote the destination.
   */
  readonly state: "applied" | "ready" | "refused";
  /** Work the plan leaves to a person. None of it is written. */
  readonly tasks: readonly string[];
  readonly to: string;
}

export interface SourceRefactorApplyRequest extends SourceRefactorRequest {
  /** The digest of the plan the person reviewed. */
  readonly reviewed: string;
  /** Runs before the plan is made again inside the write. @internal */
  readonly beforeReplan?: () => Promise<void>;
  /** Deterministic fault injection for transaction tests. @internal */
  readonly transactionOptions?: WorkspaceTransactionOptions;
}

export interface SourceRefactorReport extends SourceRefactorPlan {
  readonly applied: true;
  readonly writtenPaths: readonly string[];
}

export class SourceRefactorPlanError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(`skillset: source refactor ${message}`, options);
    this.name = "SourceRefactorPlanError";
  }
}
