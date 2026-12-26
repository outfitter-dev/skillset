import { inactiveReason } from "@skillset/lint";
import type {
  LintExplanation,
  LintFact,
  LintFinding,
  LintPolicyChange,
  LintPolicyOrigin,
  LintReport,
  LintRuleSetting,
  SkillsetCliDiagnostic,
} from "@skillset/schema";

import {
  createTerminalRenderer,
  type TerminalRenderer,
  type TerminalRenderOptions,
} from "./terminal-renderer";

/**
 * The report as text: problems first, then what could not finish, then what
 * `--since` left out, then one summary line. Units that a rule skips, and rules
 * that are off, are only in the JSON report.
 */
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
    ...renderNew(renderer, report),
    ...renderSelection(renderer, report),
    ...renderPolicy(renderer, report),
    renderer.wrap(`skillset: ${summarize(report)}`),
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
    ...contributors.map(({ amount, path }) => renderer.wrap(`+${number(amount)} ${threshold?.unit ?? "units"} from ${path}`, indent + 2)),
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

/** What a comparison with the baseline left out. A renamed unit is there too, so its access needs a look. */
function renderNew(renderer: TerminalRenderer, { coverage }: LintReport): readonly string[] {
  const skipped = coverage.find(({ ruleId }) => ruleId === "workspace/grant-widened")?.skipped ?? [];
  const units = skipped.flatMap(({ reason, targets, unit }) => reason === "absent" ? [targets === undefined ? unit : `${unit} (${targets.join(", ")})`] : []);
  return units.length === 0 ? [] : [[
    renderer.wrap(`access not compared for what is new since the baseline`),
    renderer.wrap(units.join(", "), 4),
  ].join("\n")];
}

function renderSelection(renderer: TerminalRenderer, { selection, summary }: LintReport): readonly string[] {
  if (selection === undefined) return [];
  const {
    changedPaths, everyRule, everything, ignoredPaths, missingEvidence, notSelected, otherChangedPaths, since, units,
    unownedPaths,
  } = selection;
  const changed = changedPaths.length - ignoredPaths + otherChangedPaths;
  const total = units.length + notSelected.units;
  const hidden = notSelected.errors + notSelected.warnings === 0
    ? ""
    : `, with ${problems(notSelected)} not shown`;
  const known = missingEvidence.every(({ code }) => code !== "baseline-unavailable");
  return [
    ...missingEvidence.map(({ code, message }) =>
      [`${renderer.bold("missing evidence")} ${code}`, renderer.wrap(message, 4)].join("\n")
    ),
    [
      ...(known ? [renderer.wrap(`${count(changed, "file")} changed since ${since}`)] : []),
      ...(ignoredPaths === 0
        ? []
        : [renderer.wrap(`${count(ignoredPaths, "source file")} counted as changed because Git ignores ${ignoredPaths === 1 ? "it" : "them"}`, 2)]),
      ...(everyRule === undefined ? [] : [renderer.wrap(`every rule selected: ${everyRule}`, 2)]),
      renderer.wrap(
        everything === undefined
          ? `selected ${number(units.length)} of ${count(total, "unit")}; ${number(notSelected.units)} not selected${hidden}`
          : `selected every unit: ${everything}`,
        2
      ),
      ...(everything === undefined && units.length > 0 ? [renderer.wrap(units.join(", "), 4)] : []),
      ...(unownedPaths.length === 0
        ? []
        : [
            renderer.wrap(`${count(unownedPaths.length, "changed source file")} ${unownedPaths.length === 1 ? "belongs" : "belong"} to no unit`, 2),
            renderer.wrap(unownedPaths.join(", "), 4),
          ]),
      ...(units.length === 0 && summary.warnings + summary.errors > 0
        ? [renderer.wrap("problems above have no known unit, so they always show", 2)]
        : []),
    ].join("\n"),
  ];
}

function renderPolicy(renderer: TerminalRenderer, { policy, selection }: LintReport): readonly string[] {
  const changes = selection?.policyChanges;
  if (policy === undefined && changes === undefined) return [];
  const own = policy?.layers.slice(-1) ?? [];
  return [
    [
      ...(policy === undefined ? ["no lint policy"] : [renderer.wrap(`policy: ${policy.layers.map(describeOrigin).join(", ")}`)]),
      ...(policy?.packages ?? []).map((source) =>
        renderer.wrap(`${describeOrigin({ ...source, kind: "package" })} defines ${count(source.rules.length, "rule")}`, 2)
      ),
      ...own.flatMap((origin) => (policy?.unusedOverrides ?? []).map((override) =>
        renderer.wrap(`${describeOrigin({ ...origin, override })} applies to no unit`, 2)
      )),
      ...(changes === undefined || changes.state === "observed"
        ? []
        : [renderer.wrap(`changes since ${selection?.since} unknown: ${changes.reason}`, 2)]),
      ...(changes?.state === "observed" ? changes.value : []).flatMap(({ after, before, counts, ruleId, units }) => [
        renderer.wrap(`${ruleId}: ${describeSetting(ruleId, before)}, now ${describeSetting(ruleId, after)}${counts === undefined ? "" : `; it counted ${counts.before}, and now counts ${counts.after}`}`, 2),
        ...(units.length === 0 ? [] : [renderer.wrap(units.join(", "), 4)]),
      ]),
    ].join("\n"),
  ];
}

/** Such as "warning over 500 (severity: default; limit: skillset.lint.yaml overrides[0])". */
function describeSetting(ruleId: LintPolicyChange["ruleId"], setting: LintRuleSetting | undefined): string {
  if (setting === undefined) return "doesn't apply";
  const { max, origins, severity } = setting;
  const severityFrom = describeOrigin(origins.severity);
  if (severity === "off") {
    // The limit it would have if a later setting turned it on again.
    const kept = max === undefined || origins.max === undefined
      ? ""
      : `; keeps a limit of ${number(max)} (${describeOrigin(origins.max)})`;
    return `off (${severityFrom})${kept}`;
  }
  const inactive = inactiveReason(ruleId, setting);
  if (inactive !== undefined) return `does not run, because ${inactive} (severity ${severity}: ${severityFrom})`;
  const maxFrom = origins.max === undefined ? severityFrom : describeOrigin(origins.max);
  const from = severityFrom === maxFrom ? severityFrom : `severity: ${severityFrom}; limit: ${maxFrom}`;
  return `${severity}${max === undefined ? "" : ` over ${number(max)}`} (${from})`;
}

function describeOrigin(origin: LintPolicyOrigin): string {
  if (origin.kind === "default") return "default";
  const name = origin.kind === "package" ? describePackage(origin) : origin.kind === "preset" ? `preset ${origin.name}` : origin.path;
  return origin.override === undefined ? name : `${name} overrides[${origin.override}]`;
}

/** Such as "preset acme/base of team-rules 1.2.0", or "package acme in lint/acme" for a rule's own default. */
function describePackage({ name, namespace, path, preset, version }: Extract<LintPolicyOrigin, { kind: "package" }>): string {
  const from = name === undefined ? `in ${path}` : `of ${name} ${version}`;
  return preset === undefined ? `package ${namespace} ${from}` : `preset ${preset} ${from}`;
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
  return `${number(value)} ${noun}${value === 1 ? "" : "s"}`;
}

function number(value: number): string {
  return value.toLocaleString("en-US");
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
    ...(report.selection?.missingEvidence ?? []).map(({ code, message }): SkillsetCliDiagnostic => ({
      code: `lint.${code}`,
      message,
      severity: "error",
    })),
  ];
}

/** Lint's part of `explain`, indented to sit under the path it describes. */
export function renderLintExplanation(
  { facts, findings, policy, policyLayers, readers }: LintExplanation,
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
    // Without a policy, every rule keeps its default.
    ...(policyLayers.length > 0 && policy.length > 0
      ? [
          "    policy",
          ...policy.map(({ ruleId, unit, ...setting }) =>
            renderer.wrap(`${ruleId}${policy.some((other) => other.unit !== unit) ? ` for ${unit}` : ""}: ${describeSetting(ruleId, setting)}`, 6)
          ),
        ]
      : []),
    ...(readers.state === "observed"
      ? [
          renderer.wrap(
            `read by ${count(readers.value.transitive.length, "unit")}, ${readers.value.direct.length} directly${readers.value.characters === undefined ? "" : `; adds ${number(readers.value.characters)} characters and ${count(readers.value.lines ?? 0, "line")}`}`,
            4
          ),
          renderer.wrap(readers.value.transitive.join(", "), 6),
        ]
      : []),
    ...[...measured].flatMap(([from, values]) => [`    measured ${from}`, renderer.wrap(values.join(", "), 6)]),
  ].join("\n");
}

function measurement({ id, observation, target }: LintFact): string | undefined {
  // The description's own text is in the JSON; its length is enough here.
  if (observation.state === "absent" || (observation.state === "observed" && typeof observation.value !== "number")) {
    return undefined;
  }
  // "skill/bodyCharacters" reads as "body characters".
  const name = (id.split("/")[1] ?? id).replaceAll(/[A-Z]/gu, (letter) => ` ${letter.toLowerCase()}`);
  const value = observation.state === "observed" ? number(Number(observation.value)) : "unknown";
  return `${name}${target === undefined ? "" : ` for ${target}`} ${value}`;
}
