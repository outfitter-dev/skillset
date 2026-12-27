/* eslint-disable func-style, no-use-before-define -- Each part of the plan a person reads is built by one function. */
/* eslint-disable unicorn/import-style -- Named path helpers keep the descriptions concise. */

import { dirname, relative } from "node:path";

import type { WorkspaceObservation } from "./lint-facts";
import { compareStrings } from "./path";
import type { RefactorEndpoints } from "./source-refactor-endpoints";
import { skillSelector } from "./source-refactor-endpoints";
import { activationProbeCount, skillViews, type SkillView } from "./source-refactor-observe";
import type {
  SourceRefactorAlternative,
  SourceRefactorContext,
  SourceRefactorEvaluation,
  SourceRefactorPermission,
  SourceRefactorReplay,
  SourceRefactorReplaySkill,
} from "./source-refactor-types";
import { allSkills, display, pluginForSkill, toPosix } from "./source-rename-paths";
import type { BuildGraph, SourceSkill, TargetName } from "./types";

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function refactorRationale(rootPath: string, endpoints: RefactorEndpoints): readonly string[] {
  const companions = endpoints.files.filter(({ role }) => role === "companion").length;
  const playbook = display(rootPath, endpoints.playbookPath);
  const skill = display(rootPath, endpoints.skillDir);
  return [
    endpoints.operation === "fold"
      ? `The body of ${skill}/SKILL.md becomes ${playbook}, which ${endpoints.hostSelector} owns. Its frontmatter means nothing in a reference file, so it is dropped.`
      : `${playbook} becomes the body of ${skill}/SKILL.md. Its frontmatter is the name of the directory and the description given, and nothing else.`,
    ...(companions === 0 ? [] : [
      endpoints.operation === "fold"
        ? `${plural(companions, "companion file")} ${companions === 1 ? "moves" : "move"} under ${display(rootPath, endpoints.companionRoot)}/, so no name can collide with a file of the destination.`
        : `${plural(companions, "companion file")} ${companions === 1 ? "moves" : "move"} from ${display(rootPath, endpoints.companionRoot)}/ to the root of the new skill.`,
    ]),
    "Marked references and structured fields are rewritten by the rename machinery, and a Markdown link that names a moved file is rewritten to follow it. Plain prose is left as written and listed as a task.",
  ];
}

/** The files and skills the contributor replay tools need, in the shape they read. */
export function refactorReplay(
  graph: BuildGraph,
  endpoints: RefactorEndpoints,
  permissions: readonly SourceRefactorPermission[]
): SourceRefactorReplay {
  const hostDir = dirname(endpoints.host.sourcePath);
  const inHost = (path: string) => toPosix(relative(hostDir, path));
  const inSkill = (path: string) => toPosix(relative(endpoints.skillDir, path));
  const moved: SourceRefactorReplaySkill = endpoints.operation === "fold"
    ? { kind: "merged", reference: inHost(endpoints.playbookPath), to: endpoints.host.id }
    : { kind: "split", to: [{ skill: endpoints.host.id }, { skill: endpoints.skillId }] };
  const changed = endpoints.operation === "fold" ? endpoints.skillId : endpoints.host.id;
  const ids = [...new Set(allSkills(graph).map(({ id }) => id))].toSorted(compareStrings);
  return {
    mapping: {
      from: "before",
      requests: {},
      schema: "catalog-route-mapping@1",
      skills: Object.fromEntries(ids.map((id) => [id, id === changed ? moved : { kind: "kept" as const }])),
      to: ["after"],
    },
    permissions,
    references: endpoints.files.map(({ from, to }) =>
      endpoints.operation === "fold" ? { from: inSkill(from), to: inHost(to) } : { from: inHost(from), to: inSkill(to) }
    ),
  };
}

export function refactorEvaluations(
  rootPath: string,
  endpoints: RefactorEndpoints,
  before: WorkspaceObservation
): readonly SourceRefactorEvaluation[] {
  const evaluations: SourceRefactorEvaluation[] = [];
  const hostDir = dirname(endpoints.host.sourcePath);
  const cases = (skill: SourceSkill, selector: string, effect: string, count = skill.evalDeclaration?.cases.length ?? 0) => {
    if (skill.evalDeclaration === undefined || count === 0) return;
    evaluations.push({
      count,
      effect,
      kind: "eval-case",
      path: display(rootPath, `${dirname(skill.sourcePath)}/${skill.evalDeclaration.relativePath}`),
      skill: selector,
    });
  };
  const probes = (selector: string, effect: string) => {
    const count = activationProbeCount(before, selector);
    if (count > 0) evaluations.push({ count, effect, kind: "activation-probe", skill: selector });
  };
  if (endpoints.skill !== undefined) {
    cases(endpoints.skill, endpoints.skillSelector, "belongs to the folded skill, which no longer exists to run it against");
    probes(endpoints.skillSelector, "expects the folded skill, which no menu offers after the fold");
    cases(endpoints.host, endpoints.hostSelector, "runs against a skill that gains a playbook; earlier results no longer describe it");
    probes(endpoints.hostSelector, "expects the destination, whose routing to the playbook a person still has to write");
    return evaluations;
  }
  const movedOut = new Set(endpoints.files.map(({ from }) => toPosix(relative(hostDir, from))));
  const naming = endpoints.host.evalDeclaration?.cases.filter(({ files }) => files.some((file) => movedOut.has(file))).length ?? 0;
  cases(endpoints.host, endpoints.hostSelector, "names a file the plan moves out of the skill", naming);
  cases(endpoints.host, endpoints.hostSelector, "runs against a skill that loses a playbook; earlier results no longer describe it", (endpoints.host.evalDeclaration?.cases.length ?? 0) - naming);
  probes(endpoints.hostSelector, "expects the skill the playbook leaves; requests for the moved content now belong to the new skill");
  return evaluations;
}

/** The selected placement, the choice of doing nothing, and each sibling that could hold the playbook instead. */
export function refactorAlternatives(
  graph: BuildGraph,
  endpoints: RefactorEndpoints,
  before: WorkspaceObservation,
  context: readonly SourceRefactorContext[],
  entry: readonly SkillView[],
  playbookCharacters: (target: TargetName) => number
): readonly SourceRefactorAlternative[] {
  const menu = (views: readonly SkillView[]) => views.map(({ menuCharacters, target }) => `${menuCharacters} on ${target}`).join(", ") || "none rendered";
  const selected: SourceRefactorAlternative = {
    costs: context.length === 0
      ? ["not observed: the change did not compile"]
      : context.map(({ menuCharacters, routeCharacters, target }) =>
          `${target}: menu ${menuCharacters.before} -> ${menuCharacters.after} characters, route ${routeCharacters.before ?? "unreachable"} -> ${routeCharacters.after ?? "unreachable"} characters`
        ),
    placement: display(graph.rootPath, endpoints.operation === "fold" ? endpoints.playbookPath : endpoints.skillDir),
    selected: true,
  };
  if (endpoints.operation === "extract") {
    return [selected, {
      costs: ["no menu text is added", "the content stays behind the host skill's body and has no direct entry"],
      placement: `${display(graph.rootPath, endpoints.playbookPath)} (leave as a playbook)`,
      selected: false,
    }];
  }
  const siblings = allSkills(graph)
    .filter((skill) => skill !== endpoints.skill && skill !== endpoints.host && pluginForSkill(graph, skill) === endpoints.hostPlugin)
    .map((skill): SourceRefactorAlternative => {
      const views = skillViews(graph, before, skillSelector(endpoints.hostPlugin, skill.id));
      return {
        costs: [
          ...views.map(({ bodyCharacters, explicitOnly, target }) =>
            `${target}: route ${bodyCharacters + playbookCharacters(target)} characters${explicitOnly ? ", and only a person can invoke it" : ""}`
          ),
          "not compiled; plan it to see its collateral output",
        ],
        placement: display(graph.rootPath, `${dirname(skill.sourcePath)}/references/${endpoints.skillId}.md`),
        selected: false,
      };
    });
  return [
    selected,
    ...siblings,
    {
      costs: [`menu text stays: ${menu(entry)}`, "every direct entry stays"],
      placement: `${display(graph.rootPath, endpoints.skillDir)} (leave as a skill)`,
      selected: false,
    },
    {
      costs: ["menu text drops to zero where the target supports the limit", "direct invocation stays; auto-selection is lost", "a hand edit of the skill's frontmatter, not planned here"],
      placement: `${display(graph.rootPath, endpoints.skillDir)} (leave as a skill only a person can invoke)`,
      selected: false,
    },
  ];
}
