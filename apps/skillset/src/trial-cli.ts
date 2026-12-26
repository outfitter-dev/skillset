import { previewLintDraft } from "@skillset/core/internal/lint-draft";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type {
  LintDraftChange,
  LintDraftMatch,
  LintDraftReport,
  LintDraftRule,
  LintPackageExampleOutcome,
  LintRuleOptions,
  LintRuleSetting,
  SkillsetCliDiagnostic,
} from "@skillset/schema";

import { runFiniteCommand } from "./cli-finite-command";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

export interface TrialCommandRequest {
  readonly draftPath: string;
  readonly jsonOutput: boolean;
  readonly reviewed: string | undefined;
  readonly rootPath: string;
  /** The rules to try. Every rule the draft sets, when empty. */
  readonly rules: readonly string[];
  readonly yes: boolean;
}

/** A draft that can't be read, or a workspace that can't load, fails before there is a report. */
export function runTrialCommand({ draftPath, jsonOutput, reviewed, rootPath, rules, yes }: TrialCommandRequest): Promise<void> {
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
      writer.stdout.write(`${renderTrial(report)}\n`);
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

/**
 * The trial as text: what the draft sets, each example, what each rule
 * reports before and with the draft, the units that gain or lose a finding,
 * the edit to the policy file, and the digest to adopt with.
 */
export function renderTrial(report: LintDraftReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const { adoption, baseline, comparison, current, draft, policy } = report;
  const selected = draft.rules.filter((rule) => rule.selected);
  const chosen = new Set(selected.map(({ ruleId }) => ruleId));
  const others = (matches: readonly LintDraftMatch[]) => matches.filter(({ finding }) => !chosen.has(finding.ruleId));
  return [
    [
      `${renderer.bold("draft")} ${draft.path}`,
      ...draft.rules.map((rule) => renderer.wrap(describeRule(rule), 2)),
    ].join("\n"),
    ...renderExamples(renderer, report),
    ...selected.map(({ ruleId }) => {
      const of = (matches: readonly LintDraftMatch[]) => matches.filter(({ finding }) => finding.ruleId === ruleId);
      return [
        renderer.wrap(`${renderer.bold(ruleId)}: ${count(of(baseline.matches).length, "finding")} now, ${of(current.matches).length.toLocaleString("en-US")} with the draft`),
        ...renderMatches(renderer, "added", of(comparison.added)),
        ...renderMatches(renderer, "removed", of(comparison.removed)),
      ].join("\n");
    }),
    ...(others(comparison.added).length + others(comparison.removed).length === 0 ? [] : [[
      renderer.bold("other rules"),
      ...renderMatches(renderer, "added", others(comparison.added), true),
      ...renderMatches(renderer, "removed", others(comparison.removed), true),
    ].join("\n")]),
    ...(comparison.affectedSources.length === 0 ? [] : [[
      `${renderer.bold("affected sources")} (${comparison.affectedSources.length})`,
      ...comparison.affectedSources.map(({ added, path, removed }) =>
        renderer.wrap(`${path}: ${[...added.map((ruleId) => `+${ruleId}`), ...removed.map((ruleId) => `-${ruleId}`)].join(" ")}`, 2)
      ),
    ].join("\n")]),
    ...renderIncomplete(renderer, report),
    [
      `${renderer.bold("policy")} ${policy.path}${policy.exists ? "" : " (new file)"}`,
      ...(policy.changes.length === 0 ? ["  already sets every selected rule"] : []),
      ...policy.changes.map((change) => renderer.wrap(`${adoption?.state === "adopted" ? "wrote" : "would write"} ${describeChange(change)}`, 2)),
    ].join("\n"),
    renderEnd(renderer, report),
  ].join("\n\n");
}

function describeRule({ after, before, package: source, ruleId, selected, set }: LintDraftRule): string {
  const from = source === undefined ? "" : `, from ${source.name === undefined ? source.path : `${source.name} ${source.version}`}`;
  const effect = selected ? `${describeSetting(before)}, then ${describeSetting(after)}` : "not selected";
  return `${ruleId}: sets ${describeOptions(set)} (${effect}${from})`;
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
    ...matches.flatMap(({ expansionPaths, finding, sources }) => [
      `    ${sources.join(", ") || finding.range?.path || "(no file)"}`,
      renderer.wrap(`${named ? `${finding.ruleId}: ` : ""}${finding.message}`, 6),
      ...expansionPaths.map((chain) => renderer.wrap(`through ${chain.slice(1).join(" > ")}`, 6)),
    ]),
  ];
}

function renderIncomplete(renderer: TerminalRenderer, { baseline, comparison, current }: LintDraftReport): readonly string[] {
  if (comparison.complete) return [];
  const gaps = (label: string, side: LintDraftReport["baseline"]) =>
    side.incomplete.length === 0 ? [] : [renderer.wrap(`${label}: ${count(side.incomplete.length, "rule")} could not finish (${side.incomplete[0]?.skipped[0]?.detail ?? "no reason given"})`, 2)];
  return [[
    renderer.bold("incomplete"),
    renderer.wrap("The difference above is only what could be judged. It is not everything the draft changes.", 2),
    ...gaps("as it is", baseline),
    ...gaps("with the draft", current),
  ].join("\n")];
}

function describeChange(change: LintDraftChange): string {
  if (change.kind === "package") {
    const { namespace, package: source } = change;
    return `packages.${namespace}: ${typeof source === "string" ? source : `${source.name} ${source.version}`}`;
  }
  return `rules.${change.ruleId}: ${describeOptions(change.after)}${change.before === undefined ? "" : ` (it was ${describeOptions(change.before)})`}`;
}

function renderEnd(renderer: TerminalRenderer, { adoption, blocked, digest, draft, policy }: LintDraftReport): string {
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
    `  skillset trial ${draft.path} ${selected.join(" ")} --reviewed ${digest} --yes`,
  ].join("\n");
}
