import {
  CatalogRouteError,
  type Expectation,
  type Mapping,
  type Menu,
  type RouteRequest,
  type SkillMapping,
} from "./contract";

/** What one menu should do with one request, and how that was worked out. */
export interface Destination {
  /** The expected skill exists but only a person can invoke it, so no menu offers it. */
  readonly explicitOnly: boolean;
  readonly expect: Expectation;
  readonly via: "baseline" | "request" | SkillMapping["kind"];
}

export interface ResolvedMenu {
  readonly destinations: ReadonlyMap<string, Destination>;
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
        checkExists({ kind: "skill", skill: entry.to, ...(entry.reference === undefined ? {} : { reference: entry.reference }) }, menu, label, problems);
        break;
      case "split":
        for (const part of entry.to) checkExists(part, menu, label, problems);
        break;
    }
  }
}

function mapped(request: RouteRequest, mapping: Mapping, menu: Menu, problems: string[]): Destination | undefined {
  const label = `request \`${request.id}\``;
  if (request.expect.kind === "none") return { expect: request.expect, explicitOnly: false, via: "baseline" };
  const { reference, skill } = request.expect;
  const entry = mapping.skills[skill];
  const override = mapping.requests[request.id];
  if (entry === undefined) {
    problems.push(`${label} expects \`${skill}\`, which the mapping to \`${menu.id}\` does not place. Say whether it was kept, renamed, merged, split or removed`);
    return undefined;
  }
  if (entry.kind !== "split" && override !== undefined) {
    problems.push(`${label} has its own destination in the mapping to \`${menu.id}\`, but \`${skill}\` was not split`);
    return undefined;
  }
  switch (entry.kind) {
    case "kept":
      return finish({ kind: "skill", skill, ...(reference === undefined ? {} : { reference }) }, "kept");
    case "removed":
      return finish({ kind: "none" }, "removed");
    case "renamed":
      return finish({ kind: "skill", skill: entry.to, ...(reference === undefined ? {} : { reference }) }, "renamed");
    case "merged":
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

  function finish(expect: Expectation, via: Destination["via"]): Destination {
    checkExists(expect, menu, label, problems);
    return { expect, explicitOnly: isExplicitOnly(expect, menu), via };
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
      destinations.set(request.id, { expect: request.expect, explicitOnly: isExplicitOnly(request.expect, menu), via: "baseline" });
    }
    return finish([]);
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
    const destination = mapped(request, mapping, menu, problems);
    if (destination === undefined) continue;
    destinations.set(request.id, destination);
    const authored = request.authored[menu.id];
    const agrees = authored === undefined ||
      (authored.kind === "skill" && authored.reference === undefined && destination.expect.kind === "skill"
        ? authored.skill === destination.expect.skill
        : sameExpectation(authored, destination.expect));
    if (!agrees && authored !== undefined) {
      problems.push(`request \`${request.id}\` maps to ${describe(destination.expect)} in menu \`${menu.id}\`, but the expectation written for that menu is ${describe(authored)}`);
    }
  }
  return finish(baseline.skills.map(({ id }) => id).filter((id) => mapping.skills[id] === undefined));

  function finish(unmappedSkills: readonly string[]): ResolvedMenu {
    if (problems.length > 0) throw new CatalogRouteError(`catalog-routes: ${problems.length} mapping problem(s)\n- ${problems.join("\n- ")}`);
    return { destinations, unmappedSkills };
  }
}
