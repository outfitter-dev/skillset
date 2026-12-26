import { compareText, menuCharacters, type Menu, type RouteRequest } from "./contract";
import { isNewlyHidden, isNewlyOffered } from "./exposure";
import { destinationOf, type ResolvedMenu } from "./mapping";
import { wanted, type ExpectedContent, type Measures, type ReferenceOutcome, type Row, type SelectionOutcome, type SummedContent } from "./report";

/** One request's route: the body it opens and the file it opens after that. */
interface Route {
  readonly entryBodyCharacters: number;
  readonly path: string | undefined;
  readonly referenceCharacters: number;
  readonly skill: string | undefined;
}

/** Sum the routes per request, and again with each body and file counted once however many requests load it. */
function sumContent(routes: readonly Route[]): SummedContent {
  const bodies = new Map<string, number>();
  const files = new Map<string, number>();
  for (const { entryBodyCharacters, path, referenceCharacters, skill } of routes) {
    if (skill === undefined) continue;
    bodies.set(skill, entryBodyCharacters);
    if (path !== undefined) files.set(`${skill}/${path}`, referenceCharacters);
  }
  const sum = (values: Iterable<number>) => [...values].reduce((all, value) => all + value, 0);
  return {
    entryBodyCharacters: sum(routes.map((route) => route.entryBodyCharacters)),
    oncePerGroup: { entryBodyCharacters: sum(bodies.values()), referenceCharacters: sum(files.values()) },
    referenceCharacters: sum(routes.map((route) => route.referenceCharacters)),
  };
}

function loadedRoute({ choice, content, referenceChoice }: Row): Route | undefined {
  const { entryBodyCharacters, referenceCharacters } = content;
  if (entryBodyCharacters === null || referenceCharacters === null) return undefined;
  return {
    entryBodyCharacters,
    path: referenceChoice?.kind === "reference" ? referenceChoice.path : undefined,
    referenceCharacters,
    skill: choice?.kind === "skill" ? choice.skill : undefined,
  };
}

/** The five measures of one judge on one group of requests. */
export function measure(menu: Menu, rows: readonly Row[]): Measures {
  const selected = (outcome: SelectionOutcome) => rows.filter((row) => row.selection === outcome).length;
  const referred = (outcome: ReferenceOutcome) => rows.filter((row) => row.reference === outcome).length;
  const known = rows.flatMap((row) => loadedRoute(row) ?? []);
  const handed = rows.filter((row) => row.unavailableHandoffs.length > 0);
  const unknownRequests = rows.length - known.length;
  return {
    content: { ...sumContent(known), menuCharacters: menuCharacters(menu), unknownRequests },
    explicitOnly: {
      chosen: selected("explicit-only"),
      expected: rows.filter(({ expected }) => expected.explicitOnly).length,
      newlyHidden: rows.filter(({ expected }) => isNewlyHidden(expected)).length,
      newlyOffered: rows.filter(({ expected }) => isNewlyOffered(expected)).length,
    },
    handoffs: {
      requests: handed.length,
      skills: [...new Set(handed.flatMap((row) => row.unavailableHandoffs))].sort(compareText),
      unknownRequests,
    },
    reference: {
      blocked: referred("blocked"),
      missing: referred("missing"),
      "not-in-skill": referred("not-in-skill"),
      reached: referred("reached"),
      reachedByTieBreak: rows.filter((row) => row.reference === "reached" && row.referenceTies.length > 1).length,
      required: rows.length - referred("not-required"),
      skipped: referred("skipped"),
      ties: rows.filter((row) => row.reference !== "not-required" && row.referenceTies.length > 1).length,
      unknown: referred("unknown"),
      wrong: referred("wrong"),
    },
    requests: rows.length,
    selection: {
      "explicit-only": selected("explicit-only"),
      match: selected("match"),
      matchedByTieBreak: rows.filter((row) => row.selection === "match" && row.ties.length > 1).length,
      missing: selected("missing"),
      "newly-hidden": selected("newly-hidden"),
      "newly-offered": selected("newly-offered"),
      "not-in-menu": selected("not-in-menu"),
      ties: rows.filter((row) => row.ties.length > 1).length,
      unknown: selected("unknown"),
      wrong: selected("wrong"),
    },
  };
}

/** What the expected routes would load, whatever any judge chose. */
export function expectedContent(menu: Menu, requests: readonly RouteRequest[], resolved: ResolvedMenu): ExpectedContent {
  const routes = requests.flatMap(({ id }): Route[] => {
    const expect = wanted(destinationOf(resolved, id));
    if (expect.kind !== "skill") return [];
    const skill = menu.skills.find((entry) => entry.id === expect.skill);
    return [{
      entryBodyCharacters: skill?.bodyCharacters ?? 0,
      path: expect.reference,
      referenceCharacters: skill?.references.find(({ path }) => path === expect.reference)?.characters ?? 0,
      skill: expect.skill,
    }];
  });
  return { ...sumContent(routes), menuCharacters: menuCharacters(menu) };
}
