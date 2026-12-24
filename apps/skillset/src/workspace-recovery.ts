import {
  inspectWorkspaceTransactions,
  recoverWorkspaceTransactions,
} from "@skillset/core/internal/workspace-transaction";
import type { WorkspaceTransactionJournalFinding } from "@skillset/core/internal/workspace-transaction-journal";

import type { CliRequest } from "./cli-request";

/** Flags with which the user has confirmed that the command may write. */
const WRITE_CONFIRMATIONS = new Set(["--fix", "--write", "--yes"]);
/** Commands whose output another program reads, or that never touch workspace files. */
const UNCHECKED_COMMANDS = new Set<CliRequest["command"]>(["eval", "hooks", "lookup", "test"]);

export interface InterruptedWriteSummary {
  /** An interrupted write is still waiting to be rolled back. */
  readonly pending: boolean;
}

/**
 * Looks for a workspace write that an earlier command never finished.
 *
 * A command the user confirmed for writing rolls it back before doing
 * anything else, so it plans from a whole workspace. Any other command
 * changes nothing and says what it found on stderr.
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
  if (rawArgs.some((arg) => WRITE_CONFIRMATIONS.has(arg))) {
    const report = await recoverWorkspaceTransactions(rootPath);
    for (const journal of report.rolledBack) {
      stderr.write(
        `skillset: rolled back an interrupted skillset operation; the workspace is back in its earlier state (${journal})\n`
      );
    }
    for (const finding of report.unresolved) stderr.write(renderUnresolved(finding));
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
        `skillset: an earlier skillset operation was interrupted and ${finding.journal} holds the files it had set aside\n${renderEntries(finding)}  run a confirmed write, for example \`skillset build --yes\`, to roll it back\n`
      );
    } else if (finding.state !== "settled") {
      stderr.write(renderUnresolved(finding));
    }
  }
  return { pending };
}

function renderUnresolved(finding: WorkspaceTransactionJournalFinding): string {
  const mapped = finding.manifest !== undefined;
  return (
    `skillset: ${finding.journal} was left by an unfinished skillset operation and is not rolled back automatically because ${finding.reason ?? "it cannot be verified"}\n` +
    renderEntries(finding) +
    (mapped
      ? "  move each entry back to the path shown if it is missing there, then delete the directory\n"
      : "  it does not record where its entries came from; compare with `git status`, move back what is missing, then delete the directory\n")
  );
}

function renderEntries(finding: WorkspaceTransactionJournalFinding): string {
  if (finding.entries.length === 0) return "  it holds no workspace files\n";
  const lines = finding.entries.map((entry) => `    ${entry}\n`).join("");
  const omitted = finding.entriesOmitted > 0 ? `    and ${finding.entriesOmitted} more\n` : "";
  return `  it holds:\n${lines}${omitted}`;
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
