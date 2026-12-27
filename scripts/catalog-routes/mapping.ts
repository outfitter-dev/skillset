import {
  CatalogRouteError,
  own,
  type Expectation,
  type Mapping,
  type Menu,
  type RouteRequest,
  type SkillMapping,
} from "./contract";
import { exposureChanges, type ExposureChanges } from "./exposure";

/** What one menu should do with one request, and how that was worked out. */
export interface Destination {
  /** The expected skill exists but only a person can invoke it, so no menu offers it. */
  readonly explicitOnly: boolean;
  readonly expect: Expectation;
  readonly via: "baseline" | "request" | SkillMapping["kind"];
  /** Only a person could invoke the skill the baseline expects. */
  readonly wasExplicitOnly: boolean;
}

/** A request sent to a destination of its own that needs no file, though the baseline expects one. */
export interface DroppedFile {
  /** The file of the baseline skill that the request expects. */
  readonly reference: string;
  readonly request: string;
  readonly skill: string;
}

export interface ResolvedMenu extends ExposureChanges {
  readonly destinations: ReadonlyMap<string, Destination>;
  readonly droppedFiles: readonly DroppedFile[];
  /** Baseline skills the mapping does not place. No request expects one of them. */
  readonly unmappedSkills: readonly string[];
}

function sameExpectation(left: Expectation, right: Expectation): boolean {
  if (left.kind === "none" || right.kind === "none") return left.kind === right.kind;
  return left.skill === right.skill && left.reference === right.reference;
}

function describe(expect: Expectation): string {
  if (expect.kind === "none") return "none";
  return expect.reference === undefined ? expect.skill : `${expect.skill} with ${expect.reference}`;
}

/** An expectation must name a skill the menu has and a file that skill has. */
function checkExists(expect: Expectation, menu: Menu, label: string, problems: string[]): void {
  if (expect.kind === "none") return;
  const skill = menu.skills.find(({ id }) => id === expect.skill);
  if (skill === undefined) {
    problems.push(`${label} names \`${expect.skill}\`, which menu \`${menu.id}\` does not have`);
  } else if (expect.reference !== undefined && !skill.references.some(({ path }) => path === expect.reference)) {
    problems.push(`${label} names \`${expect.reference}\`, which \`${expect.skill}\` in menu \`${menu.id}\` does not have`);
  }
}

function isExplicitOnly(expect: Expectation, menu: Menu): boolean {
  return expect.kind === "skill" && menu.skills.some(({ explicitOnly, id }) => explicitOnly && id === expect.skill);
}

/** What the menu should do with a request. A request without a destination is a bug, never a row to skip. */
export function destinationOf({ destinations }: ResolvedMenu, request: string): Destination {
  const destination = destinations.get(request);
  if (destination === undefined) throw new CatalogRouteError(`catalog-routes: request \`${request}\` has no destination`);
  return destination;
}

function droppedFiles(requests: readonly RouteRequest[], destinations: ReadonlyMap<string, Destination>): readonly DroppedFile[] {
  return requests.flatMap(({ expect, id }) => {
    const destination = destinations.get(id);
    if (destination?.via !== "request" || expect.kind !== "skill" || expect.reference === undefined) return [];
    const kept = destination.expect.kind === "skill" && destination.expect.reference !== undefined;
    return kept ? [] : [{ reference: expect.reference, request: id, skill: expect.skill }];
  });
}

function checkMapping(mapping: Mapping, baseline: Menu, menu: Menu, problems: string[]): void {
  const has = (id: string) => menu.skills.some((skill) => skill.id === id);
  for (const [from, entry] of Object.entries(mapping.skills)) {
    const label = `mapping to \`${menu.id}\`: \`${from}\``;
    if (!baseline.skills.some(({ id }) => id === from)) {
      problems.push(`${label} is not a skill of the baseline menu \`${baseline.id}\``);
      continue;
    }
    switch (entry.kind) {
      case "kept":
        if (!has(from)) problems.push(`${label} is kept, but the menu does not have it`);
        break;
      case "removed":
        if (has(from)) problems.push(`${label} is removed, but the menu still has it`);
        break;
      case "renamed":
        if (has(from)) problems.push(`${label} is renamed, but the menu still has it`);
        checkExists({ kind: "skill", skill: entry.to }, menu, label, problems);
        break;
      case "merged":
        if (has(from)) problems.push(`${label} is merged, but the menu still has it`);
        checkExists({ kind: "skill", skill: entry.to, ...(entry.reference === undefined ? {} : { reference: entry.reference }) }, menu, label, problems);
        break;
      case "split":
        if (has(from) && !entry.to.some((part) => part.kind === "skill" && part.skill === from)) {
          problems.push(`${label} is split, but the menu still has it and no part names it`);
        }
        for (const part of entry.to) checkExists(part, menu, label, problems);
        break;
    }
  }
}

function mapped(request: RouteRequest, mapping: Mapping, baseline: Menu, menu: Menu, problems: string[]): Destination | undefined {
  const label = `request \`${request.id}\``;
  const override = own(mapping.requests, request.id);
  if (request.expect.kind === "none") {
    if (override !== undefined) problems.push(`${label} expects none, so the mapping to \`${menu.id}\` cannot give it a destination of its own`);
    return { expect: request.expect, explicitOnly: false, via: "baseline", wasExplicitOnly: false };
  }
  const { reference, skill } = request.expect;
  const wasExplicitOnly = isExplicitOnly(request.expect, baseline);
  const entry = own(mapping.skills, skill);
  if (entry === undefined) {
    problems.push(`${label} expects \`${skill}\`, which the mapping to \`${menu.id}\` does not place. Say whether it was kept, renamed, merged, split or removed`);
    return undefined;
  }
  switch (entry.kind) {
    case "removed":
      if (override !== undefined) {
        problems.push(`${label} has its own destination in the mapping to \`${menu.id}\`, but \`${skill}\` was removed`);
        return undefined;
      }
      return finish({ kind: "none" }, "removed");
    case "kept":
      return override === undefined ? finish({ ...request.expect }, "kept") : ownFile(override, skill, "kept");
    case "renamed":
      return override === undefined ? finish({ ...request.expect, skill: entry.to }, "renamed") : ownFile(override, entry.to, `renamed to \`${entry.to}\``);
    case "merged":
      if (override !== undefined) return ownFile(override, entry.to, `merged into \`${entry.to}\``);
      if (reference !== undefined) {
        problems.push(`${label} expects \`${reference}\` of \`${skill}\`, which was merged into \`${entry.to}\` in menu \`${menu.id}\`. Give the request its own destination, so its file is neither dropped nor replaced`);
        return undefined;
      }
      return finish({ kind: "skill", skill: entry.to, ...(entry.reference === undefined ? {} : { reference: entry.reference }) }, "merged");
    case "split":
      if (override === undefined) {
        problems.push(`${label} expects \`${skill}\`, which was split in menu \`${menu.id}\`. Give the request its own destination: ${entry.to.map(describe).join(" or ")}`);
        return undefined;
      }
      if (!entry.to.some((part) => sameExpectation(part, override))) {
        problems.push(`${label} goes to ${describe(override)}, which is not one of the parts \`${skill}\` was split into`);
        return undefined;
      }
      return finish(override, "request");
  }

  /** A skill that went to one place may only be given another file of it, or none. */
  function ownFile(given: Expectation, to: string, became: string): Destination | undefined {
    if (given.kind === "skill" && given.skill === to) return finish(given, "request");
    problems.push(`${label} goes to ${describe(given)}, but \`${skill}\` was ${became}`);
    return undefined;
  }

  function finish(expect: Expectation, via: Destination["via"]): Destination {
    checkExists(expect, menu, label, problems);
    return { expect, explicitOnly: isExplicitOnly(expect, menu), via, wasExplicitOnly };
  }
}

/** An expectation written for a menu must agree with where the request goes. One without a file leaves the file open. */
function checkAuthored(request: RouteRequest, menu: Menu, expect: Expectation, problems: string[]): void {
  const authored = own(request.authored, menu.id);
  if (authored === undefined) return;
  const agrees = authored.kind === "skill" && authored.reference === undefined && expect.kind === "skill"
    ? authored.skill === expect.skill
    : sameExpectation(authored, expect);
  if (!agrees) {
    problems.push(`request \`${request.id}\` maps to ${describe(expect)} in menu \`${menu.id}\`, but the expectation written for that menu is ${describe(authored)}`);
  }
}

/**
 * Work out what `menu` should do with every request. Each expectation is
 * written against the baseline, so another menu needs a mapping that places
 * every expected skill. Anything unplaced is an error, never a dropped request.
 */
export function resolveDestinations(
  requests: readonly RouteRequest[],
  baseline: Menu,
  menu: Menu,
  mappings: readonly Mapping[]
): ResolvedMenu {
  const problems: string[] = [];
  const destinations = new Map<string, Destination>();
  if (menu.id === baseline.id) {
    for (const request of requests) {
      checkExists(request.expect, menu, `request \`${request.id}\``, problems);
      checkAuthored(request, menu, request.expect, problems);
      const explicitOnly = isExplicitOnly(request.expect, menu);
      destinations.set(request.id, { expect: request.expect, explicitOnly, via: "baseline", wasExplicitOnly: explicitOnly });
    }
    return finish([], { newlyHidden: [], newlyOffered: [] });
  }
  const matching = mappings.filter((mapping) => mapping.from === baseline.id && mapping.to.includes(menu.id));
  const [mapping] = matching;
  if (mapping === undefined || matching.length > 1) {
    throw new CatalogRouteError(
      `catalog-routes: menu \`${menu.id}\` needs exactly one mapping from the baseline \`${baseline.id}\`, and ${matching.length} were given`
    );
  }
  checkMapping(mapping, baseline, menu, problems);
  for (const id of Object.keys(mapping.requests)) {
    if (!requests.some((request) => request.id === id)) problems.push(`mapping to \`${menu.id}\`: no request is called \`${id}\``);
  }
  for (const request of requests) {
    const destination = mapped(request, mapping, baseline, menu, problems);
    if (destination === undefined) continue;
    destinations.set(request.id, destination);
    checkAuthored(request, menu, destination.expect, problems);
  }
  return finish(baseline.skills.map(({ id }) => id).filter((id) => own(mapping.skills, id) === undefined), exposureChanges(mapping, baseline, menu));

  function finish(unmappedSkills: readonly string[], exposure: ExposureChanges): ResolvedMenu {
    if (problems.length > 0) throw new CatalogRouteError(`catalog-routes: ${problems.length} mapping problem(s)\n- ${problems.join("\n- ")}`);
    return { ...exposure, destinations, droppedFiles: droppedFiles(requests, destinations), unmappedSkills };
  }
}
