import type {
  LintExplanation,
  LintFact,
  LintFinding,
  LintReport,
  LintSkip,
  SkillsetCliDiagnostic,
} from "@skillset/schema";

import {
  createTerminalRenderer,
  type TerminalRenderer,
  type TerminalRenderOptions,
} from "./terminal-renderer";

const SKIP_LABELS: Readonly<Record<Exclude<LintSkip["reason"], "unavailable">, string>> = {
  absent: "with nothing to measure",
  draft: "in draft",
  "explicit-only": "loaded only on request",
};

/** The report as text: problems first, then what was not judged, then one summary line. */
export function renderLintReport(report: LintReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  return [
    ...renderFindings(renderer, report.findings),
    ...report.unrecognized.map((item) =>
      [
        renderer.wrap(`${renderer.bold(item.severity)} ${item.code} (no lint rule)`),
        ...(item.path === undefined ? [] : [`  ${item.path}`]),
        renderer.wrap(item.message, 4),
      ].join("\n")
    ),
    ...renderIncomplete(renderer, report),
    ...renderSelection(renderer, report),
    [
      ...renderNotJudged(renderer, report),
      renderer.wrap(`skillset: ${summarize(report)}`),
    ].join("\n"),
  ].join("\n\n");
}

function renderFindings(renderer: TerminalRenderer, findings: readonly LintFinding[]): readonly string[] {
  const groups = new Map<string, LintFinding[]>();
  for (const finding of findings) {
    const key = `${finding.severity} ${finding.ruleId}`;
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  // "error" sorts before "warning".
  return [...groups].toSorted(([left], [right]) => left < right ? -1 : 1).map(([, group]) => {
    const [{ remediation, ruleId, severity }] = group as [LintFinding, ...LintFinding[]];
    // Most rules give one piece of advice, which reads better once than on every finding.
    const shared = group.every((finding) => finding.remediation === remediation);
    return [
      `${renderer.bold(severity)} ${ruleId}${group.length === 1 ? "" : ` (${group.length})`}`,
      ...group.flatMap((finding) => [
        ...renderFinding(renderer, finding, 2),
        ...(shared || finding.remediation === undefined ? [] : [renderer.wrap(`fix: ${finding.remediation}`, 4)]),
      ]),
      ...(shared && remediation !== undefined ? [renderer.wrap(`fix: ${remediation}`, 2)] : []),
    ].join("\n");
  });
}

function renderFinding(renderer: TerminalRenderer, finding: LintFinding, indent: number): readonly string[] {
  const { artifacts = [], contributors = [], message, range, threshold } = finding;
  const location = range === undefined
    ? artifacts[0] ?? "(no file)"
    : [range.path, range.line].filter((part) => part !== undefined).join(":");
  return [
    `${" ".repeat(indent)}${location}`,
    renderer.wrap(message, indent + 2),
    ...contributors.map(({ amount, path }) => `${" ".repeat(indent + 2)}+${amount} ${threshold?.unit ?? "units"} from ${path}`),
  ];
}

function renderIncomplete(renderer: TerminalRenderer, { coverage }: LintReport): readonly string[] {
  // One failed render stops many rules, so group them by what went wrong.
  const causes = new Map<string, string[]>();
  for (const { ruleId, skipped, state } of coverage) {
    if (state !== "incomplete") continue;
    for (const detail of new Set(skipped.flatMap((skip) => skip.reason === "unavailable" ? [skip.detail ?? "no reason given"] : []))) {
      causes.set(detail, [...(causes.get(detail) ?? []), ruleId]);
    }
  }
  return [...causes].map(([detail, rules]) =>
    [
      `${renderer.bold("incomplete")} ${count(rules.length, "rule")}`,
      renderer.wrap(rules.join(", "), 2),
      renderer.wrap(detail, 4),
    ].join("\n")
  );
}

function renderSelection(renderer: TerminalRenderer, { selection, summary }: LintReport): readonly string[] {
  if (selection === undefined) return [];
  const { changedPaths, everything, missingEvidence, notSelected, since, units } = selection;
  const total = units.length + notSelected.units;
  const hidden = notSelected.errors + notSelected.warnings === 0
    ? ""
    : `, with ${problems(notSelected)} not shown`;
  const known = missingEvidence.every(({ code }) => code !== "baseline-unavailable");
  return [
    ...missingEvidence.map(({ code, message, path }) =>
      [
        `${renderer.bold("missing evidence")} ${code}`,
        ...(path === undefined ? [] : [`  ${path}`]),
        renderer.wrap(message, 4),
      ].join("\n")
    ),
    [
      ...(known ? [renderer.wrap(`${count(changedPaths.length, "file")} changed since ${since}`)] : []),
      renderer.wrap(
        everything === undefined
          ? `selected ${units.length} of ${count(total, "unit")}; ${notSelected.units} not selected${hidden}`
          : `selected every unit: ${everything}`,
        2
      ),
      ...(everything === undefined && units.length > 0 ? [renderer.wrap(units.join(", "), 4)] : []),
      ...(units.length === 0 && summary.warnings + summary.errors > 0
        ? [renderer.wrap("problems above have no known unit, so they always show", 2)]
        : []),
    ].join("\n"),
  ];
}

function renderNotJudged(renderer: TerminalRenderer, { coverage }: LintReport): readonly string[] {
  const disabled = coverage.filter(({ state }) => state === "disabled").map(({ ruleId }) => ruleId);
  const skipped = Object.entries(SKIP_LABELS).flatMap(([reason, label]) => {
    const units = new Set(
      coverage.flatMap((entry) => entry.skipped.filter((skip) => skip.reason === reason).map(({ unit }) => unit))
    );
    return units.size === 0 ? [] : [`${units.size} ${label}`];
  });
  return [
    ...(skipped.length === 0 ? [] : [renderer.wrap(`some rules skipped units: ${skipped.join(", ")}`)]),
    ...(disabled.length === 0 ? [] : [renderer.wrap(`off, with no limit set: ${disabled.join(", ")}`)]),
  ];
}

function summarize({ selection, status, summary }: LintReport): string {
  const found = summary.errors + summary.warnings === 0 ? "no problems" : problems(summary);
  switch (status) {
    case "passed":
      return summary.warnings === 0 ? "lint passed" : `lint passed with ${count(summary.warnings, "warning")}`;
    case "blocked":
      return `lint found ${found}`;
    case "incomplete": {
      const missing = selection?.missingEvidence.length ?? 0;
      const gaps = [
        ...(summary.rulesIncomplete === 0 ? [] : [`${count(summary.rulesIncomplete, "rule")} could not finish`]),
        ...(missing === 0 ? [] : ["evidence is missing"]),
      ];
      return `lint is incomplete: ${gaps.join(" and ")}; found ${found}`;
    }
  }
}

function problems({ errors, warnings }: { readonly errors: number; readonly warnings: number }): string {
  return [
    ...(errors === 0 ? [] : [count(errors, "error")]),
    ...(warnings === 0 ? [] : [count(warnings, "warning")]),
  ].join(" and ");
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

/** The report's problems, and whatever kept it from finishing, as envelope diagnostics. */
export function lintDiagnostics(report: LintReport): readonly SkillsetCliDiagnostic[] {
  return [
    ...report.findings.map(({ artifacts, message, range, remediation, ruleId, severity }): SkillsetCliDiagnostic => {
      const path = range?.path ?? artifacts?.[0];
      return {
        code: ruleId,
        ...(range?.column === undefined ? {} : { column: range.column }),
        ...(remediation === undefined ? {} : { help: remediation }),
        ...(range?.line === undefined ? {} : { line: range.line }),
        message,
        ...(path === undefined ? {} : { path }),
        severity,
      };
    }),
    ...report.unrecognized.map(({ code, message, path, severity }): SkillsetCliDiagnostic => ({
      code,
      message,
      ...(path === undefined ? {} : { path }),
      severity,
    })),
    ...report.coverage.filter(({ state }) => state === "incomplete").map(({ ruleId, skipped }): SkillsetCliDiagnostic => ({
      code: "lint.rule-incomplete",
      message: `${ruleId} could not finish: ${skipped.find(({ reason }) => reason === "unavailable")?.detail ?? "no reason given"}`,
      severity: "error",
    })),
    ...(report.selection?.missingEvidence ?? []).map(({ code, message, path }): SkillsetCliDiagnostic => ({
      code: `lint.${code}`,
      message,
      ...(path === undefined ? {} : { path }),
      severity: "error",
    })),
  ];
}

/** Lint's part of `explain`, indented to sit under the path it describes. */
export function renderLintExplanation(
  { facts, findings, readers }: LintExplanation,
  options: TerminalRenderOptions = {}
): string {
  const renderer = createTerminalRenderer(options);
  const measured = new Map<string, string[]>();
  for (const fact of facts) {
    const value = measurement(fact);
    if (value === undefined) continue;
    const from = fact.artifact?.path ?? `${fact.sources[0] ?? fact.owners.join(", ")}${fact.phase === "rendered" ? " (rendered)" : ""}`;
    measured.set(from, [...(measured.get(from) ?? []), value]);
  }
  return [
    `  lint: ${findings.length === 0 ? "no findings" : count(findings.length, "finding")}`,
    ...findings.flatMap((finding) => [
      `    ${finding.severity} ${finding.ruleId}`,
      ...renderFinding(renderer, finding, 6),
      ...(finding.remediation === undefined ? [] : [renderer.wrap(`fix: ${finding.remediation}`, 8)]),
    ]),
    ...(readers.state === "observed"
      ? [
          renderer.wrap(
            `read by ${count(readers.value.transitive.length, "unit")}, ${readers.value.direct.length} directly${readers.value.characters === undefined ? "" : `; adds ${readers.value.characters} characters and ${count(readers.value.lines ?? 0, "line")}`}`,
            4
          ),
          renderer.wrap(readers.value.transitive.join(", "), 6),
        ]
      : readers.state === "unavailable"
      ? ["    readers unknown: the render failed"]
      : []),
    ...[...measured].flatMap(([from, values]) => [`    measured ${from}`, renderer.wrap(values.join(", "), 6)]),
  ].join("\n");
}

function measurement({ id, observation, target }: LintFact): string | undefined {
  // The description's own text is in the JSON; its length is enough here.
  if (observation.state === "absent" || (observation.state === "observed" && typeof observation.value !== "number")) {
    return undefined;
  }
  const name = `${id.split("/")[1]}${target === undefined ? "" : ` [${target}]`}`;
  return `${name} ${observation.state === "observed" ? observation.value : "unknown"}`;
}
