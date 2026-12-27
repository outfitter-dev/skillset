import {
  CatalogRouteError,
  compareText,
  menuCharacters,
  offeredSkills,
  REPORT_SCHEMA,
  type Judge,
  type Menu,
  type RequestOrigin,
  type RouteRequest,
  type SkillChoice,
} from "./contract";
import { lexicalJudge } from "./judges";
import { isNewlyHidden, isNewlyOffered } from "./exposure";
import { staticHandoffs, unavailable } from "./handoffs";
import { destinationOf, type Destination, type ResolvedMenu } from "./mapping";
import { expectedContent, measure } from "./measures";
import { resolveMenus } from "./menus";
import { recordedJudges } from "./recorded";
import {
  SIMULATION_STATEMENT,
  wanted,
  type Agreement,
  type CompareInput,
  type JudgeReport,
  type LoadedContent,
  type MenuReport,
  type ReferenceOutcome,
  type Report,
  type Row,
  type SelectionOutcome,
} from "./report";

export type * from "./report";

const ORIGINS: readonly RequestOrigin[] = ["shared", "near-miss"];

function selectionOutcome(menu: Menu, expected: Destination, choice: SkillChoice | undefined): SelectionOutcome {
  const expect = wanted(expected);
  if (choice === undefined) return "missing";
  if (choice.kind === "unknown") return "unknown";
  if (choice.kind === "none") {
    if (isNewlyHidden(expected)) return "newly-hidden";
    if (isNewlyOffered(expected)) return "newly-offered";
    return expect.kind === "none" ? "match" : "wrong";
  }
  const skill = menu.skills.find(({ id }) => id === choice.skill);
  if (skill === undefined) return "not-in-menu";
  if (skill.explicitOnly) return "explicit-only";
  if (expect.kind !== "skill" || expect.skill !== choice.skill) return "wrong";
  return isNewlyOffered(expected) ? "newly-offered" : "match";
}

function judge(menu: Menu, request: RouteRequest, expected: Destination, by: Judge, knownIds: ReadonlySet<string>): Row {
  const expect = wanted(expected);
  const asked = { id: request.id, prompt: request.prompt };
  const first = by.skill(asked, offeredSkills(menu).map(({ description, id }) => ({ description, id })));
  const choice = first?.choice;
  const selection = selectionOutcome(menu, expected, choice);
  // Only an offered skill can be opened. Naming one that only a person can invoke loads nothing.
  const opened = choice?.kind === "skill" ? offeredSkills(menu).find(({ id }) => id === choice.skill) : undefined;
  const second = opened === undefined
    ? undefined
    : by.reference(asked, opened.id, opened.references.map(({ cue, path }) => ({ cue, path })));
  const referenceChoice = second?.choice;
  const file = referenceChoice?.kind === "reference" ? opened?.references.find(({ path }) => path === referenceChoice.path) : undefined;

  let reference: ReferenceOutcome = "not-required";
  if (expect.kind === "skill" && expect.reference !== undefined) {
    if (opened?.id !== expect.skill) reference = "blocked";
    else if (referenceChoice === undefined) reference = "missing";
    else if (referenceChoice.kind === "unknown") reference = "unknown";
    else if (referenceChoice.kind === "none") reference = "skipped";
    else if (file === undefined) reference = "not-in-skill";
    else reference = file.path === expect.reference ? "reached" : "wrong";
  }

  const settled = choice?.kind === "none" || selection === "explicit-only";
  const content: LoadedContent = {
    entryBodyCharacters: settled ? 0 : (opened?.bodyCharacters ?? null),
    referenceCharacters: settled || referenceChoice?.kind === "none" ? 0 : (file?.characters ?? null),
  };
  return {
    choice,
    content,
    expected,
    ...(first?.note === undefined ? {} : { note: first.note }),
    origin: request.origin,
    reference,
    referenceChoice,
    ...(second?.note === undefined ? {} : { referenceNote: second.note }),
    referenceTies: second?.ties ?? [],
    request: request.id,
    selection,
    ties: first?.ties ?? [],
    unavailableHandoffs: unavailable(menu, knownIds, [...(opened?.namedIds ?? []), ...(file?.namedIds ?? [])]),
  };
}

function sameChoice(left: SkillChoice, right: SkillChoice): boolean {
  return left.kind === "skill" && right.kind === "skill" ? left.skill === right.skill : left.kind === right.kind;
}

function agreement(judges: readonly JudgeReport[]): Agreement[] {
  return judges.flatMap((left, index) =>
    judges.slice(index + 1).flatMap((right) =>
      ORIGINS.map((group): Agreement => {
        const pairs = left.rows
          .filter((row) => row.origin === group)
          .map((row) => [row.choice, right.rows.find(({ request }) => request === row.request)?.choice] as const);
        const settled = pairs.flatMap(([a, b]) => (a === undefined || b === undefined || a.kind === "unknown" || b.kind === "unknown" ? [] : [sameChoice(a, b)]));
        const same = settled.filter(Boolean).length;
        return { different: settled.length - same, group, incomparable: pairs.length - settled.length, judges: [left.judge, right.judge], same };
      })
    )
  );
}

/**
 * Compare menus on one set of requests. The lexical judge always runs, and each
 * recorded choices file adds a judge for the menu whose packet it answers.
 */
export function compareMenus(input: CompareInput): Report {
  const knownIds = new Set([...input.menus.flatMap(({ skills }) => skills.map(({ id }) => id)), ...input.mappings.flatMap(({ skills }) => Object.keys(skills))]);
  const resolved = resolveMenus(input);
  const recorded = recordedJudges(resolved, input.requests, input.choices ?? []);
  const inGroup = (group: RequestOrigin) => input.requests.filter(({ origin }) => origin === group);

  const requestsThat = (destinations: ResolvedMenu, changed: (destination: Destination) => boolean) =>
    input.requests.map(({ id }) => id).filter((id) => changed(destinationOf(destinations, id)));

  const menus = resolved.map(({ menu, resolved: destinations }): MenuReport => {
    const judges = [lexicalJudge, ...(recorded.get(menu.id) ?? [])].map((by): JudgeReport => {
      const rows = input.requests.map((request) => judge(menu, request, destinationOf(destinations, request.id), by, knownIds));
      const of = (group: RequestOrigin) => measure(menu, rows.filter((row) => row.origin === group));
      return { groups: { "near-miss": of("near-miss"), shared: of("shared") }, judge: by.id, kind: by.kind, rows };
    });
    const twice = judges.find((entry, index) => judges.findIndex((other) => other.judge === entry.judge) !== index);
    if (twice !== undefined) throw new CatalogRouteError(`catalog-routes: two choices files for menu \`${menu.id}\` come from \`${twice.judge}\``);
    return {
      agreement: agreement(judges),
      droppedFiles: destinations.droppedFiles,
      expectedContent: {
        "near-miss": expectedContent(menu, inGroup("near-miss"), destinations),
        shared: expectedContent(menu, inGroup("shared"), destinations),
      },
      handoffs: staticHandoffs(menu, knownIds),
      id: menu.id,
      judges,
      kind: menu.kind,
      label: menu.label,
      newlyHidden: { requests: requestsThat(destinations, isNewlyHidden), skills: destinations.newlyHidden },
      newlyOffered: { requests: requestsThat(destinations, isNewlyOffered), skills: destinations.newlyOffered },
      size: {
        explicitOnly: menu.skills.filter(({ explicitOnly }) => explicitOnly).map(({ id }) => id).sort(compareText),
        menuCharacters: menuCharacters(menu),
        offered: offeredSkills(menu).length,
        skills: menu.skills.length,
      },
      ...(menu.source === undefined ? {} : { source: menu.source }),
      unmappedSkills: destinations.unmappedSkills,
    };
  });

  return {
    baseline: input.baseline,
    inputs: input.inputs,
    menus,
    requests: { "near-miss": inGroup("near-miss").length, shared: inGroup("shared").length },
    schema: REPORT_SCHEMA,
    simulation: { agentActivated: false, mode: "offline", providerTrials: 0, statement: SIMULATION_STATEMENT },
  };
}
