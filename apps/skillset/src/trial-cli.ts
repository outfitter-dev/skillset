import { previewLintDraft } from "@skillset/core/internal/lint-draft";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type {
  LintDraftActivation,
  LintDraftChange,
  LintDraftChangedMatch,
  LintDraftMatch,
  LintDraftReport,
  LintDraftRule,
  LintPackageExampleOutcome,
  LintRuleOptions,
  LintRuleSetting,
  SkillsetCliDiagnostic,
} from "@skillset/schema";

import { runFiniteCommand } from "./cli-finite-command";
import { quoteShellArgument } from "./recovery-guidance";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

export interface TrialCommandRequest {
  readonly draftPath: string;
  /** `--root` as typed, to repeat in the command that adopts. Missing when it wasn't given. */
  readonly givenRoot?: string;
  readonly jsonOutput: boolean;
  readonly reviewed: string | undefined;
  readonly rootPath: string;
  /** The rules to try. Every rule the draft sets, when empty. */
  readonly rules: readonly string[];
  readonly yes: boolean;
}

/** A draft that can't be read, or a workspace that can't load, fails before there is a report. */
export function runTrialCommand({ draftPath, givenRoot, jsonOutput, reviewed, rootPath, rules, yes }: TrialCommandRequest): Promise<void> {
  return runFiniteCommand({
    execute: async () => previewLintDraft(await loadBuildGraph(rootPath), {
      ...(yes ? { adopt: { reviewed } } : {}),
      draftPath,
      ...(rules.length === 0 ? {} : { rules }),
    }),
    exitCode: trialExitCode,
    json: (report) => ({
      command: "trial",
      data: report,
      diagnostics: trialDiagnostics(report),
      kind: report.adoption?.state === "adopted" ? "mutation" : "plan",
    }),
    jsonOutput,
    renderHuman: (report, writer) => {
      writer.stdout.write(`${renderTrial(report, givenRoot === undefined ? {} : { root: givenRoot })}\n`);
    },
  });
}

/** 0 when the rules can be adopted or were, 2 when the preview is incomplete, and 1 for anything else that stops adoption. */
export function trialExitCode({ adoption, status }: LintDraftReport): number {
  if (adoption !== undefined && adoption.state !== "refused") return 0;
  if (status === "incomplete") return 2;
  return status === "blocked" || adoption !== undefined ? 1 : 0;
}

function trialDiagnostics({ adoption, blocked }: LintDraftReport): readonly SkillsetCliDiagnostic[] {
  return (adoption?.state === "refused" ? adoption.refusals : blocked).map(({ code, message }) => ({
    code: `lint.draft-${code}`,
    message,
    severity: "error",
  }));
}

const count = (value: number, noun: string): string => `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;

const said = (outcome: LintPackageExampleOutcome["actual"]): string =>
  outcome === "left-out" ? "the rule left it out" : outcome === "finding" ? "a finding" : "a pass";

const describeOptions = ({ max, severity }: LintRuleOptions): string =>
  [...(severity === undefined ? [] : [severity]), ...(max === undefined ? [] : [`max ${max.toLocaleString("en-US")}`])].join(", ");

const describeSetting = (setting: LintRuleSetting | undefined): string =>
  setting === undefined
    ? "not in the policy"
    : `${setting.severity}${setting.max === undefined ? "" : ` over ${setting.max.toLocaleString("en-US")}`}`;

/** `root` is the `--root` that the command to adopt needs again. */
export interface TrialRenderOptions extends TerminalRenderOptions {
  readonly root?: string;
}

/**
 * The trial as text: what the draft sets, each example, what each rule
 * reports before and with the draft, the units whose findings differ, the
 * status of each side, the edit to the policy file and every rule it turns on,
 * and the digest to adopt with.
 */
export function renderTrial(report: LintDraftReport, options: TrialRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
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
    renderEnd(renderer, report, options.root),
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

function renderEnd(renderer: TerminalRenderer, { adoption, blocked, digest, draft, policy }: LintDraftReport, root: string | undefined): string {
  const selected = draft.rules.filter((rule) => rule.selected).map(({ ruleId }) => `--adopt ${ruleId}`);
  const refused = (reasons: LintDraftReport["blocked"], summary: string) => [
    ...reasons.map(({ message }) => renderer.wrap(`${renderer.bold("error")} ${message}`)),
    renderer.wrap(`skillset: ${summary}`),
  ].join("\n");
  if (adoption?.state === "adopted") return renderer.wrap(`skillset: adopted ${count(selected.length, "rule")} into ${adoption.written.join(", ")}`);
  if (adoption?.state === "unchanged") return renderer.wrap(`skillset: ${policy.path} already sets every selected rule; nothing was written`);
  if (adoption?.state === "refused") return refused(adoption.refusals, "nothing was adopted");
  if (blocked.length > 0) return refused(blocked, "preview only; these rules can't be adopted yet");
  if (policy.changes.length === 0) return renderer.wrap("skillset: preview only; there is nothing to adopt");
  return [
    `reviewed: ${digest}`,
    "skillset: preview only; to adopt these rules, run",
    `  skillset trial ${pathArgument(draft.path)}${root === undefined ? "" : ` --root ${quoteShellArgument(root)}`} ${selected.join(" ")} --reviewed ${digest} --yes`,
  ].join("\n");
}

/** A path that starts with a hyphen would be read as an option. */
const pathArgument = (path: string): string => quoteShellArgument(path.startsWith("-") ? `./${path}` : path);
