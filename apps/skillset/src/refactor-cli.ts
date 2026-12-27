import { applySourceRefactor, planSourceRefactor } from "@skillset/core";
import type { SourceRefactorLintProblem, SourceRefactorPlan, SourceRefactorReport } from "@skillset/core";
import type { SkillsetCliChange, SkillsetCliDiagnostic } from "@skillset/schema";

import { printCliJsonData } from "./cli-output";
import { printableLine } from "./printable";
import { quoteShellArgument } from "@skillset/core/internal/shell-argument";

export interface RefactorCommandRequest {
  readonly description?: string;
  readonly from: string;
  readonly jsonOutput: boolean;
  readonly operation: "extract" | "fold";
  readonly reviewed?: string;
  /** Whether `--root` was given, so the printed write command names the same workspace. */
  readonly rootGiven?: boolean;
  readonly rootPath: string;
  readonly to: string;
  readonly yes: boolean;
}

export interface RefactorCommandContext {
  readonly write?: (value: string) => void;
}

/** The plan without file contents: paths and kinds are what a reader of the result needs. */
const publicPlan = ({ readOnlyInputs, ...plan }: SourceRefactorPlan) => ({
  ...plan,
  generatedOperations: plan.generatedOperations.map(({ kind, path }) => ({ kind, path })),
  operations: plan.operations.map((operation) =>
    operation.kind === "move" || operation.kind === "copy"
      ? { from: operation.from, kind: operation.kind, to: operation.to }
      : { kind: operation.kind, path: operation.path }
  ),
  readOnlyInputs: readOnlyInputs.map(({ path }) => path),
});

const changesOf = (plan: SourceRefactorPlan, state: SkillsetCliChange["state"]): readonly SkillsetCliChange[] => [
  ...plan.mapping.map(({ from, to }) => ({ action: "move" as const, path: to, reason: `from ${from}`, state })),
  ...plan.generatedOperations.map(({ kind, path }) => ({ action: kind, path, reason: "generated output", state })),
];

const section = (title: string, lines: readonly string[]): readonly string[] =>
  lines.length === 0 ? [] : [`  ${title}:`, ...lines.map((line) => `    ${printableLine(line)}`)];

/** A path that starts with a hyphen would be read as an option. */
const pathArgument = (path: string): string => (path.startsWith("-") ? `./${path}` : path);

/** The arguments that write `digest`, one per element, exactly as a program must pass them. */
export const applyArgv = ({ description, from, operation, rootGiven, rootPath, to }: RefactorCommandRequest, digest: string): readonly string[] => [
  "skillset", "refactor", operation, pathArgument(from), pathArgument(to),
  ...(description === undefined ? [] : [`--description=${description}`]),
  ...(rootGiven === true ? ["--root", rootPath] : []),
  "--reviewed", digest, "--yes",
];

/** How to write the plan: a line for a POSIX shell, or the arguments as a JSON array where a line could not carry them. */
function applyInstruction(request: RefactorCommandRequest, digest: string): string {
  const argv = applyArgv(request, digest);
  return argv.some((one) => printableLine(one) !== one)
    ? `these arguments, written as a JSON array because one of them cannot be printed on a shell line: ${JSON.stringify(argv)}`
    : argv.map(quoteShellArgument).join(" ");
}

const yesNo = (value: boolean | null): string => (value === null ? "not rendered" : value ? "yes" : "no");
const characters = (value: number | null): string => (value === null ? "unreachable" : String(value));

function permissionLine({ explicitOnly, gainedGrants, lostDenials, missingGrants, reach, target }: SourceRefactorPlan["permissions"][number]): string {
  const facts = [
    reach === "kept" ? undefined : reach === "lost" ? "the moved text is no longer rendered here" : "the moved text is newly rendered here",
    `only a person can invoke it ${yesNo(explicitOnly.before)} -> ${yesNo(explicitOnly.after)}`,
    missingGrants.length === 0 ? undefined : `grants the new home lacks: ${missingGrants.join(", ")}`,
    gainedGrants.length === 0 ? undefined : `grants the new home adds: ${gainedGrants.join(", ")}`,
    lostDenials.length === 0 ? undefined : `denials the new home lacks: ${lostDenials.join(", ")}`,
  ];
  return `${target}: ${facts.filter((fact) => fact !== undefined).join("; ")}`;
}

/** What was compared, by who reads the output. A pair that differs is under refused, and one that could not be formed is a task. */
function comparedLines({ renderedComparisons }: SourceRefactorPlan): readonly string[] {
  const files = new Map<string, Set<string>>();
  for (const { from, targets } of renderedComparisons) files.set(targets, (files.get(targets) ?? new Set()).add(from));
  return [...files].map(([targets, moved]) => `${targets}: ${moved.size} moved file(s)`);
}

const problemLine = (problem: SourceRefactorLintProblem): string => {
  const [name, path] = "ruleId" in problem ? [problem.ruleId, problem.range?.path ?? problem.artifacts?.[0]] : [problem.code, problem.path];
  return `${problem.severity} ${name}${path === undefined ? "" : ` in ${path}`}: ${problem.message}`;
};

const targetsLabel = (problem: SourceRefactorLintProblem): string =>
  "ruleId" in problem && problem.targets !== undefined ? ` (${problem.targets.join(", ")})` : "";

function lintLines({ lint }: SourceRefactorPlan): readonly string[] {
  if (lint.state === "unavailable") return [`not compared: ${lint.reason}`];
  // One rule can be on both lists for one file. The targets then tell the two lines apart.
  const place = (problem: SourceRefactorLintProblem) => JSON.stringify("ruleId" in problem ? [problem.ruleId, problem.range?.path] : [problem.code, problem.path]);
  const oneSided = (problem: SourceRefactorLintProblem, others: readonly SourceRefactorLintProblem[]) =>
    `${problemLine(problem)}${others.some((other) => place(other) === place(problem)) ? targetsLabel(problem) : ""}`;
  const lines = [
    ...lint.added.map((problem) => `added: ${oneSided(problem, lint.removed)}`),
    ...lint.changed.map(({ after, before }) => {
      const [now, earlier] = [after, before].map(targetsLabel);
      const [nowOn, earlierOn] = now === earlier ? ["", ""] : [now, earlier];
      return `changed: ${problemLine(after)}${nowOn}; before: ${before.severity}: ${before.message}${earlierOn}`;
    }),
    ...lint.removed.map((problem) => `removed: ${oneSided(problem, lint.added)}`),
  ];
  return [
    ...(lines.length === 0 ? ["no finding is added, changed or removed"] : lines),
    ...(lint.incomplete.length === 0 ? [] : [`some findings can be missing, because these rules could not judge everything: ${lint.incomplete.join(", ")}`]),
  ];
}

function renderPlan(request: RefactorCommandRequest, plan: SourceRefactorPlan, written: readonly string[] | undefined): string {
  const would = written === undefined ? "would" : "did";
  const lines = [
    `skillset: refactor ${plan.operation} ${plan.from} -> ${plan.to}`,
    ...section("mapping", plan.mapping.map(({ from, role, to }) => `${would} move ${role}: ${from} -> ${to}`)),
    ...section("rationale", plan.rationale),
    ...section("links rewritten", plan.linkRewrites.map(({ from, path, to }) => `${path}: ${from} -> ${to}`)),
    ...section("generated output", [
      ...plan.collateral.added.map((path) => `${would} add: ${path}`),
      ...plan.collateral.changed.map((path) => `${would} change: ${path}`),
      ...plan.collateral.removed.map((path) => `${would} remove: ${path}`),
    ]),
    ...section("evaluations", plan.evaluations.map(({ count, effect, kind, path, skill }) =>
      `${count} ${kind === "eval-case" ? "eval case(s)" : "activation probe(s)"} of ${skill}${path === undefined ? "" : ` in ${path}`}: ${effect}`
    )),
    ...section("direct entries lost", plan.directEntryLosses.map(({ loss, skill, target }) =>
      `${target}: ${skill} can no longer be ${loss === "auto-selection" ? "chosen by a model from the menu" : "invoked by name"}`
    )),
    ...(plan.observed ? [] : plan.state === "applied" ? [] : section("context and permissions", [
      "not observed: the change did not compile, so no number or grant is reported for it",
    ])),
    ...section("context, in characters as lint facts count them", plan.context.map(({ menuCharacters, routeCharacters, target }) =>
      `${target}: menu ${menuCharacters.before} -> ${menuCharacters.after}; text loaded to reach the moved content ${characters(routeCharacters.before)} -> ${characters(routeCharacters.after)}`
    )),
    ...section("permissions", plan.permissions.map(permissionLine)),
    ...section("other placements", plan.alternatives.filter(({ selected }) => !selected).map(({ costs, placement }) => `${placement}: ${costs.join("; ")}`)),
    ...(plan.isolation === undefined ? [] : section("isolated compile", [
      ...plan.isolation.states.map(({ digest, files, skills, state }) => `${state}: ${skills.length} skill(s), ${files} file(s), ${digest}`),
      `rebuild identical: ${plan.isolation.rebuildIdentical ? "yes" : "no"} (this proves reproduction only, not behavior)`,
    ])),
    ...section("rendered text compared before and after", comparedLines(plan)),
    ...(plan.state === "applied" ? [] : section("lint findings, before and after", lintLines(plan))),
    ...section("tasks for a person", plan.tasks),
    ...section("refused", plan.refusals.map(({ code, message }) => `${code}: ${message}`)),
    `  plan: ${plan.digest}`,
  ];
  if (plan.state === "applied") lines.push("skillset: nothing to do; the source is absent or holds no file, and the destination exists");
  else if (written !== undefined) lines.push(`skillset: wrote ${written.length} workspace path${written.length === 1 ? "" : "s"}`);
  else if (plan.state === "refused") lines.push("skillset: this plan cannot be written; clear what it lists under refused and plan again");
  else lines.push(`skillset: preview only; to write this plan run ${applyInstruction(request, plan.digest)}`);
  return `${lines.join("\n")}\n`;
}

const isReport = (plan: SourceRefactorPlan | SourceRefactorReport): plan is SourceRefactorReport => "applied" in plan;

/** Preview a fold or an extract, or write the plan whose digest `--reviewed` gives. A preview writes nothing. */
export const runRefactorCommand = async (
  request: RefactorCommandRequest,
  context: RefactorCommandContext = {}
): Promise<void> => {
  const { description, from, operation, rootPath, to } = request;
  const planRequest = { ...(description === undefined ? {} : { description }), from, operation, rootPath, to };
  const plan: SourceRefactorPlan | SourceRefactorReport = request.yes && request.reviewed !== undefined
    ? await applySourceRefactor({ ...planRequest, reviewed: request.reviewed })
    : await planSourceRefactor(planRequest);
  const written = isReport(plan) ? plan.writtenPaths : undefined;
  const exitCode = plan.state === "refused" ? 1 : 0;
  if (request.jsonOutput) {
    const diagnostics: readonly SkillsetCliDiagnostic[] = plan.refusals.map(({ code, message }) => ({ code: `refactor.${code}`, message, severity: "error" }));
    printCliJsonData(
      "refactor",
      { plan: publicPlan(plan), state: written === undefined || plan.state === "applied" ? plan.state : "written", writes: written ?? [] },
      exitCode,
      written === undefined ? "plan" : "mutation",
      diagnostics,
      changesOf(plan, written === undefined ? (plan.state === "refused" ? "refused" : "planned") : "written")
    );
    return;
  }
  (context.write ?? process.stdout.write.bind(process.stdout))(renderPlan(request, plan, written));
  if (exitCode !== 0) process.exitCode = exitCode;
};
