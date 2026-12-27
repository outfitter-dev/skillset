import type { LintFixCandidate, LintFixProblem, LintFixReport } from "@skillset/schema";

import { printable } from "./printable";
import { createTerminalRenderer, type TerminalRenderer, type TerminalRenderOptions } from "./terminal-renderer";

const count = (value: number, noun: string): string => `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;

const STATE = {
  "does-not-render": "does not render",
  incomplete: "incomplete",
  "no-effect": "no effect",
  regression: "REGRESSION",
  unusable: "unusable",
  works: "works",
} as const satisfies Record<LintFixCandidate["state"], string>;

const describe = (problem: LintFixProblem): string =>
  `${problem.severity} ${"ruleId" in problem ? problem.ruleId : problem.code}${placeOf(problem)}: ${problem.message}`;

const placeOf = (problem: LintFixProblem): string => {
  const at = "ruleId" in problem ? problem.range?.path : problem.path;
  return at === undefined ? "" : ` ${at}`;
};

function renderCandidate(renderer: TerminalRenderer, { comparison, files, path, reason, state }: LintFixCandidate): string {
  const list = (label: string, problems: readonly LintFixProblem[]) => problems.map((problem) => renderer.wrap(`${label} ${describe(problem)}`, 2));
  return [
    `${renderer.bold(path)}: ${STATE[state]}`,
    ...files.map((file) => renderer.wrap(`${file.change} ${file.path}`, 2)),
    ...(reason === undefined ? [] : [renderer.wrap(`why: ${reason}`, 2)]),
    ...(comparison === undefined ? [] : [
      ...list("removes", comparison.removed),
      ...list("adds", comparison.added),
      ...list("now reports", comparison.revealed),
      ...comparison.changed.flatMap(({ after, before, worse }) => [
        renderer.wrap(`${worse ? "makes worse" : "changes"} ${describe(before)}`, 2),
        renderer.wrap(`now ${after.severity}: ${after.message}`, 4),
      ]),
    ]),
  ].join("\n");
}

/** Each suggested fix with what it changes in the lint report, and which ones are valid. */
export function renderFixes(given: LintFixReport, options: TerminalRenderOptions = {}): string {
  const renderer = createTerminalRenderer(options);
  const { baseline, candidates, status, works } = printable(given);
  return [
    `${renderer.bold("lint status")} ${baseline.status} now, with ${count(baseline.findings, "finding")}`,
    ...candidates.map((candidate) => renderCandidate(renderer, candidate)),
    renderer.wrap(
      status === "ready"
        ? `skillset: ${works.join(", ")} ${works.length === 1 ? "works" : "work"}; nothing was written, so apply the one you choose yourself`
        : status === "incomplete"
          ? "skillset: incomplete; no fix is known to work, because a rule could not judge everything"
          : "skillset: no fix here works; nothing was written"
    ),
  ].join("\n\n");
}
