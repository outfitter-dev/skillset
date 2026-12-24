import path from "node:path";

import { listLintRules, runCapabilityRules } from "@skillset/lint";
import {
  LINT_REPORT_SCHEMA,
  type LintFactSet,
  type LintFinding,
  type LintPolicy,
  type LintReport,
  type LintRuleCoverage,
  type LintRuleId,
  type LintScope,
  type LintUnrecognized,
} from "@skillset/schema";

import { diagnoseRenderedOutput } from "./build";
import { inspectWithDetail } from "./lint";
import { observeWorkspace } from "./lint-facts";
import { SkillsetFeatureDiagnosticError, type SkillsetDiagnostic } from "./operation-result";
import { isPathInside } from "./path";
import { targetNames } from "./targets";
import type { BuildGraph, TargetName } from "./types";

/** One message from an existing check, before it has a rule id. */
interface Emitted {
  readonly code: string;
  readonly featureId?: string;
  readonly line?: number;
  readonly message: string;
  readonly outputPath?: string;
  readonly path?: string;
  readonly remediation?: string;
  readonly severity: SkillsetDiagnostic["severity"] | "warn";
  readonly target?: string;
}

const ALLOWED_TOOLS_SUFFIX = "-allowed-tools-unsupported";

/** Codes that checks over the resolved source emit. */
const SOURCE_CHECKS: Readonly<Record<string, LintRuleId>> = {
  "codex-claude-dynamic-context": "skill/dynamic-context-unsupported",
  "hook-invalid-json": "plugin/hook-invalid-json",
  "hook-target-incompatible": "plugin/hook-target-incompatible",
  "prompt-arguments-disabled": "skill/prompt-arguments-disabled",
  "resource-script-not-executable": "skill/resource-script-not-executable",
  "resource-undeclared-link": "skill/resource-undeclared-link",
  "skill-plugin-root-script": "skill/plugin-root-script",
  "skill-tools-invalid": "skill/tools-invalid",
  [ALLOWED_TOOLS_SUFFIX]: "skill/allowed-tools-unsupported",
};

/** Codes that need a render, whether it emits them or fails with them. */
const RENDER_CHECKS: Readonly<Record<string, LintRuleId>> = {
  "bundle-markdown-link-missing": "workspace/bundle-link-missing",
  "codex-agents-override-shadow": "rules/override-shadow",
  "codex-agents-size": "rules/instruction-file-size",
  "codex-code-review-rules-duplicate": "rules/code-review-duplicate",
  "rule-import-size": "rules/import-size",
  "rule-scope-directory-missing": "rules/scope-directory-missing",
  "rule-scope-path-double-prefix": "rules/scope-path-double-prefix",
  "rule-wildcard-scope-no-match": "rules/scope-wildcard-no-match",
  "skill-file-reference-escape": "skill/file-reference-escape",
  "skill-resource-size": "skill/resource-size",
};

/**
 * Lint one resolved workspace: every existing check once, plus the capability
 * rules, from a single render. Like `inspectSkillset`, this takes a loaded
 * graph, so a workspace that cannot load throws in `loadBuildGraph`. A render
 * that fails gives an incomplete report instead.
 */
export async function lintWorkspace(graph: BuildGraph, policy?: LintPolicy): Promise<LintReport> {
  const inspected = await inspectWithDetail(graph);
  const { facts, render } = await observeWorkspace(graph);
  const emitted: Emitted[] = inspected.issues.map(({ issue, ...detail }) => ({ ...issue, ...detail }));
  if (render.state === "observed") emitted.push(...(await diagnoseRenderedOutput(graph, render.value)));

  const findings: LintFinding[] = [];
  const unrecognized: LintUnrecognized[] = [];
  const record = (item: Emitted) => {
    const ruleId = ruleFor(item.code);
    if (ruleId === undefined) unrecognized.push(unrecognizedFrom(item));
    else findings.push(findingFrom(item, ruleId, facts));
  };
  for (const item of emitted) record(item);
  if (render.state === "unavailable" && render.error instanceof SkillsetFeatureDiagnosticError) {
    const { code, featureId, message, path: source } = render.error;
    // An escaping link in a skill body is one mistake, listed once: the source rule
    // finds every one, and the render stops on the first. The render's own words
    // stay in the coverage detail.
    const listed = code === "bundle-markdown-link-missing" &&
      findings.some(({ range, ruleId }) => ruleId === "skill/file-reference-escape" && range?.path === source);
    if (!listed) record({ code, featureId, message, ...(source === undefined ? {} : { path: source }), severity: "error" });
  }

  const capability = runCapabilityRules(facts, policy);
  findings.push(...capability.findings);
  const coverage = [
    ...wrappedCoverage(
      { plugin: graph.plugins.length, skill: inspected.checkedSkills },
      render.state === "unavailable" ? render.reason : undefined
    ),
    ...capability.coverage,
  ].toSorted((left, right) => left.ruleId < right.ruleId ? -1 : 1);
  const count = (severity: LintFinding["severity"]) =>
    [...findings, ...unrecognized].filter((item) => item.severity === severity).length;
  const errors = count("error");
  const rulesIncomplete = coverage.filter(({ state }) => state === "incomplete").length;
  return {
    coverage,
    findings,
    schema: LINT_REPORT_SCHEMA,
    status: rulesIncomplete > 0 ? "incomplete" : errors > 0 ? "blocked" : "passed",
    summary: {
      errors,
      rulesIncomplete,
      rulesRun: coverage.filter(({ state }) => state === "ran").length,
      warnings: count("warning"),
    },
    unrecognized,
  };
}

/** Rules registered in `@skillset/lint` are named `skill-<name>` for the scope they check. */
function registeredRuleId(name: string): LintRuleId | undefined {
  return name.startsWith("skill-") ? `skill/${name.slice("skill-".length)}` : undefined;
}

function ruleFor(code: string): LintRuleId | undefined {
  const mapped = lookup(SOURCE_CHECKS, code) ?? lookup(RENDER_CHECKS, code);
  if (mapped !== undefined) return mapped;
  if (targetNames().some((target) => code === `${target}${ALLOWED_TOOLS_SUFFIX}`)) {
    return SOURCE_CHECKS[ALLOWED_TOOLS_SUFFIX];
  }
  // A registered rule can add its own detail as `rule:detail`.
  const rule = listLintRules().find(({ name }) => code === name || code.startsWith(`${name}:`));
  return rule === undefined ? undefined : registeredRuleId(rule.name);
}

function lookup(checks: Readonly<Record<string, LintRuleId>>, code: string): LintRuleId | undefined {
  return Object.hasOwn(checks, code) ? checks[code] : undefined;
}

function findingFrom(item: Emitted, ruleId: LintRuleId, facts: LintFactSet): LintFinding {
  const { code, featureId, line, message, outputPath, path: source, remediation } = item;
  // Codes about one target start with its name.
  const target: TargetName | undefined = targetNames().find((name) =>
    name === item.target || code.startsWith(`${name}-`)
  );
  return {
    ...(outputPath === undefined ? {} : { artifacts: [outputPath] }),
    code,
    ...(featureId === undefined ? {} : { featureId }),
    message,
    owners: ownersOf(facts, source, outputPath),
    phase: outputPath === undefined ? "source" : "rendered",
    ...(source === undefined ? {} : { range: { ...(line === undefined ? {} : { line }), path: source } }),
    ...(remediation === undefined ? {} : { remediation }),
    ruleId,
    scope: ruleId.split("/")[0] as LintScope,
    severity: severityOf(item),
    ...(target === undefined ? {} : { targets: [target] }),
  };
}

function unrecognizedFrom(item: Emitted): LintUnrecognized {
  const source = item.path ?? item.outputPath;
  return {
    code: item.code,
    ...(item.featureId === undefined ? {} : { featureId: item.featureId }),
    message: item.message,
    ...(source === undefined ? {} : { path: source }),
    severity: severityOf(item),
  };
}

function severityOf({ severity }: Emitted): LintFinding["severity"] {
  return severity === "error" ? "error" : "warning";
}

/** The unit authored at `source`, else the plugin around it, else whoever renders `output`. */
function ownersOf(facts: LintFactSet, source: string | undefined, output: string | undefined): readonly string[] {
  if (source !== undefined) {
    const owner = facts.units.find((unit) => unit.path === source) ??
      facts.units.find((unit) => unit.kind === "plugin" && isPathInside(path.posix.dirname(unit.path), source));
    if (owner !== undefined) return [owner.id];
  }
  return output === undefined
    ? []
    : facts.facts.find(({ artifact }) => artifact?.path === output)?.owners ?? [];
}

function wrappedCoverage(
  subjects: { readonly plugin: number; readonly skill: number },
  renderFailure: string | undefined
): LintRuleCoverage[] {
  const rendered = new Set(Object.values(RENDER_CHECKS));
  const ruleIds = new Set([
    ...Object.values(SOURCE_CHECKS),
    ...rendered,
    ...listLintRules().flatMap(({ name }) => registeredRuleId(name) ?? []),
  ]);
  return [...ruleIds].map((ruleId): LintRuleCoverage => {
    if (renderFailure !== undefined && rendered.has(ruleId)) {
      const skipped = [{ detail: renderFailure, reason: "unavailable" as const, unit: "workspace" }];
      return { ruleId, skipped, state: "incomplete" };
    }
    const idle = (ruleId.startsWith("skill/") && subjects.skill === 0) ||
      (ruleId.startsWith("plugin/") && subjects.plugin === 0);
    return { ruleId, skipped: [], state: idle ? "not-applicable" : "ran" };
  });
}
