/* eslint-disable func-style -- One builder lists the work a plan leaves to a person. */
/* eslint-disable unicorn/import-style -- Named path helpers keep the task text concise. */

import { dirname, relative } from "node:path";

import type { RefactorEndpoints } from "./source-refactor-endpoints";
import type { SourceRefactorEvaluation } from "./source-refactor-types";
import { display, toPosix } from "./source-rename-paths";

export interface RefactorTaskInputs {
  /** The folded skill's description, which the fold removes from every menu. */
  readonly description: string | undefined;
  readonly endpoints: RefactorEndpoints;
  readonly evaluations: readonly SourceRefactorEvaluation[];
  /** Where the ledger keeps release history for the folded skill's selector. */
  readonly history: string | undefined;
  readonly rootPath: string;
}

const RECORD = "record the change: `skillset check --ci` names each uncovered scope and prints the command for it";

/** Work only a person can do, because it needs intent the source does not state. */
export function refactorTasks({ description, endpoints, evaluations, history, rootPath }: RefactorTaskInputs): readonly string[] {
  const host = display(rootPath, endpoints.host.sourcePath);
  const playbook = toPosix(relative(dirname(endpoints.host.sourcePath), endpoints.playbookPath));
  if (endpoints.operation === "extract") {
    return [
      `remove or rewrite any text in ${host} that sends a reader to ${playbook}; the plan does not edit prose`,
      `add tool grants, invocation limits and any other frontmatter to ${display(rootPath, endpoints.skillDir)}/SKILL.md by hand; the plan writes only a name and the description given`,
      RECORD,
    ];
  }
  const probes = evaluations.filter(({ kind, skill }) => kind === "activation-probe" && skill === endpoints.skillSelector);
  return [
    `add text to ${host} that says when to read ${playbook}; nothing points a reader at the playbook until then${description === undefined ? "" : `. The description the fold removes was: ${JSON.stringify(description)}`}`,
    `decide whether the description in ${host} should name what the folded skill handled; a request that chose ${endpoints.skillSelector} can now only arrive through ${endpoints.hostSelector}`,
    ...probes.map(({ count }) => `repoint or retire ${count} activation probe(s) that expect ${endpoints.skillSelector}`),
    history === undefined
      ? `the name is given up: recording this fold as a change and releasing that entry gives ${endpoints.skillSelector} release history, and an extract to a name with release history is refused, so a later extract needs a new name`
      : `the name is given up: ${endpoints.skillSelector} has release history in ${history}, and an extract to a name with release history is refused, so a later extract needs a new name`,
    RECORD,
  ];
}
