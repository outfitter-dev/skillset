import type {
  LintChangeCause,
  LintComparedExample,
  LintComparedFinding,
  LintComparedPolicyChange,
  LintComparedSide,
  LintComparisonReport,
  LintFinding,
  LintPolicyOrigin,
  LintRuleSetting,
} from "@skillset/schema";

import { printable } from "./printable";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

const SHOWN = 5;

const number = (value: number): string => value.toLocaleString("en-US");
const count = (value: number, noun: string): string => `${number(value)} ${noun}${value === 1 ? "" : "s"}`;

const CAUSE = {
  both: "content and policy",
  content: "content",
  either: "content or policy, each enough alone",
  policy: "policy",
  together: "content and policy, neither enough alone",
  unknown: "unknown, because a rule could not judge everything",
} as const satisfies Record<LintChangeCause, string>;

const CHANGE = {
  added: "new",
  changed: "changed",
  hidden: "HIDDEN",
  removed: "gone",
} as const satisfies Record<LintComparedFinding["change"], string>;

const setTo = (setting: LintRuleSetting | undefined): string => setting === undefined
  ? "no such rule"
  : setting.severity === "off" ? "off" : `${setting.severity}${setting.max === undefined ? "" : ` at ${number(setting.max)}`}`;

const originOf = (origin: LintPolicyOrigin): string => {
  const override = "override" in origin && origin.override !== undefined ? ` overrides[${origin.override}]` : "";
  switch (origin.kind) {
    case "default": return "a default";
    case "package": return `${origin.preset ?? `package ${origin.namespace}`}${override}`;
    case "policy": return `${origin.path}${override}`;
    case "preset": return `preset ${origin.name}${override}`;
  }
};

const setBy = ({ origins: { max, severity } }: LintRuleSetting): string => [...new Set([severity, ...(max === undefined ? [] : [max])].map(originOf))].join(" and ");

function renderSide(renderer: TerminalRenderer, label: string, { commit, omitted, policy, reason, revision, state }: LintComparedSide): string {
  return [
    `${renderer.bold(label)} ${revision}${commit === undefined || commit === revision ? "" : ` (${commit.slice(0, 12)})`}: ${
      state === "loaded" ? "" : `${state.toUpperCase()}, `}${policy.state === "default" ? "no policy file, so the defaults" : `policy ${policy.state}`}`,
    ...(reason === undefined ? [] : [renderer.wrap(`why: ${reason}`, 2)]),
    ...(policy.reason === undefined ? [] : [renderer.wrap(`why: ${policy.reason}`, 2)]),
    ...(omitted.length === 0 ? [] : [renderer.wrap(`left out: ${omitted.join(", ")}`, 2)]),
  ].join("\n");
}

function policyLine({ after, before, effect, judges, kinds, ruleId, units }: LintComparedPolicyChange): string {
  const where = units.length === 0 ? "no unit" : units.length > SHOWN ? count(units.length, "unit") : units.join(", ");
  return `${effect === "weaker" ? "WEAKER" : effect} ${ruleId}: ${kinds.join(", ")}; ${setTo(before)} to ${setTo(after)}${
    after === undefined ? "" : `, set by ${setBy(after)}`}${judges === undefined ? "" : `; judged ${judges.before}, now ${judges.after}`}; for ${where}`;
}

const exampleLine = ({ index, name, reason, ruleId, state }: LintComparedExample): string =>
  `${state === "dropped" ? "DROPPED" : state} ${ruleId} examples[${index}]${name === undefined ? "" : ` ${name}`}: ${
    state === "dropped" ? "the earlier policy reports it, and no rule that could replace that one does" : reason ?? state}`;

const onTargets = ({ targets = [] }: LintFinding): string => targets.join(", ") || "none named";

function renderFinding(renderer: TerminalRenderer, { after, before, cause, change, ruleId, settings, unitsOnlyHere }: LintComparedFinding): string {
  const shown = after ?? before;
  return [
    renderer.wrap(`${CHANGE[change]} ${ruleId} ${shown?.owners.join(", ") || "the workspace"}: ${before === undefined || after === undefined ? shown?.message : `${before.message}, then ${after.message}`}`, 2),
    renderer.wrap(`cause: ${CAUSE[cause]}; ${setTo(settings.before)} before, ${setTo(settings.after)} after`, 4),
    ...(before === undefined || after === undefined || onTargets(before) === onTargets(after) ? [] : [renderer.wrap(`targets: ${onTargets(before)} before, ${onTargets(after)} after`, 4)]),
    ...(unitsOnlyHere.length === 0 ? [] : [renderer.wrap(`only one revision has ${unitsOnlyHere.join(", ")}`, 4)]),
  ].join("\n");
}

/** What the policy changed, what the content changed, and which of them each finding is down to. */
export function renderComparison(given: LintComparisonReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const { after, before, examples, findings, policyChanges, runs, status, unchanged, weaker } = printable(given);
  const lost = examples.filter(({ state }) => state !== "kept");
  const section = (title: string, lines: readonly string[]): readonly string[] => lines.length === 0 ? [] : [[renderer.bold(title), ...lines].join("\n")];
  return [
    [renderSide(renderer, "before", before), renderSide(renderer, "after", after)].join("\n"),
    [renderer.bold("findings"), ...runs.map(({ content, findings: total, incomplete, policy, state }) =>
      renderer.wrap(`content ${content}, policy ${policy}: ${total === undefined ? state : number(total)}${incomplete.length === 0 ? "" : `, incomplete for ${incomplete.join(", ")}`}`, 2)
    )].join("\n"),
    ...section("policy changes", policyChanges.map((change) => renderer.wrap(policyLine(change), 2))),
    ...section("examples of the earlier policy", lost.map((example) => renderer.wrap(exampleLine(example), 2))),
    ...section("changed findings", findings.map((finding) => renderFinding(renderer, finding))),
    renderer.wrap(`skillset: ${status === "complete" ? "" : "incomplete; "}${
      weaker === undefined ? "the policies could not be compared" : weaker ? "the later policy is weaker in part" : "no part of the later policy is known to be weaker"
    }; ${
      unchanged === undefined ? "the findings could not be compared" : `${count(findings.length, "finding")} changed and ${number(unchanged)} did not`}; this is evidence, not a verdict`),
  ].join("\n\n");
}
