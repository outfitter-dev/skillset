import { applySourceRefactor, planSourceRefactor } from "@skillset/core";
import type { SourceRefactorPlan, SourceRefactorReport } from "@skillset/core";
import type { SkillsetCliChange, SkillsetCliDiagnostic } from "@skillset/schema";

import { printCliJsonData } from "./cli-output";
import { printableLine } from "./printable";

export interface RefactorCommandRequest {
  readonly description?: string;
  readonly from: string;
  readonly jsonOutput: boolean;
  readonly operation: "extract" | "fold";
  readonly reviewed?: string;
  readonly rootPath: string;
  readonly to: string;
  readonly yes: boolean;
}

export interface RefactorCommandContext {
  readonly write?: (value: string) => void;
}

/** The plan without file contents: paths and kinds are what a reader of the result needs. */
const publicPlan = (plan: SourceRefactorPlan) => ({
  ...plan,
  generatedOperations: plan.generatedOperations.map(({ kind, path }) => ({ kind, path })),
  operations: plan.operations.map((operation) =>
    operation.kind === "move" || operation.kind === "copy"
      ? { from: operation.from, kind: operation.kind, to: operation.to }
      : { kind: operation.kind, path: operation.path }
  ),
});

const changesOf = (plan: SourceRefactorPlan, state: SkillsetCliChange["state"]): readonly SkillsetCliChange[] => [
  ...plan.mapping.map(({ from, to }) => ({ action: "move" as const, path: to, reason: `from ${from}`, state })),
  ...plan.generatedOperations.map(({ kind, path }) => ({ action: kind, path, reason: "generated output", state })),
];

const section = (title: string, lines: readonly string[]): readonly string[] =>
  lines.length === 0 ? [] : [`  ${title}:`, ...lines.map((line) => `    ${printableLine(line)}`)];

const applyCommand = ({ description, from, operation, to }: RefactorCommandRequest, digest: string): string =>
  `skillset refactor ${operation} ${from} ${to}${description === undefined ? "" : ` --description ${JSON.stringify(description)}`} --reviewed ${digest} --yes`;

function renderPlan(request: RefactorCommandRequest, plan: SourceRefactorPlan, written: readonly string[] | undefined): string {
  const would = written === undefined ? "would" : "did";
  const lines = [
    `skillset: refactor ${plan.operation} ${plan.from} -> ${plan.to}`,
    ...section("mapping", plan.mapping.map(({ from, role, to }) => `${would} move ${role}: ${from} -> ${to}`)),
    ...section("rationale", plan.rationale),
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
    ...section("context, in characters as lint facts count them", plan.context.map(({ menuCharacters, routeCharacters, target }) =>
      `${target}: menu ${menuCharacters.before} -> ${menuCharacters.after}; text loaded to reach the moved content ${routeCharacters.before} -> ${routeCharacters.after}`
    )),
    ...section("permissions", plan.permissions.map(({ explicitOnly, missingGrants, target }) =>
      `${target}: only a person can invoke it ${explicitOnly.before ? "yes" : "no"} -> ${explicitOnly.after ? "yes" : "no"}; grants the new home lacks: ${missingGrants.join(", ") || "none"}`
    )),
    ...section("other placements", plan.alternatives.filter(({ selected }) => !selected).map(({ costs, placement }) => `${placement}: ${costs.join("; ")}`)),
    ...(plan.isolation === undefined ? [] : section("isolated compile", [
      ...plan.isolation.states.map(({ digest, files, skills, state }) => `${state}: ${skills.length} skill(s), ${files} file(s), ${digest}`),
      `rebuild identical: ${plan.isolation.rebuildIdentical ? "yes" : "no"} (this proves reproduction only, not behavior)`,
    ])),
    ...section("tasks for a person", plan.tasks),
    ...section("refused", plan.refusals.map(({ code, message }) => `${code}: ${message}`)),
    `  plan: ${plan.digest}`,
  ];
  if (plan.state === "applied") lines.push("skillset: nothing to do; the source is absent and the destination exists");
  else if (written !== undefined) lines.push(`skillset: wrote ${written.length} workspace path${written.length === 1 ? "" : "s"}`);
  else if (plan.state === "refused") lines.push("skillset: this plan cannot be written; clear what it lists under refused and plan again");
  else lines.push(`skillset: preview only; to write this plan run ${applyCommand(request, plan.digest)}`);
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
