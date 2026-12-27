import { isLintFactName } from "@skillset/core/internal/lint-fact-brief";
import type { LintFactBrief, LintFactEntry, LintFactListing, LintFactPresence, LintPromiseOutcome, LintValidationReport } from "@skillset/schema";

import { printable, printableLine } from "./printable";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

const count = (value: number, noun: string): string => `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;

const KIND = { headings: "headings", number: "count", text: "text" } as const;

const describeFact = ({ kind, name, phases, readAs, unit }: Omit<LintFactEntry, "workspace">): string =>
  `${name}: ${KIND[kind]}${kind === "number" && unit !== "count" ? ` of ${unit}` : ""}, ${phases.join(" and ")}${readAs === undefined ? ", not for package rules" : `, read with ${readAs}`}`;

/** A long text is cut for reading. The JSON result has all of it. */
const shown = (value: string): string => printableLine(JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value));

/** `reasons` is false when one error explains every value that could not be read, and is printed once below. */
function describePresence({ absent, observed, phase, sample, unavailable, unavailableReason }: LintFactPresence, reasons: boolean): string {
  const where = sample === undefined ? "" : ` in ${printableLine(sample.artifact ?? sample.sources[0] ?? sample.owners[0] ?? "the workspace")}`;
  const value = sample === undefined ? "" : typeof sample.value === "object"
    ? `, such as ${count(sample.value.length, "heading")}${where}`
    : `, such as ${typeof sample.value === "number" ? sample.value.toLocaleString("en-US") : shown(sample.value)}${where}`;
  return [
    `${phase}: ${count(observed, "value")} read${value}`,
    ...(absent === 0 ? [] : [`${absent.toLocaleString("en-US")} that don't exist`]),
    ...(unavailable === 0 ? [] : [`${unavailable.toLocaleString("en-US")} that could not be read${reasons ? ` (${printableLine(unavailableReason ?? "no reason given")})` : ""}`]),
  ].join("; ");
}

/** The facts by subject, each with its meaning and what the workspace has for it. */
export function renderFacts({ facts, renderFailure, status }: LintFactListing, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const subjects = [...new Set(facts.map(({ subject }) => subject))];
  return [
    ...subjects.map((subject) => [
      renderer.bold(subject),
      ...facts.filter((fact) => fact.subject === subject).flatMap((fact) => [
        renderer.wrap(describeFact(fact), 2),
        renderer.wrap(fact.meaning, 4),
        ...fact.workspace.map((presence) => renderer.wrap(describePresence(presence, renderFailure === undefined), 4)),
      ]),
    ].join("\n")),
    status === "complete"
      ? renderer.wrap(`skillset: ${count(facts.length, "fact")}; every value in this workspace was read`)
      : [
          ...(renderFailure === undefined ? [] : [renderer.wrap(`${renderer.bold("error")} ${printableLine(`${renderFailure.path === undefined ? "" : `${renderFailure.path}: `}${renderFailure.message}`)}`)]),
          renderer.wrap(`skillset: incomplete; ${count(facts.length, "fact")} are listed, but some values in this workspace could not be read, so a count above is not the whole workspace`),
        ].join("\n"),
  ].join("\n\n");
}

const said = (outcome: "finding" | "left-out" | "pass"): string =>
  outcome === "left-out" ? "the rule left it out" : outcome === "finding" ? "a finding" : "a pass";

const PROMISE = { conflict: "BROKEN ", holds: "holds  ", inconclusive: "unknown" } as const;

/**
 * Each example that promises to satisfy a whole policy, and what is not known
 * about it. What breaks a promise is an error, printed with the others.
 */
export function renderPromises(renderer: TerminalRenderer, promises: readonly LintPromiseOutcome[]): readonly string[] {
  if (promises.length === 0) return [];
  return [[
    renderer.bold("promises"),
    ...promises.flatMap(({ conflicts, index, name, outside, path, policy, ruleId, state, unknown }) => [
      renderer.wrap(`${PROMISE[state]} ${ruleId} ${name ?? `[${index}]`} under ${policy}${path === undefined ? "" : ` at ${path}`}${conflicts.length === 0 ? "" : `: reported by ${conflicts.map((conflict) => conflict.ruleId).join(", ")}`}`, 2),
      ...unknown.map((one) => renderer.wrap(`${one.ruleId}: ${one.reason}`, 4)),
      ...(outside.length === 0 ? [] : [renderer.wrap(`one example can't show: ${outside.join(", ")}`, 4)]),
    ]),
  ].join("\n")];
}

/** Each problem with its file and line, each example, and each fact that is missing. */
export function renderCheck(report: LintValidationReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const { errors, examples, kind, path, promises, rules, status } = printable(report);
  return [
    `${renderer.bold(kind)} ${path}${rules.length === 0 ? "" : `: ${rules.join(", ")}`}`,
    ...(examples.length === 0 ? [] : [[
      renderer.bold("examples"),
      ...examples.map(({ actual, expect, index, name, problem, ruleId }) =>
        renderer.wrap(`${problem === undefined ? "ok   " : "WRONG"} ${ruleId} ${name ?? `[${index}]`}: expected ${said(expect)}, got ${said(actual)}`, 2)
      ),
    ].join("\n")]),
    ...renderPromises(renderer, promises),
    ...errors.map(({ column, file, line, message }) =>
      renderer.wrap(`${renderer.bold("error")} ${file}${line === undefined ? "" : `:${line}${column === undefined ? "" : `:${column}`}`}: ${message}`)
    ),
    // The name is whatever the manifest has there, so it goes into a command to copy only when the command would take it.
    ...report.missingFacts.map(({ kind: wanted, name, ruleId, subject }) => isLintFactName(name)
      ? [
          renderer.wrap(`${printableLine(ruleId)} needs ${subject}/${name}, which Skillset does not measure. To ask for it, run`),
          `  skillset trial brief ${subject}/${name} --kind ${wanted} --reason "<what the rule should catch>"`,
        ].join("\n")
      : renderer.wrap(`${printableLine(ruleId)} needs a ${wanted} of the ${subject} named ${printableLine(JSON.stringify(name))}, which no fact can be named. Name it as the others are, such as codeBlockCount, before you ask for it.`)),
    renderer.wrap(status === "valid" ? `skillset: ${path} is valid` : `skillset: ${path} has ${count(errors.length, "problem")}; reading a file stops at its first, so check again after each fix`),
  ].join("\n\n");
}

/** The request for a missing fact: why, what to add by hand, the error to expect, and what an issue must say. */
export function renderBrief({ evidence = [], fixture, intent, next, reason, requested, status, subject, subjectFacts }: LintFactBrief, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  return [
    `${renderer.bold(status === "exists" ? "fact exists" : status === "missing" ? "missing fact" : "fact of another kind")} ${subject}/${requested.name} (${requested.kind})`,
    renderer.wrap(`${renderer.bold("intent")} ${printableLine(intent)}`),
    renderer.wrap(`${renderer.bold("why")} ${reason}`),
    ...(status === "exists" ? [] : [[
      renderer.bold(`facts a ${subject} has`),
      ...subjectFacts.flatMap((fact) => [renderer.wrap(describeFact(fact), 2), renderer.wrap(fact.meaning, 4)]),
    ].join("\n")]),
    ...(fixture === undefined ? [] : [
      ...fixture.files.map(({ path, text }) => [
        `${renderer.bold("proposed file")} ${path}`,
        ...text.trimEnd().split("\n").map((line) => `  ${line}`),
      ].join("\n")),
      [
        `${renderer.bold("check it")} ${fixture.command}`,
        renderer.wrap(`expected error: ${fixture.expectedError}`, 2),
        renderer.wrap(`done when: ${fixture.doneWhen}`, 2),
      ].join("\n"),
      [renderer.bold("an issue must say"), ...evidence.map((line) => renderer.wrap(`- ${line}`, 2))].join("\n"),
    ]),
    renderer.wrap(`${renderer.bold("next")} ${next}`),
    renderer.wrap(status === "exists" ? "skillset: the fact exists, so there is nothing to ask for" : "skillset: brief only; nothing was written, and this is not a rule"),
  ].join("\n\n");
}
