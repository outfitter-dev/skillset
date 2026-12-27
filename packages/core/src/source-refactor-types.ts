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
    | "evaluations"
    | "explicit-only"
    | "generated-output"
    | "hooks"
    | "isolated-compile"
    | "live-reference"
    | "pending-change"
    | "resources";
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
  /** Text a reader loads to reach the moved content: the entry body, and the playbook when there is one. */
  readonly routeCharacters: { readonly after: number; readonly before: number };
  readonly target: TargetName;
}

export interface SourceRefactorPermission {
  /** Whether only a person can invoke the skill the content lives in, before and after. */
  readonly explicitOnly: { readonly after: boolean; readonly before: boolean };
  /** Tool grants the content had that its new home lacks. The plan never adds them. */
  readonly missingGrants: readonly string[];
  readonly target: TargetName;
}

/** Another place the content could live, with what it would cost. Only `selected` is planned. */
export interface SourceRefactorAlternative {
  readonly costs: readonly string[];
  readonly placement: string;
  readonly selected: boolean;
}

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
  readonly isolation?: SourceRefactorIsolation;
  readonly mapping: readonly SourceRefactorMapping[];
  readonly operation: SourceRefactorKind;
  readonly operations: readonly SourceMutationOperation[];
  readonly permissions: readonly SourceRefactorPermission[];
  readonly planHash: string;
  readonly rationale: readonly string[];
  readonly refusals: readonly SourceRefactorRefusal[];
  readonly removeEmptyParents: true;
  readonly replay: SourceRefactorReplay;
  /**
   * `applied` means the source is absent and the destination exists, so there
   * is nothing to do. It does not say which command wrote the destination.
   */
  readonly state: "applied" | "ready" | "refused";
  /** Work the plan leaves to a person. None of it is written. */
  readonly tasks: readonly string[];
  readonly to: string;
}

export interface SourceRefactorApplyRequest extends SourceRefactorRequest {
  /** The digest of the plan the person reviewed. */
  readonly reviewed: string;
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
