import { writeSync } from "node:fs";
import { constants } from "node:os";

import {
  createWorkspaceTransactionInterrupt,
  runWithWorkspaceTransactionInterrupt,
  WorkspaceTransactionInterruptedError,
} from "@skillset/core/internal/workspace-transaction-interrupt";

export async function withProcessSignalAbort<Result>(
  operation: (signal: AbortSignal) => Promise<Result>
): Promise<Result> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    return await operation(controller.signal);
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

/** Signals that stop a running workspace write; a watcher must end on each of them too. */
export const WORKSPACE_WRITE_SIGNALS: readonly NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Runs a command so a termination signal never cuts a workspace write in two.
 *
 * While a workspace write is running, the first signal only asks it to stop:
 * the write rolls itself back and the command then ends with that signal. A
 * write past its last step finishes instead, and the command ends with the
 * signal once it returns.
 * A terminal delivers Ctrl-C to the whole process group and the launcher
 * forwards it again, so the same signal can arrive twice; repeats during the
 * rollback are ignored. With no write running, the signal ends the process
 * at once, as it would without this wrapper, unless another listener (a
 * watcher or a test run) has taken responsibility for it.
 */
export async function withWorkspaceWriteSignals<Result>(
  operation: () => Promise<Result>
): Promise<Result> {
  const interrupt = createWorkspaceTransactionInterrupt();
  const handlers = new Map<NodeJS.Signals, () => void>();
  let received: NodeJS.Signals | undefined;
  const removeHandlers = (): void => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
    handlers.clear();
  };
  for (const signal of WORKSPACE_WRITE_SIGNALS) {
    const handler = (): void => {
      if (interrupt.activeCount > 0) {
        received ??= signal;
        interrupt.interrupt(signal);
        return;
      }
      if (received === undefined && process.listenerCount(signal) > 1) return;
      removeHandlers();
      process.kill(process.pid, signal);
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  let failed = false;
  try {
    return await runWithWorkspaceTransactionInterrupt(interrupt, operation);
  } catch (error) {
    failed = true;
    if (received !== undefined) {
      // The process ends with the signal below, before the usual error
      // reporting runs, so the outcome is written here and synchronously.
      writeSync(
        2,
        error instanceof WorkspaceTransactionInterruptedError
          ? `skillset: interrupted by ${received}; the unfinished write was rolled back and the workspace is unchanged\n`
          : `${error instanceof Error ? error.message : String(error)}\n`
      );
    }
    throw error;
  } finally {
    removeHandlers();
    if (received !== undefined) {
      if (!failed) {
        // The signal arrived after the write's last step. The write is whole
        // and stays; the command still ends the way the signal asked.
        writeSync(
          2,
          `skillset: interrupted by ${received}; the write had already finished and is kept\n`
        );
      }
      await endWithSignal(received);
    }
  }
}

async function endWithSignal(signal: NodeJS.Signals): Promise<never> {
  process.kill(process.pid, signal);
  // Delivery to the process itself is not always immediate, and another
  // listener may still hold the signal.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  process.exit(128 + (constants.signals[signal] ?? 1));
}
