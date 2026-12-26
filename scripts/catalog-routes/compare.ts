import {
  CatalogRouteError,
  compareText,
  menuCharacters,
  offeredSkills,
  REPORT_SCHEMA,
  type Expectation,
  type Judge,
  type Menu,
  type RequestOrigin,
  type RouteRequest,
  type SkillChoice,
} from "./contract";
import { lexicalJudge } from "./judges";
import { resolveDestinations, type Destination, type ResolvedMenu } from "./mapping";
import { recordedJudges } from "./packet";
import {
  SIMULATION_STATEMENT,
  type Agreement,
  type CompareInput,
  type ExpectedContent,
  type JudgeReport,
  type LoadedContent,
  type Measures,
  type MenuReport,
  type ReferenceOutcome,
  type Report,
  type Row,
  type SelectionOutcome,
} from "./report";

export type * from "./report";

const ORIGINS: readonly RequestOrigin[] = ["shared", "near-miss"];

/** What implicit routing should choose: a skill only a person can invoke is never the answer. */
function wanted({ expect, explicitOnly }: Destination): Expectation {
  return explicitOnly ? { kind: "none" } : expect;
}

function selectionOutcome(menu: Menu, expect: Expectation, choice: SkillChoice | undefined): SelectionOutcome {
  if (choice === undefined) return "missing";
  if (choice.kind === "unknown") return "unknown";
  if (choice.kind === "none") return expect.kind === "none" ? "match" : "wrong";
  const skill = menu.skills.find(({ id }) => id === choice.skill);
  if (skill === undefined) return "not-in-menu";
  if (skill.explicitOnly) return "explicit-only";
  return expect.kind === "skill" && expect.skill === choice.skill ? "match" : "wrong";
}

function judge(menu: Menu, request: RouteRequest, expected: Destination, by: Judge, knownIds: ReadonlySet<string>): Row {
  const expect = wanted(expected);
  const asked = { id: request.id, prompt: request.prompt };
  const first = by.skill(asked, offeredSkills(menu).map(({ description, id }) => ({ description, id })));
  const choice = first?.choice;
  const selection = selectionOutcome(menu, expect, choice);
  const opened = choice?.kind === "skill" ? menu.skills.find(({ id }) => id === choice.skill) : undefined;
  const second = opened === undefined
    ? undefined
    : by.reference(asked, opened.id, opened.references.map(({ cue, path }) => ({ cue, path })));
  const referenceChoice = second?.choice;
  const file = referenceChoice?.kind === "reference" ? opened?.references.find(({ path }) => path === referenceChoice.path) : undefined;

  let reference: ReferenceOutcome = "not-required";
  if (expect.kind === "skill" && expect.reference !== undefined) {
    if (selection !== "match") reference = "blocked";
    else if (referenceChoice === undefined) reference = "missing";
    else if (referenceChoice.kind === "unknown") reference = "unknown";
    else if (referenceChoice.kind === "none") reference = "skipped";
    else if (file === undefined) reference = "not-in-skill";
    else reference = file.path === expect.reference ? "reached" : "wrong";
  }

  const settled = choice?.kind === "none";
  const content: LoadedContent = {
    entryBodyCharacters: settled ? 0 : (opened?.bodyCharacters ?? null),
    referenceCharacters: settled || referenceChoice?.kind === "none" ? 0 : (file?.characters ?? null),
  };
  const has = new Set(menu.skills.map(({ id }) => id));
  const named = [...(opened?.namedIds ?? []), ...(file?.namedIds ?? [])];
  return {
    choice,
    content,
    expected,
    origin: request.origin,
    reference,
    referenceChoice,
    request: request.id,
    selection,
    ties: first?.ties ?? [],
    unavailableHandoffs: [...new Set(named.filter((id) => knownIds.has(id) && !has.has(id)))].sort(compareText),
  };
}

function measure(menu: Menu, rows: readonly Row[]): Measures {
  const selected = (outcome: SelectionOutcome) => rows.filter((row) => row.selection === outcome).length;
  const referred = (outcome: ReferenceOutcome) => rows.filter((row) => row.reference === outcome).length;
  const known = rows.filter(({ content }) => content.entryBodyCharacters !== null && content.referenceCharacters !== null);
  const handed = rows.filter((row) => row.unavailableHandoffs.length > 0);
  return {
    content: {
      entryBodyCharacters: known.reduce((total, { content }) => total + (content.entryBodyCharacters ?? 0), 0),
      menuCharacters: menuCharacters(menu),
      referenceCharacters: known.reduce((total, { content }) => total + (content.referenceCharacters ?? 0), 0),
      unknownRequests: rows.length - known.length,
    },
    explicitOnly: { chosen: selected("explicit-only"), expected: rows.filter(({ expected }) => expected.explicitOnly).length },
    handoffs: {
      requests: handed.length,
      skills: [...new Set(handed.flatMap((row) => row.unavailableHandoffs))].sort(compareText),
    },
    reference: {
      blocked: referred("blocked"),
      missing: referred("missing"),
      "not-in-skill": referred("not-in-skill"),
      reached: referred("reached"),
      required: rows.length - referred("not-required"),
      skipped: referred("skipped"),
      unknown: referred("unknown"),
      wrong: referred("wrong"),
    },
    requests: rows.length,
    selection: {
      "explicit-only": selected("explicit-only"),
      match: selected("match"),
      matchedByTieBreak: rows.filter((row) => row.selection === "match" && row.ties.length > 1).length,
      missing: selected("missing"),
      "not-in-menu": selected("not-in-menu"),
      ties: rows.filter((row) => row.ties.length > 1).length,
      unknown: selected("unknown"),
      wrong: selected("wrong"),
    },
  };
}

function expectedContent(menu: Menu, requests: readonly RouteRequest[], resolved: ResolvedMenu): ExpectedContent {
  let entryBodyCharacters = 0;
  let referenceCharacters = 0;
  for (const request of requests) {
    const destination = resolved.destinations.get(request.id);
    const expect = destination === undefined ? undefined : wanted(destination);
    if (expect?.kind !== "skill") continue;
    const skill = menu.skills.find(({ id }) => id === expect.skill);
    entryBodyCharacters += skill?.bodyCharacters ?? 0;
    referenceCharacters += skill?.references.find(({ path }) => path === expect.reference)?.characters ?? 0;
  }
  return { entryBodyCharacters, menuCharacters: menuCharacters(menu), referenceCharacters };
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

function staticHandoffs(menu: Menu, knownIds: ReadonlySet<string>): MenuReport["handoffs"] {
  const has = new Set(menu.skills.map(({ id }) => id));
  const missing = (names: readonly string[]) => [...new Set(names.filter((id) => knownIds.has(id) && !has.has(id)))].sort(compareText);
  return menu.skills.flatMap((skill) => [
    { names: missing(skill.namedIds), skill: skill.id },
    ...skill.references.map((reference) => ({ names: missing(reference.namedIds), reference: reference.path, skill: skill.id })),
  ]).filter(({ names }) => names.length > 0);
}

/**
 * Compare menus on one set of requests. The lexical judge always runs, and each
 * recorded choices file adds a judge for the menu whose packet it answers.
 */
export function compareMenus(input: CompareInput): Report {
  const baseline = input.menus.find(({ id }) => id === input.baseline);
  if (baseline === undefined) throw new CatalogRouteError(`catalog-routes: the requests are written against menu \`${input.baseline}\`, which was not given`);
  const repeated = input.menus.find((menu, index) => input.menus.findIndex(({ id }) => id === menu.id) !== index);
  if (repeated !== undefined) throw new CatalogRouteError(`catalog-routes: two menus are called \`${repeated.id}\``);

  const knownIds = new Set([...input.menus.flatMap(({ skills }) => skills.map(({ id }) => id)), ...input.mappings.flatMap(({ skills }) => Object.keys(skills))]);
  const resolved = input.menus.map((menu) => ({ menu, resolved: resolveDestinations(input.requests, baseline, menu, input.mappings) }));
  const recorded = recordedJudges(resolved, input.requests, input.choices ?? []);
  const inGroup = (group: RequestOrigin) => input.requests.filter(({ origin }) => origin === group);

  const menus = resolved.map(({ menu, resolved: destinations }): MenuReport => {
    const judges = [lexicalJudge, ...(recorded.get(menu.id) ?? [])].map((by): JudgeReport => {
      const rows = input.requests.flatMap((request) => {
        const expected = destinations.destinations.get(request.id);
        return expected === undefined ? [] : [judge(menu, request, expected, by, knownIds)];
      });
      const of = (group: RequestOrigin) => measure(menu, rows.filter((row) => row.origin === group));
      return { groups: { "near-miss": of("near-miss"), shared: of("shared") }, judge: by.id, kind: by.kind, rows };
    });
    const twice = judges.find((entry, index) => judges.findIndex((other) => other.judge === entry.judge) !== index);
    if (twice !== undefined) throw new CatalogRouteError(`catalog-routes: two choices files for menu \`${menu.id}\` come from \`${twice.judge}\``);
    return {
      agreement: agreement(judges),
      expectedContent: {
        "near-miss": expectedContent(menu, inGroup("near-miss"), destinations),
        shared: expectedContent(menu, inGroup("shared"), destinations),
      },
      handoffs: staticHandoffs(menu, knownIds),
      id: menu.id,
      judges,
      kind: menu.kind,
      label: menu.label,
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
    baseline: baseline.id,
    menus,
    requests: { "near-miss": inGroup("near-miss").length, shared: inGroup("shared").length },
    schema: REPORT_SCHEMA,
    simulation: { agentActivated: false, mode: "offline", providerTrials: 0, statement: SIMULATION_STATEMENT },
  };
}
