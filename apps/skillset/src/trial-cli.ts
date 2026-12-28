import type { LintComparisonRequest } from "@skillset/core/internal/lint-comparison";
import type { LintReplayRequest } from "@skillset/core/internal/lint-replay";
import type {
  LintDraftActivation,
  LintDraftChange,
  LintDraftChangedMatch,
  LintDraftMatch,
  LintDraftReport,
  LintDraftRule,
  LintDraftUndoStep,
  LintFactBriefRequest,
  LintPackageExampleOutcome,
  LintRuleOptions,
  LintRuleSetting,
} from "@skillset/schema";

import { renderCliResult } from "./cli-output";
import { onClosedOutput } from "./closed-output";
import { printable, printableLine } from "./printable";
import { ruleAuthoringExitCode, ruleAuthoringResult, runRuleAuthoring, trialExitCode, type RuleAuthoringOperation } from "./rule-authoring";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";
import { renderFixes } from "./trial-fix-render";
import { renderComparison } from "./trial-compare-render";
import { renderReplay } from "./trial-replay-render";
import { renderBrief, renderCheck, renderFacts, renderPromises } from "./trial-authoring-render";

interface TrialPreviewRequest {
  readonly draftPath: string;
  readonly jsonOutput: boolean;
  readonly reviewed: string | undefined;
  readonly rootPath: string;
  /** The rules to try. Every rule the draft sets, when empty. */
  readonly rules: readonly string[];
  readonly subcommand?: undefined;
  readonly yes: boolean;
}

interface TrialOutput {
  readonly jsonOutput: boolean;
  readonly rootPath: string;
}

export type TrialCommandRequest =
  | TrialPreviewRequest
  | (TrialOutput & { readonly path: string; readonly subcommand: "check" })
  | (TrialOutput & { readonly request: LintFactBriefRequest; readonly subcommand: "brief" })
  | (TrialOutput & { readonly subcommand: "facts" })
  | (TrialOutput & { readonly paths: readonly string[]; readonly subcommand: "fix" })
  | (TrialOutput & LintComparisonRequest & { readonly subcommand: "compare" })
  | (TrialOutput & LintReplayRequest & { readonly subcommand: "replay" })
  | { readonly rootPath: string; readonly subcommand: "serve"; readonly write: boolean };

function operationOf(request: Exclude<TrialCommandRequest, { readonly subcommand: "serve" }>): RuleAuthoringOperation {
  switch (request.subcommand) {
    case "brief": return { kind: "brief", request: request.request };
    case "check": return { kind: "check", path: request.path };
    case "facts": return { kind: "facts" };
    case "fix": return { kind: "fix", paths: request.paths };
    case "compare": return { after: request.after, before: request.before, kind: "compare" };
    case "replay": return { draftPath: request.draftPath, fixtures: request.fixtures, kind: "replay", revisions: request.revisions };
    default: return {
      ...(request.yes ? { adopt: { reviewed: request.reviewed } } : {}),
      draftPath: request.draftPath,
      kind: "trial",
      rules: request.rules,
    };
  }
}

/**
 * Every route under `trial` runs one rule authoring operation and prints its
 * result as text or as the one JSON document. `trial serve` hands the same
 * operations to an MCP client instead. A draft that can't be read, or a
 * workspace that can't load, fails before there is a result.
 */
export async function runTrialCommand(request: TrialCommandRequest): Promise<void> {
  if (request.subcommand === "serve") return (await import("./trial-serve")).runTrialServe(request);
  onClosedOutput();
  const outcome = await runRuleAuthoring(request.rootPath, operationOf(request)).catch((error: unknown) => {
    // The message can quote a draft or a package, and without --json it is printed as it is.
    if (!request.jsonOutput && error instanceof Error) error.message = printableLine(error.message);
    throw error;
  });
  process.stdout.write(
    request.jsonOutput ? renderCliResult(ruleAuthoringResult(outcome))
      : `${
        outcome.kind === "trial" ? renderTrial(outcome.data)
          : outcome.kind === "facts" ? renderFacts(outcome.data)
          : outcome.kind === "fix" ? renderFixes(outcome.data)
          : outcome.kind === "compare" ? renderComparison(outcome.data)
          : outcome.kind === "replay" ? renderReplay(outcome.data)
          : outcome.kind === "check" ? renderCheck(outcome.data)
          : renderBrief(outcome.data)
      }\n`
  );
  const exitCode = ruleAuthoringExitCode(outcome);
  if (exitCode !== 0) process.exitCode = exitCode;
}

export { trialExitCode };

const count = (value: number, noun: string): string => `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;

const said = (outcome: LintPackageExampleOutcome["actual"]): string =>
  outcome === "left-out" ? "the rule left it out" : outcome === "finding" ? "a finding" : "a pass";

const describeOptions = ({ max, severity }: LintRuleOptions): string =>
  [...(severity === undefined ? [] : [severity]), ...(max === undefined ? [] : [`max ${max.toLocaleString("en-US")}`])].join(", ");

const describeSetting = (setting: LintRuleSetting | undefined): string =>
  setting === undefined
    ? "not in the policy"
    : `${setting.severity}${setting.max === undefined ? "" : ` over ${setting.max.toLocaleString("en-US")}`}`;

/**
 * The trial as text: what the draft sets, each example, what each rule
 * reports before and with the draft, the units whose findings differ, the
 * status of each side, the edit to the policy file and every rule it turns on,
 * and the digest to adopt with.
 */
export function renderTrial(given: LintDraftReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const report = printable(given);
  const { adoption, baseline, comparison, current, draft, policy } = report;
  const selected = draft.rules.filter((rule) => rule.selected);
  const chosen = new Set(selected.map(({ ruleId }) => ruleId));
  const others = <Match extends LintDraftMatch>(matches: readonly Match[]) => matches.filter(({ finding }) => !chosen.has(finding.ruleId));
  return [
    [
      `${renderer.bold("draft")} ${draft.path}`,
      ...draft.rules.map((rule) => renderer.wrap(describeRule(rule, policy.activates), 2)),
    ].join("\n"),
    ...renderExamples(renderer, report),
    ...renderPromises(renderer, report.promises),
    ...selected.map((rule) => {
      const { ruleId } = rule;
      const of = (matches: readonly LintDraftMatch[]) => matches.filter(({ finding }) => finding.ruleId === ruleId);
      return [
        renderer.wrap(`${renderer.bold(ruleId)}: ${describeCounts(rule, of(baseline.matches).length, of(current.matches).length)}`),
        ...(rule.notJudged === undefined ? [] : [renderer.wrap(`why: ${rule.notJudged}`, 2)]),
        ...renderMatches(renderer, "added", of(comparison.added)),
        ...renderChanged(renderer, comparison.changed.filter(({ finding }) => finding.ruleId === ruleId)),
        ...renderMatches(renderer, "removed", of(comparison.removed)),
        ...renderUnchanged(of(comparison.unchanged)),
      ].join("\n");
    }),
    ...(others([...comparison.added, ...comparison.changed, ...comparison.removed]).length === 0 ? [] : [[
      renderer.bold("other rules"),
      ...renderMatches(renderer, "added", others(comparison.added), true),
      ...renderChanged(renderer, others(comparison.changed), true),
      ...renderMatches(renderer, "removed", others(comparison.removed), true),
    ].join("\n")]),
    ...(comparison.affectedSources.length === 0 ? [] : [[
      `${renderer.bold("affected sources")} (${comparison.affectedSources.length})`,
      ...comparison.affectedSources.map(({ added, changed, path, removed }) =>
        renderer.wrap(`${path}: ${[...added.map((ruleId) => `+${ruleId}`), ...changed.map((ruleId) => `~${ruleId}`), ...removed.map((ruleId) => `-${ruleId}`)].join(" ")}`, 2)
      ),
    ].join("\n")]),
    `${renderer.bold("lint status")} ${baseline.status} now, ${current.status} with the draft`,
    ...renderIncomplete(renderer, report),
    [
      `${renderer.bold("policy")} ${policy.path}${policy.exists ? "" : " (new file)"}`,
      ...(policy.changes.length === 0 ? ["  already sets every selected rule"] : []),
      ...policy.changes.map((change) => renderer.wrap(`${adoption?.state === "adopted" ? "wrote" : "would write"} ${describeChange(change)}`, 2)),
      ...policy.activates.map((activation) => renderer.wrap(`also ${adoption?.state === "adopted" ? "turned" : "turns"} on ${describeActivation(activation)}`, 2)),
    ].join("\n"),
    renderEnd(renderer, report, given.adoptCommand),
  ].join("\n\n");
}

function describeRule({ after, before, package: source, ruleId, selected, set }: LintDraftRule, activates: readonly LintDraftActivation[]): string {
  const from = source === undefined ? "" : `, from ${source.name === undefined ? source.path : `${source.name} ${source.version}`}`;
  const activation = activates.find((one) => one.ruleId === ruleId);
  const effect = selected
    ? `${describeSetting(before)}, then ${describeSetting(after)}`
    // The draft's own setting is not adopted, but the rule still comes on with its package.
    : activation === undefined ? "not selected" : `not selected, but its package turns it on: ${describeSetting(activation.setting)}`;
  return `${ruleId}: sets ${describeOptions(set)} (${effect}${from})`;
}

const describeActivation = ({ ruleId, setting }: LintDraftActivation): string =>
  `${ruleId}: ${describeSetting(setting)}${setting.origins.severity.kind === "package" ? " (package default)" : ""}`;

/** A rule that judged nothing never shows a zero, which would read as no impact. */
function describeCounts({ notJudged }: LintDraftRule, then: number, now: number): string {
  if (notJudged === undefined) return `${count(then, "finding")} now, ${now.toLocaleString("en-US")} with the draft`;
  return then === 0 ? "not judged here" : `${count(then, "finding")} now, not judged with the draft`;
}

function renderExamples(renderer: TerminalRenderer, { draft, examples }: LintDraftReport): readonly string[] {
  // Every example of a rule the draft sets, and any wrong one elsewhere in a package it declares.
  const set = new Set<string>(draft.rules.map(({ ruleId }) => ruleId));
  const shown = examples.filter(({ problem, ruleId }) => set.has(ruleId) || problem !== undefined);
  if (shown.length === 0) return [];
  return [[
    renderer.bold("examples"),
    ...shown.map(({ actual, expect, index, name, problem, ruleId }) =>
      renderer.wrap(`${problem === undefined ? "ok   " : "WRONG"} ${ruleId} ${name ?? `[${index}]`}: expected ${said(expect)}, got ${said(actual)}`, 2)
    ),
  ].join("\n")];
}

function renderMatches(renderer: TerminalRenderer, label: string, matches: readonly LintDraftMatch[], named = false): readonly string[] {
  if (matches.length === 0) return [];
  return [
    `  ${label} (${matches.length})`,
    ...matches.flatMap((match) => renderMatch(renderer, match, named)),
  ];
}

const placeOf = ({ finding, sources }: LintDraftMatch): string => sources.join(", ") || finding.range?.path || "(no file)";

const renderMatch = (renderer: TerminalRenderer, match: LintDraftMatch, named = false): readonly string[] => {
  const { expansionPaths, finding, possiblePaths = [] } = match;
  const chainOf = (chain: readonly string[]) => chain.slice(1).join(" > ");
  return [
    `    ${placeOf(match)}`,
    renderer.wrap(`${named ? `${finding.ruleId}: ` : ""}${finding.message}`, 6),
    ...expansionPaths.map((chain) => renderer.wrap(`through ${chainOf(chain)}`, 6)),
    // Not known to be behind the finding, so the words claim only that the include is there.
    ...possiblePaths.map((chain) => renderer.wrap(`this ${finding.scope === "skill" ? "skill" : "source"} includes ${chainOf(chain)}`, 6)),
  ];
};

const describeSeverity = ({ severity, threshold }: LintDraftMatch["finding"]): string =>
  `${severity}${threshold === undefined ? "" : ` over ${threshold.max.toLocaleString("en-US")}`}`;

function renderChanged(renderer: TerminalRenderer, matches: readonly LintDraftChangedMatch[], named = false): readonly string[] {
  if (matches.length === 0) return [];
  return [
    `  changed (${matches.length})`,
    ...matches.flatMap((match) => [
      ...renderMatch(renderer, match, named),
      renderer.wrap(`${describeSeverity(match.before)}, then ${describeSeverity(match.finding)}`, 6),
    ]),
  ];
}

const renderUnchanged = (matches: readonly LintDraftMatch[]): readonly string[] =>
  matches.length === 0 ? [] : [`  unchanged (${matches.length})`, ...matches.map((match) => `    ${placeOf(match)}`)];

function renderIncomplete(renderer: TerminalRenderer, { baseline, comparison, current }: LintDraftReport): readonly string[] {
  if (comparison.complete) return [];
  const failure = baseline.renderFailure ?? current.renderFailure;
  const gaps = (label: string, side: LintDraftReport["baseline"]) =>
    side.incomplete.length === 0 ? [] : [renderer.wrap(`${label}: ${count(side.incomplete.length, "rule")} could not finish (${side.incomplete[0]?.skipped[0]?.detail ?? "no reason given"})`, 2)];
  return [[
    renderer.bold("incomplete"),
    renderer.wrap("The difference above is only what could be judged. It is not everything the draft changes.", 2),
    ...gaps("as it is", baseline),
    ...gaps("with the draft", current),
    ...(failure === undefined ? [] : [renderer.wrap(`${renderer.bold("error")} ${failure.path === undefined ? "" : `${failure.path}: `}${failure.message}`, 2)]),
  ].join("\n")];
}

function describeChange(change: LintDraftChange): string {
  if (change.kind === "package") {
    const { namespace, package: source } = change;
    return `packages.${namespace}: ${typeof source === "string" ? source : `${source.name} ${source.version}`}`;
  }
  return `rules.${change.ruleId}: ${describeOptions(change.after)}${change.before === undefined ? "" : ` (it was ${describeOptions(change.before)})`}`;
}

/** `adoptCommand` is the one in the result, before anything in it was made printable, because it has to run as it is. */
function renderEnd(renderer: TerminalRenderer, { adoption, blocked, digest, draft, policy }: LintDraftReport, adoptCommand: LintDraftReport["adoptCommand"]): string {
  const refused = (reasons: LintDraftReport["blocked"], summary: string) => [
    ...reasons.map(({ message }) => renderer.wrap(`${renderer.bold("error")} ${message}`)),
    renderer.wrap(`skillset: ${summary}`),
  ].join("\n");
  if (adoption?.state === "adopted") {
    return [
      ...(adoption.undo === undefined ? [] : [[
        renderer.bold("to undo"),
        ...adoption.undo.steps.map((step) => renderer.wrap(describeUndo(step), 2)),
        renderer.wrap(adoption.undo.note, 2),
      ].join("\n"), ""]),
      renderer.wrap(`skillset: adopted ${count(draft.rules.filter(({ selected }) => selected).length, "rule")} into ${adoption.written.join(", ")}`),
    ].join("\n");
  }
  if (adoption?.state === "unchanged") return renderer.wrap(`skillset: ${policy.path} already sets every selected rule; nothing was written`);
  if (adoption?.state === "refused") return refused(adoption.refusals, "nothing was adopted");
  if (blocked.length > 0) return refused(blocked, "preview only; these rules can't be adopted yet");
  if (adoptCommand === undefined) return renderer.wrap("skillset: preview only; there is nothing to adopt");
  return [
    `reviewed: ${digest}`,
    ...(adoptCommand.shell === undefined
      ? ["skillset: preview only; a name here has characters that can't be pasted, so to adopt these rules, run this list of arguments without a shell", `  ${printableLine(JSON.stringify(adoptCommand.argv))}`]
      : ["skillset: preview only; to adopt these rules, run", `  ${adoptCommand.shell}`]),
  ].join("\n");
}

const describeWritten = (wrote: LintDraftUndoStep["wrote"]): string =>
  typeof wrote === "string" ? wrote : "name" in wrote ? `${wrote.name} ${wrote.version}` : describeOptions(wrote);

/** One entry to take out or put back, with the draft and the package it came from. */
function describeUndo({ action, entry, origin, restore, wrote }: LintDraftUndoStep): string {
  const source = origin.package === undefined ? "" : `, package ${origin.package.name === undefined ? origin.package.path : `${origin.package.name} ${origin.package.version}`}`;
  const how = action === "remove" || restore === undefined ? `remove ${entry}` : `set ${entry} back to ${describeOptions(restore)}`;
  return `${how} (adoption wrote ${describeWritten(wrote)}, from ${origin.draft}${source})`;
}
