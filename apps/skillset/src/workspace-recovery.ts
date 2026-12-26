import {
  inspectWorkspaceTransactions,
  recoverWorkspaceTransactions,
  WorkspaceTransactionBlockedError,
} from "@skillset/core/internal/workspace-transaction";
import {
  describeUnresolvedJournal,
  escapeTerminalText,
  isBlockingJournal,
} from "@skillset/core/internal/workspace-transaction-leftover";

import type { ChangeSubcommand } from "./change-workflow";
import type { CliRequest } from "./cli-request";

/** Entries listed per directory on commands that only report. */
const REPORTED_ENTRY_LIMIT = 10;
/** Flags with which the user has confirmed that the command may write. */
const WRITE_CONFIRMATIONS = new Set(["--fix", "--write", "--yes"]);
/** Subcommands that write as soon as they run, without a confirmation flag. */
const UNCONFIRMED_CHANGE_WRITES = new Set<ChangeSubcommand>(["add", "amend", "reason"]);
/** Commands whose output another program reads, or that never touch workspace files. */
const UNCHECKED_COMMANDS = new Set<CliRequest["command"]>(["eval", "hooks", "lookup", "test"]);

export interface InterruptedWriteSummary {
  /**
   * An unfinished write still holds workspace files: either the next
   * confirmed write rolls it back, or it has to be dealt with by hand first.
   */
  readonly pending: boolean;
}

/**
 * Looks for a workspace write that an earlier command never finished.
 *
 * A command that is going to write rolls it back before doing
 * anything else, so it plans from a whole workspace. When the leftover
 * cannot be rolled back automatically and still holds workspace files, the
 * confirmed command stops before it writes. Any other command changes
 * nothing and says what it found on stderr.
 */
export async function settleInterruptedWorkspaceWrites(
  route: CliRequest,
  rawArgs: readonly string[],
  stderr: Pick<NodeJS.WritableStream, "write"> = process.stderr
): Promise<InterruptedWriteSummary> {
  const rootPath = requestRootPath(route);
  if (rootPath === undefined || UNCHECKED_COMMANDS.has(route.command)) return { pending: false };
  const findings = await inspectWorkspaceTransactions(rootPath).catch(() => []);
  if (findings.length === 0) return { pending: false };
  if (writesWorkspace(route, rawArgs)) {
    const report = await recoverWorkspaceTransactions(rootPath);
    for (const journal of report.rolledBack) {
      stderr.write(
        `skillset: rolled back an interrupted skillset operation; the workspace is back in its earlier state (${journal})\n`
      );
    }
    const blocking = report.unresolved.filter(isBlockingJournal);
    if (blocking.length > 0) throw new WorkspaceTransactionBlockedError(blocking);
    for (const finding of report.unresolved) stderr.write(describeUnresolvedJournal(finding));
    return { pending: false };
  }
  let pending = false;
  for (const finding of findings) {
    if (finding.state === "active") {
      stderr.write(
        `skillset: another skillset operation is writing this workspace (process ${finding.owner?.pid ?? "unknown"}); what this command reads may change when it finishes\n`
      );
    } else if (finding.state === "interrupted") {
      pending = true;
      stderr.write(
        `skillset: an earlier skillset operation was interrupted and ${escapeTerminalText(finding.journal)} holds the files it had set aside\n${renderEntries(finding.entries)}  run a confirmed write, for example \`skillset build --yes\`, to roll it back\n`
      );
    } else if (finding.state !== "settled") {
      pending ||= isBlockingJournal(finding);
      stderr.write(describeUnresolvedJournal(finding, { entryLimit: REPORTED_ENTRY_LIMIT }));
    }
  }
  return { pending };
}

function writesWorkspace(route: CliRequest, rawArgs: readonly string[]): boolean {
  if (rawArgs.some((arg) => WRITE_CONFIRMATIONS.has(arg))) return true;
  if (route.command === "release") return route.request.releaseSubcommand === "amend";
  return (
    route.command === "change" &&
    route.request.changeSubcommand !== undefined &&
    UNCONFIRMED_CHANGE_WRITES.has(route.request.changeSubcommand)
  );
}

function renderEntries(entries: readonly string[]): string {
  if (entries.length === 0) return "  it holds no workspace files\n";
  const lines = entries.slice(0, REPORTED_ENTRY_LIMIT).map((entry) => `    ${escapeTerminalText(entry)}\n`).join("");
  const omitted = entries.length - Math.min(entries.length, REPORTED_ENTRY_LIMIT);
  return `  it holds:\n${lines}${omitted > 0 ? `    and ${omitted} more\n` : ""}`;
}

function requestRootPath(route: CliRequest): string | undefined {
  const request: unknown = route.request;
  return typeof request === "object" &&
    request !== null &&
    "rootPath" in request &&
    typeof request.rootPath === "string"
    ? request.rootPath
    : undefined;
}
