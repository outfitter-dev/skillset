import path from "node:path";

import { Parser } from "commonmark";
import {
  canRun,
  comparePolicies,
  listLintRules,
  runCapabilityRules,
  summarizePolicy,
  type LintCutoff,
  type LintEvidence,
  type ResolvedLintPolicy,
} from "@skillset/lint";
import {
  LINT_REPORT_SCHEMA,
  type LintDraftFailure,
  type LintFactSet,
  type LintFinding,
  type LintReport,
  type LintRuleCoverage,
  type LintRuleId,
  type LintScope,
  type LintUnrecognized,
} from "@skillset/schema";

import { diagnoseAuthoredScopes, diagnoseRenderedOutput } from "./build";
import { inspectWithDetail } from "./lint";
import { accessOf } from "./lint-access";
import { observeWorkspace, type WorkspaceObservation } from "./lint-facts";
import { collectLosses, LOSS_RULES } from "./lint-losses";
import { selectChanged, unitAt, type LintChanges } from "./lint-selection";
import {
  SkillsetFeatureDiagnosticError,
  sourceWarningDiagnostic,
  type SkillsetDiagnostic,
} from "./operation-result";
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
  "rule-scope-directory-missing": "rules/scope-directory-missing",
  "rule-scope-path-double-prefix": "rules/scope-path-double-prefix",
  "rule-wildcard-scope-no-match": "rules/scope-wildcard-no-match",
  "skill-plugin-root-script": "skill/plugin-root-script",
  "skill-tools-invalid": "skill/tools-invalid",
  "source-warning": "workspace/source-warning",
  [ALLOWED_TOOLS_SUFFIX]: "skill/allowed-tools-unsupported",
};

/**
 * Codes that need a render, whether it emits them or fails with them. A check
 * that also covers files outside skills lists those as `code:featureId`.
 */
const RENDER_CHECKS: Readonly<Record<string, LintRuleId>> = {
  "bundle-markdown-link-missing": "skill/bundle-link-missing",
  "bundle-markdown-link-missing:plugin-agents": "plugin/bundle-link-missing",
  "bundle-markdown-link-missing:plugin-readme": "plugin/bundle-link-missing",
  "codex-agents-override-shadow": "rules/override-shadow",
  "codex-agents-size": "rules/instruction-file-size",
  "codex-code-review-rules-duplicate": "rules/code-review-duplicate",
  "mcp-consumer": "skill/mcp-consumer",
  "mcp-standard": "skill/mcp-standard",
  "rule-import-size": "rules/import-size",
  "skill-file-reference-escape": "skill/file-reference-escape",
  "skill-resource-size": "skill/resource-size",
};

/** Stands in for the render's error, which the report lists once in full. */
const RENDER_FAILED = "the render failed with an error listed in this report";

export interface LintWorkspaceOptions {
  /** What each unit could do before, for a caller that compares two whole workspaces and selects nothing. */
  readonly access?: LintChanges["access"];
  /** Report only on units these changes can affect. The whole workspace is still judged. */
  readonly changes?: LintChanges;
  /** From `loadLintPolicy`. Without one, every rule keeps its default. */
  readonly policy?: ResolvedLintPolicy;
}

/**
 * Lint one resolved workspace: every existing check once, plus the capability
 * rules, from a single render. Like `inspectSkillset`, this takes a loaded
 * graph, so a workspace that cannot load throws in `loadBuildGraph`. A render
 * that fails gives an incomplete report instead.
 */
export async function lintWorkspace(graph: BuildGraph, options: LintWorkspaceOptions = {}): Promise<LintReport> {
  return (await lintWithFacts(graph, options)).report;
}

/** Everything lint reads from one workspace, before any policy judges it. */
export interface LintObservedWorkspace {
  readonly checkedSkills: number;
  readonly emitted: readonly Emitted[];
  readonly observation: WorkspaceObservation;
}

/**
 * Render and measure the workspace once. Two policies can then judge the same
 * facts. A caller that has already observed this graph gives what it observed.
 */
export async function observeForLint(graph: BuildGraph, known?: WorkspaceObservation): Promise<LintObservedWorkspace> {
  const inspected = await inspectWithDetail(graph);
  const observation = known ?? await observeWorkspace(graph);
  const { render } = observation;
  return {
    checkedSkills: inspected.checkedSkills,
    emitted: [
      ...graph.warnings.map(sourceWarningDiagnostic),
      ...inspected.issues.map(({ issue, ...detail }) => ({ ...issue, ...detail })),
      ...(render.state === "observed" ? await diagnoseRenderedOutput(graph, render.value) : diagnoseAuthoredScopes(graph)),
    ],
    observation,
  };
}

/** `lintWorkspace` for a caller that also shows the measurements behind the report. */
export async function lintWithFacts(
  graph: BuildGraph,
  options: LintWorkspaceOptions = {}
): Promise<{ readonly facts: LintFactSet; readonly report: LintReport }> {
  return lintObserved(graph, await observeForLint(graph), options);
}

/** Judge a workspace that `observeForLint` has already read. `renderFailure` is the error the report lists for a failed render. `covered` has the findings the report leaves out, because one of the providers' own rule says the same, and `cutoffs` where each unit that is over a limit would pass. */
export async function lintObserved(
  graph: BuildGraph,
  { checkedSkills, emitted, observation }: LintObservedWorkspace,
  { access, changes, policy }: LintWorkspaceOptions = {}
): Promise<{ readonly covered: readonly LintFinding[]; readonly cutoffs: readonly LintCutoff[]; readonly facts: LintFactSet; readonly renderFailure?: LintDraftFailure; readonly report: LintReport }> {
  const { facts, render } = observation;

  const findings: LintFinding[] = [];
  const unrecognized: LintUnrecognized[] = [];
  const record = (item: Emitted) => {
    const ruleId = ruleFor(item);
    if (ruleId === undefined) unrecognized.push(unrecognizedFrom(item));
    else findings.push(findingFrom(item, ruleId, facts));
  };
  for (const item of emitted) record(item);
  let failed: LintDraftFailure | undefined;
  if (render.state === "unavailable") {
    const failure = renderFailure(render, graph.rootPath);
    if (!findings.some((finding) => isSameEscape(finding, failure))) record(failure);
    const ruleId = ruleFor(failure);
    failed = { ...unrecognizedFrom(failure), ...(ruleId === undefined ? {} : { ruleId }) };
  }

  const capability = runCapabilityRules(facts, policy, await gatherEvidence(graph, observation, changes?.access ?? access, policy));
  // Past the providers' own maximum, the budget has nothing to add.
  const tooLong = new Set(
    findings.filter(({ ruleId }) => ruleId === "skill/description-length").flatMap(({ owners }) => owners)
  );
  const isCovered = ({ owners, ruleId }: LintFinding): boolean => ruleId === "skill/description-budget" && owners.some((owner) => tooLong.has(owner));
  findings.push(...capability.findings.filter((finding) => !isCovered(finding)));
  const coverage = [
    ...wrappedCoverage(
      {
        plugin: graph.plugins.length,
        rules: graph.rules.length + (graph.nativeRootRuleSource === undefined ? 0 : 1),
        skill: checkedSkills,
      },
      render.state === "unavailable",
      graph.root.compile.mcp !== undefined
    ),
    ...capability.coverage.map((entry) => render.state === "observed" ? entry : {
      ...entry,
      skipped: entry.skipped.map((skip) => skip.detail === render.reason ? { ...skip, detail: RENDER_FAILED } : skip),
    }),
  ].toSorted((left, right) => left.ruleId < right.ruleId ? -1 : 1);
  const selected = changes === undefined ? undefined : selectChanged(
    graph,
    facts,
    new Set(render.state === "observed" ? render.value.map((file) => file.path) : []),
    changes,
    policy
  );
  const baseline = changes?.policy;
  const units = selected === undefined ? undefined : new Set(selected.units);
  // A finding without an owner cannot be ruled out, so it always shows.
  const shown = units === undefined
    ? findings
    : findings.filter(({ owners }) => owners.length === 0 || owners.some((owner) => units.has(owner)));
  const errors = countOf([...shown, ...unrecognized], "error");
  const rulesIncomplete = coverage.filter(({ state }) => state === "incomplete").length;
  const incomplete = rulesIncomplete > 0 || (selected?.missingEvidence.length ?? 0) > 0;
  const report: LintReport = {
    coverage,
    findings: shown,
    ...(policy === undefined ? {} : { policy: summarizePolicy(policy, facts.units) }),
    schema: LINT_REPORT_SCHEMA,
    ...(selected === undefined ? {} : {
      selection: {
        ...selected,
        notSelected: {
          errors: countOf(findings, "error") - countOf(shown, "error"),
          units: facts.units.length - selected.units.length,
          warnings: countOf(findings, "warning") - countOf(shown, "warning"),
        },
        ...(baseline === undefined ? {} : {
          policyChanges: baseline.state === "observed"
            ? { state: "observed", value: comparePolicies(baseline.value, policy ?? [], facts.units) }
            : baseline,
        }),
      },
    }),
    status: incomplete ? "incomplete" : errors > 0 ? "blocked" : "passed",
    summary: {
      errors,
      rulesIncomplete,
      rulesRun: coverage.filter(({ state }) => state === "ran").length,
      warnings: countOf([...shown, ...unrecognized], "warning"),
    },
    unrecognized,
  };
  return { covered: capability.findings.filter(isCovered), cutoffs: capability.cutoffs, facts, ...(failed === undefined ? {} : { renderFailure: failed }), report };
}

/** What rules that are off by default read, collected only when the policy can turn one on. */
async function gatherEvidence(
  graph: BuildGraph,
  observation: WorkspaceObservation,
  before: LintChanges["access"] | undefined,
  policy: ResolvedLintPolicy = []
): Promise<LintEvidence> {
  return {
    ...(before === undefined || !canRun(policy, "workspace/grant-widened")
      ? {}
      : { access: { after: accessOf(graph, observation), before } }),
    ...(LOSS_RULES.some((ruleId) => canRun(policy, ruleId))
      ? { losses: await collectLosses(graph, observation) }
      : {}),
  };
}

function countOf(
  items: readonly { readonly severity: LintFinding["severity"] }[],
  severity: LintFinding["severity"]
): number {
  return items.filter((item) => item.severity === severity).length;
}

function renderFailure(
  { error, reason }: { readonly error: unknown; readonly reason: string },
  rootPath: string
): Emitted {
  if (!(error instanceof SkillsetFeatureDiagnosticError)) {
    return {
      code: "render-failed",
      message: withoutPrefix(reason).replaceAll(`${rootPath}${path.sep}`, ""),
      severity: "error",
    };
  }
  const { code, featureId, message, path: source } = error;
  return { code, featureId, message: withoutPrefix(message), ...(source === undefined ? {} : { path: source }), severity: "error" };
}

/** Errors name the program for the terminal, once for each error they wrap. A finding does not. */
export function withoutPrefix(message: string): string {
  return message.replaceAll(/(^|: )(?:skillset: )+/gu, "$1");
}

/**
 * Whether the render stopped on a link that a source rule already lists. The
 * source rule finds every escaping link in a skill body, and the render stops
 * on its first bad one, which can be a different link in the same file.
 */
function isSameEscape({ message, range, ruleId }: LintFinding, failure: Emitted): boolean {
  const link = /^links to (.+), which escapes/u.exec(message)?.[1];
  return ruleId === "skill/file-reference-escape" && range?.path === failure.path &&
    link !== undefined && failure.message.includes(JSON.stringify(parsedDestination(link)));
}

/** The render names links as the Markdown parser reads them, with entities decoded and characters escaped. */
function parsedDestination(link: string): string {
  return new Parser().parse(`[link](<${link}>)`).firstChild?.firstChild?.destination ?? link;
}

/** Rules registered in `@skillset/lint` are named `skill-<name>` for the scope they check. */
function registeredRuleId(name: string): LintRuleId | undefined {
  return name.startsWith("skill-") ? `skill/${name.slice("skill-".length)}` : undefined;
}

function ruleFor({ code, featureId }: Emitted): LintRuleId | undefined {
  const mapped = lookup(SOURCE_CHECKS, code) ?? lookup(RENDER_CHECKS, `${code}:${featureId}`) ?? lookup(RENDER_CHECKS, code);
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

/**
 * The unit authored at `source`, else the skill or plugin around it, else
 * whoever renders `output`. A lock entry names one source for an output that
 * several rules compose, and a problem with that output belongs to them all.
 */
function ownersOf(facts: LintFactSet, source: string | undefined, output: string | undefined): readonly string[] {
  const owner = source === undefined ? undefined : unitAt(facts, source);
  const composers = output === undefined
    ? []
    : facts.facts.find(({ artifact }) => artifact?.path === output)?.owners ?? [];
  return owner === undefined || composers.includes(owner.id) ? composers : [owner.id];
}

/**
 * These checks do not say what they looked at, so `ran` claims only that. A
 * workspace without the kind of source a check reads makes it not applicable.
 */
function wrappedCoverage(
  subjects: Readonly<Record<"plugin" | "rules" | "skill", number>>,
  renderFailed: boolean,
  mcp: boolean
): LintRuleCoverage[] {
  const rendered = new Set(Object.values(RENDER_CHECKS));
  const ruleIds = new Set([
    ...Object.values(SOURCE_CHECKS),
    ...rendered,
    ...listLintRules().flatMap(({ name }) => registeredRuleId(name) ?? []),
  ]);
  return [...ruleIds].map((ruleId): LintRuleCoverage => {
    if (!mcp && (ruleId === "skill/mcp-standard" || ruleId === "skill/mcp-consumer")) {
      return { ruleId, skipped: [], state: "not-applicable" };
    }
    if (renderFailed && rendered.has(ruleId)) {
      const skipped = [{ detail: RENDER_FAILED, reason: "unavailable" as const, unit: "workspace" }];
      return { ruleId, skipped, state: "incomplete" };
    }
    const idle = Object.entries(subjects).some(([scope, count]) => ruleId.startsWith(`${scope}/`) && count === 0);
    return { ruleId, skipped: [], state: idle ? "not-applicable" : "ran" };
  });
}
