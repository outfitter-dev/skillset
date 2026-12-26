import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Cooperative cancellation for workspace writes.
 *
 * A host (the CLI) creates one interrupt, runs a command inside
 * `runWithWorkspaceTransactionInterrupt`, and calls `interrupt()` from its
 * signal handler. The handler only sets a flag: a workspace write notices it
 * before its next step, stops, and restores what it had changed through its
 * ordinary rollback. The scope travels with the async call chain, so no
 * process-global state is shared between unrelated callers.
 */
export interface WorkspaceTransactionInterrupt {
  /** Workspace writes currently running under this interrupt. */
  readonly activeCount: number;
  /** The reason passed to the first `interrupt()` call, when there was one. */
  readonly reason: string | undefined;
  readonly signal: AbortSignal;
  /** Ask running workspace writes to stop. Later calls change nothing. */
  interrupt(reason: string): void;
}

/** Thrown inside a workspace write that was asked to stop. */
export class WorkspaceTransactionInterruptedError extends Error {
  public constructor(reason: string | undefined) {
    super(
      `skillset: workspace transaction interrupted${reason === undefined ? "" : ` by ${reason}`}`
    );
    this.name = "WorkspaceTransactionInterruptedError";
  }
}

const scopes = new AsyncLocalStorage<WorkspaceTransactionInterrupt>();
const activeCounts = new WeakMap<WorkspaceTransactionInterrupt, { count: number }>();

export function createWorkspaceTransactionInterrupt(): WorkspaceTransactionInterrupt {
  const controller = new AbortController();
  const active = { count: 0 };
  let reason: string | undefined;
  const interrupt: WorkspaceTransactionInterrupt = {
    get activeCount() {
      return active.count;
    },
    interrupt(nextReason) {
      if (controller.signal.aborted) return;
      reason = nextReason;
      controller.abort();
    },
    get reason() {
      return reason;
    },
    signal: controller.signal,
  };
  activeCounts.set(interrupt, active);
  return interrupt;
}

/** Runs `operation` so every workspace write inside it observes `interrupt`. */
export function runWithWorkspaceTransactionInterrupt<Result>(
  interrupt: WorkspaceTransactionInterrupt,
  operation: () => Promise<Result>
): Promise<Result> {
  return scopes.run(interrupt, operation);
}

/**
 * Runs `operation` to its end even when the surrounding interrupt has already
 * asked workspace writes to stop: undoing an earlier write must not itself be
 * cancelled. It still counts as active work, so a host does not end the
 * process part-way through it.
 */
export async function runUninterruptedWorkspaceWork<Result>(
  operation: () => Promise<Result>
): Promise<Result> {
  const scope = scopes.getStore();
  const active = scope === undefined ? undefined : activeCounts.get(scope);
  if (active === undefined) return operation();
  const shield = createWorkspaceTransactionInterrupt();
  active.count += 1;
  try {
    return await scopes.run(shield, operation);
  } finally {
    active.count -= 1;
  }
}

/**
 * Runs one workspace write as interruptible work. `check` throws once the
 * explicit signal or the surrounding interrupt asked the write to stop.
 *
 * @internal
 */
export async function trackInterruptibleWork<Result>(
  explicit: AbortSignal | undefined,
  operation: (check: () => void) => Promise<Result>
): Promise<Result> {
  const scope = scopes.getStore();
  const check = (): void => {
    if (scope?.signal.aborted === true) {
      throw new WorkspaceTransactionInterruptedError(scope.reason);
    }
    if (explicit?.aborted === true) {
      throw new WorkspaceTransactionInterruptedError(
        typeof explicit.reason === "string" ? explicit.reason : undefined
      );
    }
  };
  const active = scope === undefined ? undefined : activeCounts.get(scope);
  if (active !== undefined) active.count += 1;
  try {
    return await operation(check);
  } finally {
    if (active !== undefined) active.count -= 1;
  }
}
