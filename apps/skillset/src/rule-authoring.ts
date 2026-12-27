import { previewLintDraft } from "@skillset/core/internal/lint-draft";
import { briefMissingLintFact } from "@skillset/core/internal/lint-fact-brief";
import { listLintFacts } from "@skillset/core/internal/lint-fact-list";
import { previewLintFixes } from "@skillset/core/internal/lint-fix";
import { compareLintRevisions, type LintComparisonRequest } from "@skillset/core/internal/lint-comparison";
import { replayLintDraft, type LintReplayRequest } from "@skillset/core/internal/lint-replay";
import { validateLintSource } from "@skillset/core/internal/lint-validation";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import type {
  LintDraftReport,
  LintFactBrief,
  LintFactBriefRequest,
  LintFactListing,
  LintFixReport,
  LintComparisonReport,
  LintReplayReport,
  LintValidationReport,
  SchemaJsonRecord,
  SkillsetCliDiagnostic,
  SkillsetCliResult,
} from "@skillset/schema";

import { cliFailureResult, CliUsageError, createCliResult } from "./cli-output";
import { printableLine } from "./printable";
import { quoteShellArgument } from "@skillset/core/internal/shell-argument";

/**
 * One step of writing a lint rule. The command line and the local MCP server
 * both turn what they are given into one of these, so they can't differ in
 * what they do or in what they return.
 */
export type RuleAuthoringOperation =
  | { readonly kind: "brief"; readonly request: LintFactBriefRequest }
  | { readonly kind: "check"; readonly path: string }
  | { readonly kind: "facts" }
  | {
      readonly kind: "fix";
      /** The patches to try, each on its own. */
      readonly paths: readonly string[];
    }
  | ({ readonly kind: "compare" } & LintComparisonRequest)
  | ({ readonly kind: "replay" } & LintReplayRequest)
  | {
      /** Write the named rules, when the digest is the one reviewed. A preview when left out. */
      readonly adopt?: { readonly reviewed: string | undefined };
      readonly draftPath: string;
      readonly kind: "trial";
      /** The rules to try. Every rule the draft sets, when empty. */
      readonly rules: readonly string[];
    };

export type RuleAuthoringOutcome =
  | { readonly data: LintDraftReport; readonly kind: "trial" }
  | { readonly data: LintFactBrief; readonly kind: "brief" }
  | { readonly data: LintFactListing; readonly kind: "facts" }
  | { readonly data: LintFixReport; readonly kind: "fix" }
  | { readonly data: LintComparisonReport; readonly kind: "compare" }
  | { readonly data: LintReplayReport; readonly kind: "replay" }
  | { readonly data: LintValidationReport; readonly kind: "check" };

/** The route that names each operation in a result, which is also the command that runs it. */
export const RULE_AUTHORING_COMMANDS = {
  brief: "trial brief",
  check: "trial check",
  facts: "trial facts",
  fix: "trial fix",
  compare: "trial compare",
  replay: "trial replay",
  trial: "trial",
} as const satisfies Record<RuleAuthoringOperation["kind"], string>;

/** Refuse a value that was given and says nothing, before anything is read. Every caller gets the same error. */
function refuseBlank(operation: RuleAuthoringOperation): void {
  const need = (value: string | undefined, what: string) => {
    if (value !== undefined && value.trim() === "") {
      throw new CliUsageError(`skillset: ${RULE_AUTHORING_COMMANDS[operation.kind]} needs ${what}; it was blank`);
    }
  };
  switch (operation.kind) {
    case "brief": return need(operation.request.intent, "what the rule should catch, in your own words");
    case "check": return need(operation.path, "the path of a draft or a package");
    case "facts": return;
    case "fix": {
      if (operation.paths.length === 0) throw new CliUsageError(`skillset: ${RULE_AUTHORING_COMMANDS.fix} needs at least one patch`);
      for (const patch of operation.paths) need(patch, "the path of a patch");
      return;
    }
    case "compare":
      need(operation.before, "a Git revision");
      need(operation.after, "a Git revision");
      return;
    case "replay": {
      need(operation.draftPath, "the path of a draft");
      if (operation.revisions.length + operation.fixtures.length === 0) {
        throw new CliUsageError(`skillset: ${RULE_AUTHORING_COMMANDS.replay} needs at least one revision or fixture`);
      }
      for (const revision of operation.revisions) need(revision, "a Git revision");
      for (const fixture of operation.fixtures) need(fixture, "the path of a fixture");
      return;
    }
    case "trial": {
      need(operation.draftPath, "the path of a draft");
      for (const rule of operation.rules) need(rule, "a rule to adopt, such as skill/body-lines");
      need(operation.adopt?.reviewed, "the digest of the preview you reviewed");
    }
  }
}

/**
 * The command that adopts what a preview shows, for a person to run or to
 * approve. It names the workspace, so it does the same from any directory.
 */
function adoptCommandOf(rootPath: string, { adoption, digest, draft, policy, status }: LintDraftReport): LintDraftReport["adoptCommand"] {
  if (adoption !== undefined || status !== "ready" || policy.changes.length === 0) return undefined;
  const argv = [
    "skillset",
    "trial",
    // A path that starts with a hyphen would be read as an option.
    draft.path.startsWith("-") ? `./${draft.path}` : draft.path,
    "--root",
    rootPath,
    ...draft.rules.flatMap(({ ruleId, selected }) => selected ? ["--adopt", ruleId] : []),
    "--reviewed",
    digest,
    "--yes",
  ];
  return { argv, ...(argv.some((one) => printableLine(one) !== one) ? {} : { shell: argv.map(quoteShellArgument).join(" ") }) };
}

/** Run one operation against the workspace at `rootPath`. Only an adoption writes, and only the policy file. */
export async function runRuleAuthoring(rootPath: string, operation: RuleAuthoringOperation): Promise<RuleAuthoringOutcome> {
  refuseBlank(operation);
  switch (operation.kind) {
    case "brief": return { data: briefMissingLintFact(operation.request), kind: "brief" };
    case "check": return { data: await validateLintSource(rootPath, operation.path), kind: "check" };
    case "facts": return { data: await listLintFacts(await loadBuildGraph(rootPath)), kind: "facts" };
    case "fix": return { data: await previewLintFixes(rootPath, operation.paths), kind: "fix" };
    case "compare": return { data: await compareLintRevisions(rootPath, operation), kind: "compare" };
    case "replay": return { data: await replayLintDraft(rootPath, operation), kind: "replay" };
    case "trial": {
      const { adopt, draftPath, rules } = operation;
      const report = await previewLintDraft(await loadBuildGraph(rootPath), {
        ...(adopt === undefined ? {} : { adopt }),
        draftPath,
        ...(rules.length === 0 ? {} : { rules }),
      });
      const adoptCommand = adoptCommandOf(rootPath, report);
      return { data: { ...report, ...(adoptCommand === undefined ? {} : { adoptCommand }) }, kind: "trial" };
    }
  }
}

/** 0 when the rules can be adopted or were, 2 when the preview is incomplete, and 1 for anything else that stops adoption. */
export function trialExitCode({ adoption, status }: LintDraftReport): number {
  if (adoption !== undefined && adoption.state !== "refused") return 0;
  if (status === "incomplete") return 2;
  return status === "blocked" || adoption !== undefined ? 1 : 0;
}

/** 2 for a result that could not read everything, which must never look like a complete one. */
export function ruleAuthoringExitCode(outcome: RuleAuthoringOutcome): number {
  switch (outcome.kind) {
    case "brief": return 0;
    case "check": return outcome.data.status === "valid" ? 0 : 1;
    case "facts": return outcome.data.status === "complete" ? 0 : 2;
    case "fix": return { blocked: 1, incomplete: 2, ready: 0 }[outcome.data.status];
    case "compare": return outcome.data.status === "complete" ? 0 : 2;
    case "replay": return outcome.data.status === "complete" ? 0 : 2;
    case "trial": return trialExitCode(outcome.data);
  }
}

const error = (code: string, message: string): SkillsetCliDiagnostic => ({ code, message, severity: "error" });

function diagnosticsOf(outcome: RuleAuthoringOutcome): readonly SkillsetCliDiagnostic[] {
  switch (outcome.kind) {
    case "brief": return [];
    case "check": return outcome.data.errors.map(({ file, line, message }) =>
      error("lint.check-invalid", `${file}${line === undefined ? "" : `:${line}`}: ${message}`)
    );
    case "facts": {
      const { facts, renderFailure, status } = outcome.data;
      if (status === "complete") return [];
      const unread = facts.reduce((total, { workspace }) => total + workspace.reduce((sum, { unavailable }) => sum + unavailable, 0), 0);
      return [error(
        "lint.facts-incomplete",
        `${unread.toLocaleString("en-US")} ${unread === 1 ? "value" : "values"} could not be read${renderFailure === undefined ? "" : `, because the workspace could not be rendered: ${renderFailure.message}`}`
      )];
    }
    // A fix that doesn't work is a problem of the request only when no other one does.
    case "fix": return outcome.data.status === "ready" ? [] : outcome.data.candidates.map(({ path, reason, state }) =>
      error(`lint.fix-${state}`, `${path}: ${reason ?? (state === "regression" ? "it adds a problem or makes one worse" : "it removes no problem")}`)
    );
    case "compare": return [outcome.data.before, outcome.data.after].flatMap(({ policy, reason, revision, state }) => [
      ...(state === "loaded" ? [] : [error(`lint.compare-${state}`, `${revision}: ${reason ?? state}`)]),
      ...(policy.state === "unsupported" ? [error("lint.compare-unsupported-policy", `${revision}: ${policy.reason ?? policy.state}`)] : []),
    ]);
    case "replay": return outcome.data.snapshots.flatMap(({ input, reason, state }) => state === "judged" ? [] : [
      error(`lint.replay-${state}`, `${input.kind === "revision" ? input.revision : input.path}: ${reason ?? state}`),
    ]);
    case "trial": {
      const { adoption, blocked } = outcome.data;
      return (adoption?.state === "refused" ? adoption.refusals : blocked).map(({ code, message }) => error(`lint.draft-${code}`, message));
    }
  }
}

/**
 * The one result that every caller gets for an operation: the document that
 * `--json` prints, and the structured content of the MCP tool.
 */
export function ruleAuthoringResult(outcome: RuleAuthoringOutcome): SkillsetCliResult {
  return createCliResult({
    command: RULE_AUTHORING_COMMANDS[outcome.kind],
    data: outcome.data as unknown as SchemaJsonRecord,
    diagnostics: diagnosticsOf(outcome),
    exitCode: ruleAuthoringExitCode(outcome),
    kind: outcome.kind !== "trial" ? "data" : outcome.data.adoption?.state === "adopted" ? "mutation" : "plan",
  });
}

/** Run an operation and give its result, or the result that `--json` prints when the operation stops with an error. */
export async function ruleAuthoringResultFor(rootPath: string, operation: RuleAuthoringOperation): Promise<SkillsetCliResult> {
  try {
    return ruleAuthoringResult(await runRuleAuthoring(rootPath, operation));
  } catch (failure) {
    return cliFailureResult(RULE_AUTHORING_COMMANDS[operation.kind], failure);
  }
}

/** `skill/codeBlockCount` as the subject and the name that a brief asks for. */
export function parseFactId(id: string): Pick<LintFactBriefRequest, "name" | "subject"> {
  const [subject, name, ...rest] = id.split("/");
  if (subject === undefined || subject === "" || name === undefined || name === "" || rest.length > 0) {
    throw new CliUsageError(`skillset: name the fact as <subject>/<name>, such as skill/codeBlockCount; received ${JSON.stringify(id)}`);
  }
  return { name, subject };
}
