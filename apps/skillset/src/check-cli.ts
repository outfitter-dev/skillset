import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  createOperationalPathContext,
  isRepoOperationalCachePath,
  resolveOperationalPath,
  verifySkillsetResult,
} from "@skillset/core";
import { lintWorkspace } from "@skillset/core/internal/lint-operation";
import { loadLintPolicy } from "@skillset/core/internal/lint-policy-files";
import { lintedLocations, type LintChanges } from "@skillset/core/internal/lint-selection";
import { toLogicalDiagnosticPath } from "@skillset/core/internal/path";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type { BuildGraph, SkillsetOptions } from "@skillset/core/internal/types";
import { canRun, type ResolvedLintPolicy } from "@skillset/lint";
import type { LintReport, SkillsetCliDiagnostic } from "@skillset/schema";

import {
  ciSkillset,
  hasDrift,
  renderCiReportMarkdown,
  targetEditedOutputPaths,
} from "./ci";
import type { CiReport } from "./ci";
import { printReverseReport, renderReverseReportMarkdown, reverseCheck } from "./check-reverse";
import { serializeDiagnostics } from "./cli-diagnostics";
import { rememberKnownSkillsetWorkspace } from "./cli-known-workspaces";
import { runFiniteCommand } from "./cli-finite-command";
import { printCliJsonData } from "./cli-output";
import {
  printDiagnostics,
} from "./cli-renderers";
import { readBaselineAccess } from "./git-baseline-access";
import { readBaselinePolicy, readWorkingChanges } from "./git-changes";
import { lintDiagnostics, renderLintReport } from "./lint-presentation";

export interface CheckCommandRequest {
  readonly changeSince: string | undefined;
  readonly checkOnly: "lint" | "outputs" | undefined;
  readonly checkWrite: boolean;
  readonly ciFix: boolean;
  readonly ciMode: boolean;
  readonly ciReportPath: string | undefined;
  readonly jsonOutput: boolean;
  readonly options: SkillsetOptions;
  /** Trace edits in generated output to source without writing anything. */
  readonly reverse: boolean;
  readonly rootPath: string;
}

export async function runCheckCommand({
  changeSince,
  checkOnly,
  checkWrite,
  ciFix,
  ciMode,
  ciReportPath,
  jsonOutput,
  options,
  reverse,
  rootPath,
}: CheckCommandRequest): Promise<void> {
  if (checkOnly === "lint") {
    return runLintCheck({ jsonOutput, options, rootPath, since: changeSince });
  }
  if (checkOnly === "outputs") {
    const result = await verifySkillsetResult(rootPath, options);
    if (jsonOutput) {
      printCliJsonData(
        "check",
        { ...result.data, outputState: result.outputState },
        result.ok ? 0 : 1,
        "diagnostics",
        serializeDiagnostics(result.diagnostics)
      );
    } else {
      printDiagnostics(result.diagnostics);
      console.log(
        `skillset: checked ${result.data.checkedFiles} generated files`
      );
      if (!result.ok) {
        for (const failure of result.data.failures) {
          console.error(failure);
        }
        process.exitCode = 1;
      }
    }
    return;
  }
  if (reverse) {
    const report = await reverseCheck(rootPath, options);
    const commandRoot = rootPath === process.cwd() ? undefined : rootPath;
    if (ciReportPath !== undefined) {
      await writeReport(rootPath, ciReportPath, options, renderReverseReportMarkdown(report, commandRoot));
    }
    if (jsonOutput) printCliJsonData("check", report, report.ok ? 0 : 1);
    else printReverseReport(report, commandRoot);
    if (!report.ok) process.exitCode = 1;
    return;
  }
  const report = await ciSkillset(rootPath, {
    ...options,
    ci: ciMode,
    ...(checkWrite || ciFix ? { fix: true } : {}),
    ...(changeSince === undefined ? {} : { since: changeSince }),
  });
  if (ciReportPath !== undefined) {
    await writeReport(
      rootPath,
      ciReportPath,
      options,
      renderCiReportMarkdown(report, { sourcePatches: !ciFix })
    );
  }
  if (jsonOutput) {
    printCliJsonData(
      "check",
      report,
      report.ok ? 0 : 1,
      "diagnostics",
      ciReportDiagnostics(report)
    );
  } else {
    printCiReport(report);
  }
  if (!report.ok) {
    process.exitCode = 1;
  } else if (!ciMode && !jsonOutput) {
    await rememberKnownSkillsetWorkspace(rootPath, options);
  }
  return;
}

async function writeReport(
  rootPath: string,
  requestedPath: string,
  options: SkillsetOptions,
  content: string
): Promise<void> {
  const reportPath = await resolveCliReportPath(rootPath, requestedPath, options);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, content);
}

const LINT_EXIT_CODES: Readonly<Record<LintReport["status"], number>> = {
  blocked: 1,
  incomplete: 2,
  passed: 0,
};

async function readChanges(
  graph: BuildGraph,
  policy: ResolvedLintPolicy | undefined,
  since: string
): Promise<LintChanges> {
  const [paths, baseline, access] = await Promise.all([
    readWorkingChanges(graph.rootPath, since, lintedLocations(graph, policy)),
    readBaselinePolicy(graph.rootPath, since),
    // It renders the workspace as it was, so only a policy that asks for it pays for it.
    canRun(policy ?? [], "workspace/grant-widened") ? readBaselineAccess(graph, since) : undefined,
  ]);
  const shared = { ...(access === undefined ? {} : { access }), paths, since };
  if (baseline.state !== "observed") {
    // Without a baseline commit, the paths already say why.
    return { ...shared, ...(paths.state === "observed" ? { policy: baseline } : {}) };
  }
  if (baseline.value === undefined && policy === undefined) return shared;
  return { ...shared, policy: { state: "observed", value: baseline.value ?? [] } };
}

/** A workspace that cannot load fails as it does for `--only outputs`, before there is a report. */
function runLintCheck({ jsonOutput, options, rootPath, since }: {
  readonly jsonOutput: boolean;
  readonly options: SkillsetOptions;
  readonly rootPath: string;
  readonly since: string | undefined;
}): Promise<void> {
  return runFiniteCommand({
    execute: async () => {
      const graph = await loadBuildGraph(rootPath, options);
      const policy = await loadLintPolicy(graph.rootPath);
      return lintWorkspace(graph, {
        ...(since === undefined ? {} : { changes: await readChanges(graph, policy, since) }),
        ...(policy === undefined ? {} : { policy }),
      });
    },
    exitCode: ({ status }) => LINT_EXIT_CODES[status],
    json: (report) => ({
      command: "check",
      data: report,
      diagnostics: lintDiagnostics(report),
      kind: "diagnostics",
    }),
    jsonOutput,
    renderHuman: (report, writer) => {
      writer.stdout.write(`${renderLintReport(report)}\n`);
    },
  });
}

function ciReportDiagnostics(
  report: CiReport
): readonly SkillsetCliDiagnostic[] {
  const diagnostics: SkillsetCliDiagnostic[] = [
    ...serializeDiagnostics(report.outputDiagnostics),
    ...report.lintIssues.map((issue) => ({
      code: issue.code,
      message: issue.message,
      ...(issue.path === undefined ? {} : { path: issue.path }),
      severity:
        issue.severity === "warn" ? ("warning" as const) : ("error" as const),
    })),
    ...report.changeIssues.map((issue) => ({
      code: issue.code,
      message: issue.message,
      ...(issue.path === undefined ? {} : { path: issue.path }),
      severity: issue.severity,
    })),
    ...report.warnings.map((message) => ({
      code: "source-warning",
      message,
      severity: "warning" as const,
    })),
  ];
  for (const [code, message] of [
    ["check-build-error", report.buildError],
    ["check-change-error", report.changeError],
    ["check-changeset-error", report.changesetError],
    ["check-provider-analysis-error", report.providerAnalysisError],
  ] as const) {
    if (message !== undefined) {
      diagnostics.push({ code, message, severity: "error" });
    }
  }
  for (const message of report.changesetIssues ?? []) {
    diagnostics.push({ code: "check-changeset", message, severity: "error" });
  }
  for (const [state, paths] of Object.entries(report.drift)) {
    for (const path of paths) {
      diagnostics.push({
        code: "check-generated-drift",
        message: `generated output is ${state}`,
        path: toLogicalDiagnosticPath(path),
        severity: "error",
      });
    }
  }
  return diagnostics;
}

function printCiReport(report: CiReport): void {
  const noOutputBaseline = report.outputState.state === "no-output-baseline";
  printDiagnostics(report.outputDiagnostics);
  for (const warning of report.warnings) {
    console.log(`  warning: ${warning}`);
  }
  for (const issue of report.lintIssues) {
    console.log(
      `  lint ${issue.severity}: ${issue.path}: ${issue.code}: ${issue.message}`
    );
  }
  if (report.changeError !== undefined) {
    console.log(`  change check error: ${report.changeError}`);
  }
  for (const issue of report.changeIssues) {
    const path = issue.path === undefined ? "" : `${issue.path}: `;
    console.log(
      `  change ${issue.severity}: ${path}${issue.code}: ${issue.message}`
    );
  }
  if (report.changesetError !== undefined) {
    console.log(`  changeset error: ${report.changesetError}`);
  }
  for (const issue of report.changesetIssues ?? []) {
    console.log(`  changeset error: ${issue}`);
  }
  if (!report.wroteOutputBaseline) {
    for (const path of report.fixedPaths) {
      console.log(`  fixed ${path}`);
    }
  }
  for (const path of report.layoutOnlyDriftPaths ?? []) {
    console.log(`  generated layout difference ${path}`);
  }
  for (const path of targetEditedOutputPaths(report)) {
    console.log(`  target-side generated edit ${path}`);
  }
  for (const path of report.repairableManagedLockPaths) {
    console.log(`  repairable managed lock ${path}`);
  }
  for (const path of report.providerUpdatePaths) {
    console.log(`  provider-format update ${path}`);
  }
  const { drift } = report;
  if (!noOutputBaseline) {
    for (const path of drift.added) {
      console.log(`  generated + ${path}`);
    }
    for (const path of drift.changed) {
      console.log(`  generated ~ ${path}`);
    }
    for (const path of drift.missing) {
      console.log(`  generated ! ${path}`);
    }
    for (const path of drift.removed) {
      console.log(`  generated - ${path}`);
    }
  }
  for (const suggestion of report.sourceSuggestions ?? []) {
    console.log(
      `  reconcile output ${suggestion.status}: ${suggestion.generatedPath}`
    );
    if (suggestion.sourcePath !== undefined) {
      console.log(`    source: ${suggestion.sourcePath}`);
    }
    console.log(`    ${suggestion.message}`);
  }
  if (report.buildError !== undefined) {
    console.log(`  build error: ${report.buildError}`);
  }
  if (report.providerAnalysisError !== undefined) {
    console.log(`  provider-format analysis error: ${report.providerAnalysisError}`);
  }
  for (const recovery of noOutputBaseline ? [] : (report.recovery ?? [])) {
    const location = recovery.path === undefined ? "" : ` ${recovery.path}`;
    const ref = recovery.ref === undefined ? "" : ` ${recovery.ref}`;
    const scope = recovery.scope === undefined ? "" : ` (${recovery.scope})`;
    console.log(
      `  recovery ${recovery.blocked === true ? "blocked " : ""}${recovery.action}${location}${ref}${scope}: ${recovery.reason}`
    );
    for (const command of recovery.commands) {
      console.log(`    next: ${command}`);
    }
  }

  if (report.ok) {
    if (report.wroteOutputBaseline) {
      console.log("skillset: check wrote the output baseline");
      return;
    }
    console.log(
      report.fixedPaths.length === 0
        ? "skillset: check passed"
        : `skillset: check passed after rebuilding ${report.fixedPaths.length} generated file${report.fixedPaths.length === 1 ? "" : "s"}`
    );
    return;
  }
  if (noOutputBaseline) {
    console.log("skillset: no output baseline — run skillset build --yes");
    return;
  }
  const changeErrors = report.changeIssues.filter(
    (issue) => issue.severity === "error"
  ).length;
  const lintErrors = report.lintIssues.filter(
    (issue) => issue.severity === "error"
  ).length;
  const problems: string[] = [];
  if (lintErrors > 0) {
    problems.push(`${lintErrors} lint issue(s)`);
  }
  if (report.changeError !== undefined) {
    problems.push("a change check error");
  }
  if (changeErrors > 0) {
    problems.push(`${changeErrors} change entry error(s)`);
  }
  if (report.changesetError !== undefined) {
    problems.push("a Changesets check error");
  }
  if ((report.changesetIssues ?? []).length > 0) {
    problems.push(`${report.changesetIssues?.length} Changesets issue(s)`);
  }
  const layoutOnlyCount = report.layoutOnlyDriftPaths?.length ?? 0;
  if (layoutOnlyCount > 0) {
    problems.push(`${layoutOnlyCount} generated file(s) differ only in layout`);
  }
  const targetEditedPaths = targetEditedOutputPaths(report);
  if (targetEditedPaths.length > 0) {
    problems.push(
      `${targetEditedPaths.length} target-side generated edit(s)`
    );
  }
  if (report.repairableManagedLockPaths.length > 0) {
    problems.push(
      `${report.repairableManagedLockPaths.length} repairable managed lock(s)`
    );
  }
  if (report.providerUpdatePaths.length > 0) {
    problems.push(
      `${report.providerUpdatePaths.length} provider-format update(s)`
    );
  }
  const outputErrors = report.outputDiagnostics.filter(
    (diagnostic) => diagnostic.severity === "error"
  ).length;
  if (outputErrors > 0) {
    problems.push(`${outputErrors} generated-output diagnostic(s)`);
  }
  if (hasDrift(report.drift)) {
    problems.push("generated-output drift");
  }
  if (report.buildError !== undefined) {
    problems.push("a build error");
  }
  if (report.providerAnalysisError !== undefined) {
    problems.push("a provider-format analysis error");
  }
  console.log(`skillset: check found ${problems.join(" and ")}`);
}

async function resolveCliReportPath(
  rootPath: string,
  reportPath: string,
  options: SkillsetOptions
): Promise<string> {
  if (!isRepoOperationalCachePath(reportPath)) {
    return resolve(reportPath);
  }
  const graph = await loadBuildGraph(rootPath, options);
  return resolveOperationalPath(
    createOperationalPathContext(
      rootPath,
      graph.root.workspace.cacheKey === undefined
        ? {}
        : { workspaceCacheKey: graph.root.workspace.cacheKey }
    ),
    reportPath
  );
}
