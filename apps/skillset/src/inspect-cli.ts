import type {
  FeatureCapability,
  LookupSubject,
  LookupView,
} from "@skillset/core";
import { targetNames } from "@skillset/core";
import {
  explainPath,
  listFeatureCapabilities,
  listGeneratedEntries,
  listSourceSkills,
} from "@skillset/core/internal/authoring";
import { diffSkillsetResult } from "@skillset/core/internal/build";
import { explainLint } from "@skillset/core/internal/lint-explain";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type {
  SkillsetOptions,
  SourceOrigin,
  TargetName,
} from "@skillset/core/internal/types";
import type {
  LintExplanation,
  LintObservation,
  SkillsetCliDiagnostic,
} from "@skillset/schema";

import type { ActivationProviderCommandRunner } from "./activation-inspection";
import { printActivationInspection } from "./activation-presentation";
import { inspectWorkspaceActivation } from "./activation-workflow";
import {
  runFiniteCommand,
  type FiniteCommandWriter,
} from "./cli-finite-command";
import { renderGeneratedEntryList } from "./cli-list-renderer";
import {
  createInteractiveSession,
  type InteractiveSession,
} from "./interactive-session";
import { renderLintExplanation } from "./lint-presentation";
import { runLookupCommand } from "./lookup-cli";
import { inspectWorkspaceStatus, type WorkspaceStatusReport } from "./status-report";
import {
  lookupRequestNeedsPrompts,
  resolveInteractiveLookup,
} from "./lookup-interactive";
import { withProcessSignalAbort } from "./process-signals";
import {
  formatGeneratedEntryIdentity,
  formatGeneratedEntryOwner,
  formatRenderResultIdentity,
  formatStandardProfileSummary,
} from "./projection-identity";

export interface ListCommandRequest {
  readonly details: boolean;
  readonly jsonOutput: boolean;
  readonly options: SkillsetOptions;
  readonly rootPath: string;
}

export async function runListCommand({
  details,
  jsonOutput,
  options,
  rootPath,
}: ListCommandRequest): Promise<void> {
  return runFiniteCommand({
    execute: async () => {
      const [entries, sourceSkills] = await Promise.all([
        listGeneratedEntries(rootPath, options),
        listSourceSkills(rootPath, options),
      ]);
      return { entries, sourceSkills };
    },
    exitCode: () => 0,
    json: ({ entries, sourceSkills }) => ({
      command: "list",
      data: { entries, sourceSkills },
    }),
    jsonOutput,
    renderHuman: ({ entries, sourceSkills }, writer) => {
      writeLine(
        writer,
        renderGeneratedEntryList(entries, details, {}, sourceSkills)
      );
    },
  });
}

export interface LookupFeaturesCommandRequest {
  readonly featureId: string | undefined;
  readonly jsonOutput: boolean;
}

export function runLookupFeaturesCommand({
  featureId,
  jsonOutput,
}: LookupFeaturesCommandRequest): Promise<void> {
  return runFiniteCommand({
    execute: () => listFeatureCapabilities(featureId),
    exitCode: (features) =>
      featureId !== undefined && features.length === 0 ? 1 : 0,
    json: (features) => ({
      command: "lookup features",
      data: { features },
    }),
    jsonOutput,
    renderHuman: (features, writer) =>
      printFeatureCapabilities(features, featureId, writer),
  });
}

function printFeatureCapabilities(
  features: readonly FeatureCapability[],
  featureId: string | undefined,
  writer: FiniteCommandWriter
): void {
  if (features.length === 0) {
    writeLine(writer, `skillset: feature ${featureId ?? ""} not found`);
    return;
  }
  for (const feature of features) {
    printFeatureCapability(feature, writer);
  }
  writeLine(
    writer,
    `skillset: listed ${features.length} feature${features.length === 1 ? "" : "s"}`
  );
}

export interface LookupRouteRequest {
  readonly lookupAspects: readonly string[];
  readonly lookupField: string | undefined;
  readonly lookupSubject: LookupSubject | undefined;
  readonly lookupTargets: readonly TargetName[];
  readonly lookupViews: readonly LookupView[];
  readonly jsonOutput: boolean;
}

export interface LookupRouteContext {
  readonly interactiveSession?: InteractiveSession;
}

export async function runLookupRoute(
  request: LookupRouteRequest,
  context: LookupRouteContext = {}
): Promise<void> {
  const interactiveSession =
    context.interactiveSession ??
    createInteractiveSession({ machineMode: request.jsonOutput });
  const resolved =
    interactiveSession !== undefined && lookupRequestNeedsPrompts(request)
      ? await resolveWithPrompts(request, interactiveSession)
      : request;
  return runLookupCommand({
    aspects: resolved.lookupAspects,
    ...(resolved.lookupField === undefined
      ? {}
      : { field: resolved.lookupField }),
    json: resolved.jsonOutput,
    ...(resolved.lookupSubject === undefined
      ? {}
      : { subject: resolved.lookupSubject }),
    targets: resolved.lookupTargets,
    views: resolved.lookupViews,
  });
}

async function resolveWithPrompts(
  request: LookupRouteRequest,
  session: InteractiveSession
): Promise<LookupRouteRequest> {
  session.banner();
  return resolveInteractiveLookup(request, session);
}

export interface ExplainCommandRequest {
  readonly activation: boolean;
  readonly jsonOutput: boolean;
  readonly options: SkillsetOptions;
  readonly path: string | undefined;
  readonly rootPath: string;
}

export async function runExplainCommand(
  { activation, jsonOutput, options, path, rootPath }: ExplainCommandRequest,
  context: ActivationCommandContext = {}
): Promise<void> {
  if (path === undefined) {
    throw new Error("skillset: expected a path to explain");
  }
  return runFiniteCommand({
    execute: async () => {
      const result = await explainWithLint(rootPath, path, options);
      if (!activation || result.kind === "unknown") return result;
      const drift = await diffSkillsetResult(rootPath, options, {
        enforceRenderPolicy: false,
      });
      const activationReport = await withActivationSignal(context, (signal) =>
        inspectWorkspaceActivation({
          options,
          proofRenderResults: drift.renderResults,
          renderResults: result.renderResults,
          rootPath,
          signal,
          sourcePaths: [
            result.path,
            ...result.entries.map((entry) => entry.sourcePath),
          ],
          untrustedOutputPaths: outputDriftPaths(drift.data),
          ...(context.runCommand === undefined
            ? {}
            : { runCommand: context.runCommand }),
        })
      );
      return {
        ...result,
        activation: activationReport,
      };
    },
    exitCode: (result) => (result.kind === "unknown" ? 1 : 0),
    json: (result) => ({
      command: "explain",
      data: result,
      diagnostics: explainDiagnostics(result),
      kind: result.kind === "unknown" ? "diagnostics" : "data",
    }),
    jsonOutput,
    renderHuman: printExplainResult,
  });
}

type ExplainedPath = Awaited<ReturnType<typeof explainPath>> & {
  readonly lint: LintObservation<LintExplanation>;
};

/** Lint adds to the explanation and never replaces it, so its failure is only recorded. */
async function explainWithLint(
  rootPath: string,
  path: string,
  options: SkillsetOptions
): Promise<ExplainedPath> {
  const result = await explainPath(rootPath, path, options);
  let lint: ExplainedPath["lint"];
  try {
    const value = await explainLint(
      await loadBuildGraph(rootPath, options),
      result.path,
      result.entries.map(({ sourcePath }) => sourcePath)
    );
    const isKnown = value.readers.state === "observed" ||
      (value.units.length > 0 && result.kind !== "unknown");
    lint = isKnown
      ? { state: "observed", value }
      : { reason: "lint does not measure this path", state: "absent" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    lint = { reason: message.replace(/^skillset: /, ""), state: "unavailable" };
  }
  // A shared file renders only inside its readers, so no lock entry names it.
  if (result.kind === "unknown" && lint.state === "observed" && lint.value.readers.state === "observed") {
    return {
      ...result,
      kind: "source-shared",
      lint,
      notes: ["Shared source; it renders inside the units that read it."],
    };
  }
  return { ...result, lint };
}

function explainDiagnostics(
  result: Awaited<ReturnType<typeof explainPath>>
): readonly SkillsetCliDiagnostic[] {
  return result.kind === "unknown"
    ? result.notes.map(
        (message): SkillsetCliDiagnostic => ({
          code: "explain.path-unknown",
          message,
          path: result.path,
          severity: "error",
        })
      )
    : [];
}

function printExplainResult(
  result: ExplainedPath & {
    readonly activation?: Awaited<
      ReturnType<typeof inspectWorkspaceActivation>
    >;
  },
  writer: FiniteCommandWriter
): void {
  writeLine(writer, `skillset: ${result.path} (${result.kind})`);
  writeLine(
    writer,
    `  standards: ${formatStandardProfileSummary(result.standardProfiles)}`
  );
  if (result.sourceSkill !== undefined) {
    writeLine(writer, `  source skill: ${result.sourceSkill.id}`);
    writeLine(
      writer,
      `    status: ${result.sourceSkill.status}${result.sourceSkill.draftOrigin === undefined ? "" : ` (${result.sourceSkill.draftOrigin})`}`
    );
    if (result.sourceSkill.groupPath.length > 0) {
      writeLine(
        writer,
        `    group: ${result.sourceSkill.groupPath.join("/")}`
      );
    }
    if (result.sourceSkill.internalUse !== undefined) {
      writeLine(
        writer,
        `    internal use: ${result.sourceSkill.internalUse.selected ? "selected" : "excluded"} (${result.sourceSkill.internalUse.rule})`
      );
    }
  }
  for (const entry of result.entries) {
    writeLine(
      writer,
      `  [${formatGeneratedEntryIdentity(entry)}] ${entry.sourcePath} -> ${entry.outputPath}`
    );
    const owner = formatGeneratedEntryOwner(entry.owner, entry.consumers);
    if (owner !== undefined) {
      writeLine(writer, `    owner: ${owner}`);
    }
    if (entry.role !== undefined) {
      writeLine(writer, `    role: ${entry.role}`);
    }
    if (entry.effectiveName !== undefined) {
      writeLine(writer, `    effective name: ${entry.effectiveName}`);
    }
    if (entry.draftOrigin !== undefined) {
      writeLine(writer, `    draft origin: ${entry.draftOrigin}`);
    }
    if (entry.draftPolicy !== undefined) {
      writeLine(writer, `    draft policy: ${entry.draftPolicy}`);
    }
    if (entry.shippedSibling !== undefined) {
      writeLine(writer, `    shipped sibling: ${entry.shippedSibling}`);
    }
    if (entry.selectionRule !== undefined) {
      writeLine(writer, `    selection rule: ${entry.selectionRule}`);
    }
    if (entry.sourceUnit !== undefined) {
      writeLine(writer, `    source unit: ${entry.sourceUnit}`);
    }
    if (entry.version !== undefined) {
      writeLine(writer, `    version: ${entry.version}`);
    }
    // A bundle query is about the member file, not the entry's manifest.
    const shownPath =
      result.kind === "generated" ? result.path : entry.outputPath;
    if (shownPath !== entry.outputPath) {
      writeLine(writer, `    bundle file: ${shownPath}`);
    }
    if (result.unwrittenOutputs.includes(shownPath)) {
      writeLine(writer, "    target state: planned (not written)");
    } else if (entry.targetState !== undefined) {
      writeLine(writer, `    target state: ${entry.targetState}`);
    }
    if (entry.validation !== undefined) {
      writeLine(writer, `    validation: ${entry.validation}`);
    }
    if (entry.feature !== undefined) {
      writeLine(writer, `    feature: ${entry.feature}`);
    }
    if (entry.origin !== undefined) {
      writeLine(writer, `    origin: ${entry.origin}`);
    }
    if (entry.sourceOrigin !== undefined) {
      writeLine(
        writer,
        `    source origin: ${formatSourceOrigin(entry.sourceOrigin)}`
      );
    }
    if (entry.sourcePointer !== undefined) {
      writeLine(writer, `    source pointer: ${entry.sourcePointer}`);
    }
    if (entry.dependencies !== undefined && entry.dependencies.length > 0) {
      writeLine(writer, `    dependencies: ${entry.dependencies.join(", ")}`);
    }
    if (
      entry.skillReferences !== undefined &&
      entry.skillReferences.length > 0
    ) {
      writeLine(
        writer,
        `    skill references: ${entry.skillReferences.map((reference) => `${reference.ownership}:${reference.authored}->${reference.rendered}`).join(", ")}`
      );
    }
    if (
      entry.preprocessDependencies !== undefined &&
      entry.preprocessDependencies.length > 0
    ) {
      writeLine(
        writer,
        `    preprocess dependencies: ${entry.preprocessDependencies.join(", ")}`
      );
    }
    if (entry.transforms !== undefined && entry.transforms.length > 0) {
      writeLine(
        writer,
        `    transforms: ${entry.transforms.map((transform) => `${transform.intent} x${transform.count}`).join(", ")}`
      );
    }
    if (entry.sourceHash !== undefined) {
      writeLine(writer, `    source hash: ${entry.sourceHash}`);
    }
    if (entry.outputHash !== undefined) {
      writeLine(writer, `    output hash: ${entry.outputHash}`);
    }
  }
  for (const feature of result.features) {
    writeLine(writer, `  feature ${feature.id}: ${feature.title}`);
    for (const target of result.targets) {
      writeLine(
        writer,
        `    ${target}: ${feature.targetSupport[target].status}`
      );
    }
  }
  for (const outcome of result.renderResults) {
    printRenderResult(outcome, writer);
  }
  if (result.blockingRenderResults.length > 0) {
    writeLine(writer, "  blocked by:");
    for (const outcome of result.blockingRenderResults) {
      printRenderResult(outcome, writer);
    }
  }
  for (const realization of result.toolsRealization) {
    if (realization.entries.length === 0) {
      continue;
    }
    const macro =
      realization.macro === undefined ? "" : ` (macro: ${realization.macro})`;
    writeLine(writer, `  tools realization [${realization.target}]${macro}:`);
    for (const entry of realization.entries) {
      const name =
        entry.kind === "native-overlay"
          ? `native ${entry.ruleDirection ?? ""} ${entry.rule ?? ""}`.trim()
          : (entry.aspect ?? "unknown");
      const classified = entry.unclassified === true ? " (unclassified)" : "";
      const emits =
        entry.emits.length === 0 ? "" : ` -> ${entry.emits.join(", ")}`;
      writeLine(
        writer,
        `    ${name}${classified}: ${entry.decidingLayer} -> ${entry.tier} via ${entry.surface}${emits}`
      );
      for (const diagnostic of entry.diagnostics) {
        writeLine(writer, `      risk: ${diagnostic}`);
      }
    }
  }
  if (result.lint.state === "observed") {
    writeLine(writer, renderLintExplanation(result.lint.value));
  } else if (result.lint.state === "unavailable") {
    writeLine(writer, `  lint: unavailable; ${result.lint.reason}`);
  }
  for (const note of result.notes) {
    writeLine(writer, `  note: ${note}`);
  }
  if (result.activation !== undefined) {
    printActivationInspection(result.activation, writer);
  }
}

export interface StatusCommandRequest {
  readonly activation: boolean;
  readonly jsonOutput: boolean;
  readonly options: SkillsetOptions;
  readonly rootPath: string;
}

export async function runStatusCommand(
  { activation, jsonOutput, options, rootPath }: StatusCommandRequest,
  context: ActivationCommandContext = {}
): Promise<void> {
  return runFiniteCommand({
    execute: async () => {
      const observation = await inspectWorkspaceStatus(rootPath, options);
      const { report } = observation;
      if (!activation) return observation;
      if (report.buildError !== undefined) {
        // Activation needs a completed render; say it was skipped rather than
        // silently omitting the requested evidence.
        return {
          ...observation,
          report: {
            ...report,
            activationSkipped: {
              reason: "Activation inspection needs a completed render; resolve the build error first.",
            },
          },
        };
      }
      const activationResult = await withActivationSignal(context, async (signal) => {
        try {
          return {
            activation: await inspectWorkspaceActivation({
              options,
              renderResults: report.renderResults,
              rootPath,
              signal,
              untrustedOutputPaths: outputDriftPaths(report.drift),
              ...(context.runCommand === undefined
                ? {}
                : { runCommand: context.runCommand }),
            }),
          };
        } catch (error) {
          // The status observation already completed; activation evidence
          // that cannot be gathered (a render conflict or a provider
          // inspection error) is reported as skipped evidence, not as a
          // failed status command. Cancellation still ends the command.
          if (signal.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          return {
            activationSkipped: {
              reason: `Activation inspection could not complete: ${message.replace(/^skillset: /, "")}`,
            },
          };
        }
      });
      return {
        ...observation,
        report: { ...report, ...activationResult },
      };
    },
    exitCode: ({ completed }) => (completed ? 0 : 1),
    json: ({ report }) => ({
      command: "status",
      data: report,
      kind: "diagnostics",
    }),
    jsonOutput,
    renderHuman: ({ report }, writer) => printStatusReport(report, writer),
  });
}

function outputDriftPaths(drift: {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly missing: readonly string[];
  readonly removed: readonly string[];
}): readonly string[] {
  return [
    ...new Set([
      ...drift.added,
      ...drift.changed,
      ...drift.missing,
      ...drift.removed,
    ]),
  ];
}

function printStatusReport(
  report: WorkspaceStatusReport & {
    readonly activation?: Awaited<
      ReturnType<typeof inspectWorkspaceActivation>
    >;
    readonly activationSkipped?: { readonly reason: string };
  },
  writer: FiniteCommandWriter
): void {
  writeLine(writer, `skillset: ${report.conclusion.summary}`);
  writeLine(writer, `  source: ${report.source.state}${report.source.state === "observed" ? `; ${report.lintIssues.length} lint finding(s)` : ""}`);
  writeLine(writer, `  output: ${report.outputState.state.replaceAll("-", " ")}; baseline ${report.outputState.hasBaseline ? "observed" : "not observed"}`);
  writeLine(writer, `  release: ${report.release.pendingEntries} pending change entry/entries; ${report.release.ignoredEntries} ignored; release readiness not assessed`);
  const action = report.conclusion.nextAction;
  writeLine(writer, `  next: ${action.message}${action.command === undefined ? "" : ` (${action.command})`}`);
  for (const blocker of report.outputBlockers) {
    writeLine(writer, `  output diagnostic: ${blocker}`);
  }
  for (const diagnostic of report.release.diagnostics) {
    writeLine(writer, `  release diagnostic: ${diagnostic.path}: ${diagnostic.message}`);
  }
  writeLine(
    writer,
    `  standards: ${formatStandardProfileSummary(report.standardProfiles)}`
  );
  if (report.pluginPlan !== undefined) {
    const selected = [
      ...report.pluginPlan.internalUse.pluginIds.map((pluginId) =>
        `${pluginId} (plugin)`
      ),
      ...report.pluginPlan.internalUse.skills.map((skill) =>
        `${skill.pluginId}/${skill.skillId}`
      ),
      ...report.pluginPlan.internalUse.drafts.map((skill) =>
        `${skill.pluginId}/${skill.skillId} (draft)`
      ),
    ].join(", ");
    writeLine(
      writer,
      `  plugin internal use: ${selected.length === 0 ? "none" : selected}`
    );
    for (const target of targetNames()) {
      const paths = Object.entries(report.pluginPlan.packagePaths[target])
        .map(([pluginId, path]) => `${pluginId}=${path}`)
        .join(", ");
      writeLine(
        writer,
        `  plugin packages [${target}]: ${paths.length === 0 ? "none" : paths}`
      );
    }
  }
  for (const entry of report.projectUse) {
    const draftDetails = entry.draftOrigin === undefined
      ? ""
      : `; draftOrigin=${entry.draftOrigin}${entry.draftPolicy === undefined ? "" : `; draftPolicy=${entry.draftPolicy}`}${entry.shippedSibling === undefined ? "" : `; shippedSibling=${entry.shippedSibling}`}`;
    writeLine(
      writer,
      `  ${entry.draftOrigin === undefined ? "project use" : "project draft"} [${entry.target}]: source=${entry.sourceUnit} (${entry.sourcePath}); selection=${entry.selectionRule}; effectiveName=${entry.effectiveName}; role=${entry.role}; owner=${entry.owner.target}${draftDetails}`
    );
  }
  for (const issue of report.lintIssues) {
    writeLine(
      writer,
      `  lint ${issue.severity}: ${issue.path}: ${issue.code}: ${issue.message}`
    );
  }
  if (report.buildError !== undefined) {
    writeLine(writer, `  build error: ${report.buildError}`);
  }
  if (report.activationSkipped !== undefined) {
    writeLine(writer, `  activation: skipped; ${report.activationSkipped.reason}`);
  }
  const { added, changed, removed } = report.drift;
  const { missing } = report.drift;
  const driftCount =
    added.length + changed.length + missing.length + removed.length;
  if (driftCount > 0) {
    writeLine(
      writer,
      `  drift: ${added.length} added, ${changed.length} changed, ${missing.length} missing, ${removed.length} removed`
    );
  }
  for (const outcome of report.notableRenderResults) {
    printRenderResult(outcome, writer);
  }
  if (report.activation !== undefined) {
    printActivationInspection(report.activation, writer);
  }
}

export interface ActivationCommandContext {
  readonly runCommand?: ActivationProviderCommandRunner;
  readonly signal?: AbortSignal;
}

function withActivationSignal<Result>(
  context: ActivationCommandContext,
  operation: (signal: AbortSignal) => Promise<Result>
): Promise<Result> {
  return context.signal === undefined
    ? withProcessSignalAbort(operation)
    : operation(context.signal);
}

function formatSourceOrigin(origin: SourceOrigin): string {
  const remote =
    origin.repo === undefined || origin.ref === undefined
      ? ""
      : `${origin.repo} @ ${origin.ref} `;
  return `${remote}path ${origin.path}`;
}

function printFeatureCapability(
  feature: FeatureCapability,
  writer: FiniteCommandWriter
): void {
  writeLine(writer, `feature ${feature.id}: ${feature.title}`);
  writeLine(writer, `  status: ${feature.status}`);
  for (const target of targetNames()) {
    writeLine(
      writer,
      `  ${target}: ${formatFeatureSupport(feature.targetSupport[target])}`
    );
  }
  if (feature.docs.length > 0) {
    writeLine(writer, `  docs: ${feature.docs.join(", ")}`);
  }
}

function formatFeatureSupport(
  support: FeatureCapability["targetSupport"][TargetName]
): string {
  const reason = support.reason === undefined ? "" : ` (${support.reason})`;
  const note = support.note === undefined ? "" : ` note: ${support.note}`;
  return `${support.status}${reason}${note}`;
}


function printRenderResult(
  outcome: {
    readonly destination?: string;
    readonly diagnostics?: readonly {
      readonly code: string;
      readonly path?: string;
    }[];
    readonly featureId: string;
    readonly outputs?: readonly { readonly path: string }[];
    readonly policy?: string;
    readonly reason?: string;
    readonly sourceUnit: string;
    readonly standardProfile?: string;
    readonly status: string;
    readonly target?: string;
  },
  writer: FiniteCommandWriter
): void {
  const target = formatRenderResultIdentity(outcome);
  const destination =
    outcome.destination === undefined ? "" : ` -> ${outcome.destination}`;
  const policy =
    outcome.policy === undefined ? "" : ` policy: ${outcome.policy}`;
  const reason =
    outcome.reason === undefined ? "" : ` reason: ${outcome.reason}`;
  writeLine(
    writer,
    `  render [${target}] ${outcome.sourceUnit}: ${outcome.featureId}${destination} ${outcome.status}${policy}${reason}`
  );
  if (outcome.outputs !== undefined && outcome.outputs.length > 0) {
    writeLine(
      writer,
      `    outputs: ${outcome.outputs.map((output) => output.path).join(", ")}`
    );
  }
  if (outcome.diagnostics !== undefined && outcome.diagnostics.length > 0) {
    writeLine(
      writer,
      `    diagnostics: ${outcome.diagnostics.map((diagnostic) => `${diagnostic.code}${diagnostic.path === undefined ? "" : ` ${diagnostic.path}`}`).join(", ")}`
    );
  }
}

function writeLine(writer: FiniteCommandWriter, line: string): void {
  writer.stdout.write(`${line}\n`);
}
