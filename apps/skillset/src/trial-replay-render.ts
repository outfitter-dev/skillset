import type { LintReplayChange, LintReplayReport, LintReplayRule, LintReplayRuleComparison, LintReplaySnapshot } from "@skillset/schema";

import { printable } from "./printable";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

const SHOWN = 5;

const number = (value: number): string => value.toLocaleString("en-US");
const count = (value: number, noun: string): string => `${number(value)} ${noun}${value === 1 ? "" : "s"}`;

const STATE = {
  incomplete: "INCOMPLETE",
  judged: "judged",
  missing: "MISSING",
  unusable: "UNUSABLE",
} as const satisfies Record<LintReplaySnapshot["state"], string>;

const short = (id: string): string => id.slice(0, 12);

function ruleLine({ evaluated, findings, measured = [], ruleId, state, unmeasured = [] }: LintReplayRule): string {
  if (state === "disabled") return `${ruleId}: off in the draft`;
  if (state === "not-applicable") return `${ruleId}: nothing to judge`;
  const judged = evaluated === undefined ? "" : `, ${number(evaluated)} judged`;
  const largest = measured.slice(0, SHOWN).map(({ unit, value }) => `${unit} ${number(value)}`).join(", ");
  return `${ruleId}: ${state === "incomplete" ? "incomplete, " : ""}${count(findings.length, "finding")}${judged}${
    largest === "" ? "" : `; ${measured.length > SHOWN ? "largest" : "measured"} ${largest}`
  }${unmeasured.length === 0 ? "" : `; no value for ${unmeasured.slice(0, SHOWN).map(({ unit }) => unit).join(", ")}${unmeasured.length > SHOWN ? ` and ${number(unmeasured.length - SHOWN)} more` : ""}`}`;
}

function renderSnapshot(renderer: TerminalRenderer, { digest, input, reason, rules, state, units }: LintReplaySnapshot): string {
  const name = input.kind === "fixture" ? `fixture ${input.path}` : `${input.revision}${input.commit === undefined || input.commit === input.revision ? "" : ` (${short(input.commit)})`}`;
  return [
    `${renderer.bold(name)}: ${STATE[state]}${digest === undefined ? "" : `, ${count(units.length, "unit")}, ${short(digest.slice("sha256:".length))}`}`,
    ...(reason === undefined ? [] : [renderer.wrap(`why: ${reason}`, 2)]),
    ...rules.map((rule) => renderer.wrap(ruleLine(rule), 2)),
  ].join("\n");
}

const changeLine = (verb: string, { actual, owners, subject }: LintReplayChange, absent: string): string =>
  `${verb} ${owners.join(", ") || "the workspace"}${actual === undefined ? "" : ` at ${number(actual)}`}${subject === "absent" ? ` (${absent})` : ""}`;

function renderRule(renderer: TerminalRenderer, rule: LintReplayRuleComparison): string {
  if (rule.state === "incomplete") return renderer.wrap(`${rule.ruleId}: not compared; ${rule.reason}`, 2);
  const lines = [
    ...rule.removed.map((change) => changeLine("no longer reports", change, "gone or renamed")),
    ...rule.added.map((change) => changeLine("starts to report", change, "new or renamed")),
    ...rule.changed.map(({ after, before, owners }) => `still reports ${owners.join(", ")}, ${number(before ?? 0)} to ${number(after ?? 0)}`),
  ];
  return [
    renderer.wrap(`${rule.ruleId}: ${lines.length === 0 ? "no change" : count(lines.length, "change")}, ${number(rule.unchanged)} the same`, 2),
    ...lines.map((line) => renderer.wrap(line, 4)),
  ].join("\n");
}

/** Each snapshot with what the draft reports there, then what changed from one revision to the next. */
export function renderReplay(given: LintReplayReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const { comparisons, draft, snapshots, status } = printable(given);
  const unjudged = snapshots.filter(({ state }) => state !== "judged").length;
  return [
    `${renderer.bold("draft")} ${draft.path}, ${short(draft.digest.slice("sha256:".length))}`,
    ...snapshots.map((snapshot) => renderSnapshot(renderer, snapshot)),
    ...comparisons.map(({ from, rules, to }) => [`${renderer.bold(`${from} to ${to}`)}`, ...rules.map((rule) => renderRule(renderer, rule))].join("\n")),
    renderer.wrap(
      status === "complete"
        ? `skillset: judged ${count(snapshots.length, "snapshot")}; nothing was written`
        : `skillset: incomplete; ${number(unjudged)} of ${count(snapshots.length, "snapshot")} could not be judged in full, so a missing finding there says nothing`
    ),
  ].join("\n\n");
}
